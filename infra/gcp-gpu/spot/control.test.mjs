import { test } from "node:test";
import assert from "node:assert/strict";
import { active, campaign, DAY, decide, estimate, LIMIT, MIN, summary } from "./control.mjs";
import { FIRST, Lab, sample, simulate } from "./laboratorio.mjs";

test("el piloto cuenta para los 30 días, sin renovación en enero", () => {
  const { state, empty, idle, expired, nativeDeletes } = simulate();
  const totals = summary(state);
  assert.equal(totals.minutes, 6990);
  assert.equal(state.spent, 45_327_657);
  assert.deepEqual(state.alerts, [30_000_000, 45_000_000]);
  assert.equal(estimate(totals.minutes, 372880), 45_327_657);
  assert(estimate(245, LIMIT.hourly) <= LIMIT.reserve);
  assert.equal(totals.reserved + LIMIT.extras, 55_000_000);
  assert.equal(LIMIT.requested - LIMIT.operational, 11_170_000);
  assert.equal(nativeDeletes, 30);
  assert.equal(idle, "inactividad");
  assert.equal(expired, "fin");
  assert(empty && !active(state));
});

test("solo operador y piloto de 30 min con los límites previstos", () => {
  const lab = new Lab();
  assert.equal(lab.run({ type: "start", now: FIRST }).reason, "operador");
  const { until } = lab.start(FIRST);
  assert.equal(until, FIRST + 30 * MIN);
  assert.deepEqual(lab.resources.vm, {
    name: "mini-spot-2026-12-19", region: "us-east4", machineType: "g2-standard-4",
    provisioningModel: "SPOT", automaticRestart: false, terminationAction: "DELETE",
    terminationTime: new Date(until).toISOString(), autoDelete: true, bootDisk: "pd-balanced",
    gib: 100, ip: "ephemeral", owner: "mini-spot",
  });
  assert.equal(lab.start(FIRST).reason, "ocupada");
  lab.resources.advance(until); // sin señales del controlador
  assert(lab.resources.empty());
  lab.tick(until);
  assert.equal(lab.start(until).reason, "día");
  assert.equal(lab.start(FIRST + DAY).reason, "piloto");
  assert.equal(lab.start(FIRST + DAY, { pilotVerified: true }).minutes, 240);
});

for (const [title, data, reason] of [
  ["sin precio", { hourly: undefined }, "datos"],
  ["precio demasiado alto", { hourly: 400001 }, "precio"],
  ["saldo no numérico", { available: NaN }, "datos"],
  ["saldo sin colchón", { available: 69999999 }, "saldo"],
  ["información de costos vencida", { reconciledAt: FIRST - DAY - 1 }, "datos"],
  ["cotización vencida", { at: FIRST - 3 * MIN }, "datos"],
  ["dato futuro", { at: FIRST + 1 }, "datos"],
  ["gasto ajeno incierto", { sharedCostsBounded: false }, "datos"],
  ["créditos sin cobertura", { eligible: false }, "datos"],
  ["gastos auxiliares agotados", { gross: 4000001, extras: 4000001 }, "presupuesto"],
  ["gasto alto ya conciliado", { gross: 49999999 }, "presupuesto"],
  ["corte de alerta", { gross: 50000000 }, "alerta"],
]) test(title + " bloquea la admisión", () => {
  const lab = new Lab();
  assert.equal(lab.start(FIRST, data).reason, reason);
  assert.equal(lab.state.sessions.length, 0);
  assert(lab.resources.empty());
});

test("las alertas funcionan aun cuando llegue tarde el reporte de gastos", () => {
  const lab = new Lab();
  lab.start(FIRST);
  const alert = gross => lab.run({ type: "alert", now: FIRST + MIN, gross });
  alert(45000000);
  alert(30000000);
  assert.deepEqual(lab.state.alerts, [30000000, 45000000]);
  assert.equal(alert(50000000).action, "closed");
  assert.equal(lab.start(FIRST + DAY).reason, "alerta");
  assert(lab.resources.empty());
});

test("rechaza medianoche local, retroceso del reloj y vencimiento del crédito", () => {
  const late = Date.parse("2026-12-20T05:50:00Z");
  assert.equal(new Lab().start(late).reason, "medianoche");
  assert.equal(new Lab().start(FIRST - MIN).reason, "reloj");
  assert.throws(() => campaign(FIRST, FIRST + 3 * DAY));
  assert.equal(new Lab(FIRST, FIRST + 4 * DAY).start(FIRST + DAY).reason, "fin");
});

test("los pings de salud no prolongan el tiempo ocioso", () => {
  const lab = new Lab();
  lab.start(FIRST);
  lab.tick(FIRST + MIN);
  lab.tick(FIRST + 8 * MIN, { inflight: 1 });
  for (let i = 9; i < 18; i++) assert.equal(lab.tick(FIRST + i * MIN).action, "ready");
  assert.equal(lab.tick(FIRST + 18 * MIN).reason, "inactividad");
  assert.equal(summary(lab.state).reserved, LIMIT.reserve);
});

test("no basta una VM encendida si el modelo no carga", () => {
  const lab = new Lab();
  lab.start(FIRST);
  assert.equal(lab.tick(FIRST + MIN, { ready: false }).action, "wait");
  assert.equal(lab.tick(FIRST + 15 * MIN, { ready: false }).reason, "arranque");
  assert(lab.resources.empty());
});

test("corta incluso inferencias activas al agotar el plazo", () => {
  const lab = new Lab();
  const session = lab.start(FIRST);
  lab.tick(FIRST + MIN);
  assert.equal(lab.tick(session.until - MIN, { inflight: 1 }).action, "drain");
  assert.equal(lab.tick(session.until, { inflight: 1 }).action, "closed");
  assert(lab.resources.empty());
});

test("un precio mayor o pérdida de visibilidad con la VM activa fuerza cierre", () => {
  for (const facts of [null, { ...sample(FIRST), hourly: 401000 }]) {
    const lab = new Lab();
    lab.start(FIRST);
    assert.equal(lab.tick(FIRST + MIN, { facts }).action, "closed");
    assert(lab.resources.empty() && lab.state.blocked);
  }
});

test("no acepta otra máquina, región, IP reservada o plazo distinto", () => {
  for (const change of [{ region: "us-west1" }, { provisioningModel: "STANDARD" },
    { ip: "static" }, { autoDelete: false }, { terminationTime: null }, { gib: 200 }]) {
    const lab = new Lab();
    lab.start(FIRST);
    Object.assign(lab.resources.vm, change);
    assert.equal(lab.tick(FIRST + MIN).reason, "verificación");
    assert(lab.resources.empty());
  }
});

test("interrupción Spot no deja reemplazo ni libera la reserva", () => {
  const lab = new Lab();
  lab.start(FIRST);
  lab.resources.vm = null;
  assert.equal(lab.tick(FIRST + MIN).reason, "interrupción");
  assert(lab.resources.empty());
  assert.equal(lab.start(FIRST + 2 * MIN).reason, "día");
  assert.equal(summary(lab.state).reserved, LIMIT.reserve);
});

test("el inventario de terceros bloquea sin borrarse", () => {
  const lab = new Lab();
  lab.resources.disk = "ajeno";
  assert.equal(lab.start(FIRST).reason, "inventario");
  assert.equal(lab.resources.disk, "ajeno");
});

test("fallo de borrado o de red persiste tras reinicio y permite reintentar solo limpieza", () => {
  for (const fault of ["offline", "failDelete"]) {
    const lab = new Lab();
    lab.start(FIRST);
    lab.resources[fault] = true;
    assert.equal(lab.run({ type: "kill", now: FIRST + MIN }).action, "retry");
    lab.state = JSON.parse(JSON.stringify(lab.state));
    assert.equal(lab.start(FIRST + MIN).action, "retry");
    lab.resources[fault] = false;
    assert.equal(lab.tick(FIRST + 2 * MIN).action, "closed");
    assert.equal(lab.start(FIRST + DAY).reason, "kill");
    assert(lab.resources.empty());
  }
});

test("tras respuesta ambigua jamás repite el alta", () => {
  const lab = new Lab();
  lab.start(FIRST);
  const reply = decide(lab.state, { type: "uncertain" });
  assert.equal(reply.action, "delete");
  assert.equal(lab.tick(FIRST + MIN).action, "closed");
  assert.equal(lab.start(FIRST + DAY).reason, "uncertain");
});

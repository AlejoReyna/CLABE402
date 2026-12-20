// El único proveedor incluido es un inventario en memoria. Sin credenciales,
// llamadas HTTP, procesos externos ni posibilidad de seleccionar otra nube.
import { active, campaign, decide, DAY, MIN, estimate } from "./control.mjs";

export const FIRST = Date.parse("2026-12-19T18:00:00Z");
export function sample(now) {
  return { at: now, reconciledAt: now, eligible: true, sharedCostsBounded: true,
    available: 80_000_000, gross: 0, extras: 0, hourly: 372_880, pilotVerified: false };
}

export function manifest(session) {
  return {
    name: session.name, region: "us-east4", machineType: "g2-standard-4",
    provisioningModel: "SPOT", automaticRestart: false, terminationAction: "DELETE",
    terminationTime: new Date(session.until).toISOString(), autoDelete: true,
    bootDisk: "pd-balanced", gib: 100, ip: "ephemeral", owner: "mini-spot",
  };
}

export class Inventory {
  vm = null;
  disk = null;
  ip = null;
  failDelete = false;
  offline = false;
  nativeDeletes = 0;

  empty() { return !this.offline && !this.vm && !this.disk && !this.ip; }
  matches(session) {
    return !this.offline && this.disk === session.name && this.ip === session.name
      && Object.entries(manifest(session)).every(([k, v]) => this.vm?.[k] === v);
  }
  create(session) {
    if (!this.empty()) throw new Error("Inventario ocupado");
    this.vm = manifest(session);
    this.disk = this.ip = session.name;
  }
  remove(name) {
    if (this.failDelete || this.offline) return;
    if (this.vm && (this.vm.name !== name || this.vm.owner !== "mini-spot")) return;
    this.vm = null;
    if (this.disk === name) this.disk = null;
    if (this.ip === name) this.ip = null;
  }
  // Reloj del proveedor simulado. Funciona incluso sin ticks del controlador.
  advance(now) {
    const deadline = Date.parse(this.vm?.terminationTime);
    if (this.vm?.terminationAction !== "DELETE" || !Number.isFinite(deadline)
        || !Number.isSafeInteger(now) || now < deadline) return;
    if (this.vm.autoDelete) this.disk = null;
    if (this.vm.ip === "ephemeral") this.ip = null;
    this.vm = null;
    this.nativeDeletes++;
  }
}

export class Lab {
  constructor(start = FIRST, expires = start + 80 * DAY) {
    this.state = campaign(start, expires);
    this.resources = new Inventory();
  }
  run(event) {
    const inv = this.resources;
    const session = active(this.state);
    inv.advance(event.now);
    const result = decide(this.state, { ...event, empty: inv.empty(),
      valid: !!session && inv.matches(session), gone: !inv.offline && !inv.vm });
    if (result.action === "reserve") {
      inv.create(active(this.state));
    } else if (result.action === "delete") {
      inv.remove(result.name);
      if (!inv.empty()) return { action: "retry", reason: "limpieza" };
      return decide(this.state, { type: "clean", name: result.name, empty: true });
    }
    return result;
  }
  start(now, overrides = {}) {
    return this.run({ type: "start", now, operator: true, facts: { ...sample(now), ...overrides } });
  }
  tick(now, overrides = {}) {
    return this.run({ type: "tick", now, facts: sample(now), ready: true, inflight: 0, ...overrides });
  }
}

export function simulate() {
  const pilot = new Lab();
  const planned = pilot.start(FIRST);
  if (planned.action !== "reserve") throw new Error("Piloto simulado rechazado");
  // El controlador deja de responder durante el piloto.
  pilot.resources.advance(planned.until);
  if (!pilot.resources.empty()) throw new Error("Plazo incumplido");
  pilot.tick(planned.until);
  const idle = new Lab();
  idle.start(FIRST);
  idle.tick(FIRST + MIN);
  const closed = idle.tick(FIRST + 11 * MIN);

  // Se concilia el día anterior. No hay consultas a la cuenta de facturación.
  let elapsed = planned.minutes;
  function ledger(now, minutes) {
    const facts = sample(now);
    const gross = estimate(minutes, facts.hourly);
    return { ...facts, pilotVerified: true, gross, available: facts.available - gross };
  }
  for (let day = 1; day < 30; day++) {
    const now = FIRST + day * DAY;
    const session = pilot.start(now, ledger(now, elapsed));
    if (session.action !== "reserve") throw new Error(session.reason);
    for (let t = now + MIN; t <= session.until; t += MIN) {
      pilot.tick(t, { inflight: 1, facts: ledger(t, elapsed + (t - now) / MIN) });
    }
    elapsed += session.minutes;
  }
  const expired = pilot.start(FIRST + 30 * DAY, { pilotVerified: true });
  return { state: pilot.state, empty: pilot.resources.empty(), idle: closed.reason,
    expired: expired.reason, nativeDeletes: pilot.resources.nativeDeletes };
}

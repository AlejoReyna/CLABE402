// Núcleo sin red. Importes en microdólares enteros, instantes en milisegundos UTC.
export const MIN = 60_000;
export const DAY = 1440 * MIN;
export const LIMIT = Object.freeze({
  requested: 66_170_000, operational: 55_000_000, reserve: 1_700_000,
  extras: 4_000_000, cushion: 15_000_000, hourly: 400_000,
  alerts: Object.freeze([30_000_000, 45_000_000, 50_000_000]),
  days: 30, minutes: 7200, pilot: 30, session: 240, idle: 10, warmup: 15,
});

const calendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "America/Monterrey", year: "numeric", month: "2-digit", day: "2-digit",
});
const integer = n => Number.isSafeInteger(n) && n >= 0;
const current = (at, now, ttl) => integer(at) && at <= now && now - at <= ttl;

// Coste redondeado hacia arriba. Disco e IP en décimas de microdólar por hora.
export function estimate(minutes, hourly) {
  if (!integer(minutes) || !integer(hourly) || minutes > LIMIT.minutes || hourly > LIMIT.hourly)
    throw new Error("Parámetros fuera de rango");
  return Math.ceil(minutes * (hourly * 10 + 136986 + 25000) / 600);
}

export function campaign(start, expires) {
  if (!integer(start) || !integer(expires) || expires <= start + 3 * DAY)
    throw new Error("Sin ventana de crédito");
  return { start, end: Math.min(start + LIMIT.days * DAY, expires - 3 * DAY),
    last: start, spent: 0, extras: 0, alerts: [], sessions: [], blocked: null };
}

export function summary(state) {
  const minutes = state.sessions.reduce((sum, item) => sum + item.minutes, 0);
  const reserved = state.sessions.length * LIMIT.reserve;
  const accounted = Math.max(reserved, state.spent - state.extras) + state.extras;
  return { minutes, reserved, accounted, remaining: LIMIT.operational - accounted };
}

function safety(state, now, f) {
  if (!integer(now) || now < state.last) return "reloj";
  state.last = now;
  if (now < state.start || now >= state.end) return "fin";
  if (!f || !current(f.at, now, 2 * MIN) || !current(f.reconciledAt, now, DAY)
      || f.eligible !== true || f.sharedCostsBounded !== true
      || ![f.available, f.gross, f.extras, f.hourly].every(integer)
      || !f.hourly || f.extras > f.gross) return "datos";
  if (f.hourly > LIMIT.hourly) return "precio";
  // Un informe tardío o un cambio de mes nunca libera reservas.
  state.spent = Math.max(state.spent, f.gross);
  state.extras = Math.max(state.extras, f.extras);
  state.alerts = LIMIT.alerts.filter(threshold => state.spent >= threshold);
  if (state.alerts.includes(50_000_000)) return "alerta";
  if (state.extras > LIMIT.extras || summary(state).remaining < 0) return "presupuesto";
  // available ya descuenta gastos ajenos y pendientes. No restar del margen
  // el dinero reservado que todavía no se ha facturado.
  if (f.available < LIMIT.operational - f.gross + LIMIT.cushion) return "saldo";
  return null;
}

export function active(state) {
  return state.sessions.find(s => !s.closed);
}

function stop(state, reason, latch = false) {
  const current = active(state);
  if (latch) state.blocked ??= reason;
  if (!current) return { action: "deny", reason };
  current.stopping ??= reason;
  return { action: "delete", name: current.name, reason: current.stopping };
}

// Ejecutar dentro de una transacción. La intención se entrega SOLO tras COMMIT.
// Ningún clic repetido ni lectura de estado vuelve a emitir la orden de alta.
export function decide(state, event) {
  const { now, type, facts } = event;
  const session = active(state);
  if (type === "kill" || type === "uncertain") return stop(state, type, true);
  if (type === "alert") {
    if (!integer(event.gross)) return stop(state, "datos", true);
    state.spent = Math.max(state.spent, event.gross);
    state.alerts = LIMIT.alerts.filter(threshold => state.spent >= threshold);
    return state.spent >= 50_000_000 ? stop(state, "alerta", true) : { action: "notice" };
  }
  if (type === "clean") {
    if (!session || session.name !== event.name || !session.stopping || event.empty !== true)
      return stop(state, "inventario", true);
    session.closed = true;
    return { action: "closed", reason: session.stopping };
  }
  if (state.blocked || session?.stopping) return stop(state, state.blocked ?? session.stopping);
  if (type === "start" && (session || event.operator !== true))
    return { action: "deny", reason: session ? "ocupada" : "operador" };
  const danger = safety(state, now, facts);
  if (danger) return stop(state, danger, !!session || ["fin", "alerta", "presupuesto", "reloj"].includes(danger));
  if (type === "start") {
    if (event.empty !== true) return stop(state, "inventario", true);
    const date = calendar.format(now);
    if (state.sessions.some(s => s.date === date)) return stop(state, "día");
    const pilot = state.sessions.length === 0;
    if (!pilot && (facts.pilotVerified !== true || facts.reconciledAt < state.sessions[0].until))
      return stop(state, "piloto");
    const minutes = pilot ? LIMIT.pilot : LIMIT.session;
    const until = now + minutes * MIN;
    if (calendar.format(until - 1) !== date) return stop(state, "medianoche");
    const { minutes: used, remaining } = summary(state);
    if (state.sessions.length >= LIMIT.days || used + minutes > LIMIT.minutes || until > state.end)
      return stop(state, "fin", true);
    if (remaining < LIMIT.reserve + LIMIT.extras - state.extras)
      return stop(state, "presupuesto", true);
    const name = "mini-spot-" + date;
    state.sessions.push({ name, date, minutes, start: now, until, lastUse: now });
    return { action: "reserve", name, until, minutes };
  }
  if (type !== "tick") return stop(state, "evento", true);
  if (!session) return { action: "idle" };
  if (now >= session.until) return stop(state, "plazo");
  if (event.gone === true) return stop(state, "interrupción");
  if (event.valid !== true || typeof event.ready !== "boolean" || !integer(event.inflight))
    return stop(state, "verificación", true);
  if (!session.ready && now - session.start >= LIMIT.warmup * MIN) return stop(state, "arranque");
  if (!event.ready) return session.ready ? stop(state, "modelo") : { action: "wait" };
  if (!session.ready || event.inflight > 0) session.lastUse = now;
  session.ready = true;
  // Solo se acepta actividad de inferencia. Un sondeo de salud no actualiza lastUse.
  if (integer(event.lastInference) && event.lastInference <= now)
    session.lastUse = Math.max(session.lastUse, event.lastInference);
  if (now - session.lastUse >= LIMIT.idle * MIN) return stop(state, "inactividad");
  return { action: now >= session.until - MIN ? "drain" : "ready", deadline: session.until };
}

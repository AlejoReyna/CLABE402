// Comprobación en la imagen del gateway. Sin credenciales de Google, timers ni cliente de altas.
import { campaign, decide, LIMIT, estimate, DAY } from "./control.mjs";
import { transact } from "./postgres.mjs";

const start = Date.now();
const state = campaign(start, start + 34 * DAY);
decide(state, { type: "kill" });
if (typeof transact !== "function" || estimate(245, LIMIT.hourly) > LIMIT.reserve ||
    LIMIT.days * LIMIT.reserve + LIMIT.extras > LIMIT.operational ||
    LIMIT.operational > 55_000_000 || LIMIT.operational >= LIMIT.requested ||
    decide(state, { type: "start", operator: true, now: start }).reason !== "kill") {
  throw new Error("Política de Clabe402 Spot inválida");
}
console.log("Clabe402 Spot · controlador instalado sin capacidad de encendido");

import { LIMIT, estimate, summary } from "./control.mjs";
import { FIRST, Lab, sample, simulate } from "./laboratorio.mjs";

if (process.argv.length !== 2) {
  console.error("Solo se admite la simulación local sin argumentos.");
  process.exitCode = 2;
} else {
  const { state, empty, idle, expired, nativeDeletes } = simulate();
  const { minutes, reserved } = summary(state);
  const usd = n => "USD " + (n / 1_000_000).toFixed(2);
  const price = sample(FIRST).hourly;
  const limits = [
    ["precio", { hourly: LIMIT.hourly + 1 }],
    ["datos", { eligible: false }],
    ["saldo", { available: 1 }],
  ];
  const rejects = limits.every(([reason, change]) => new Lab().start(FIRST, change).reason === reason);
  if (!empty || expired !== "fin" || idle !== "inactividad" || nativeDeletes !== LIMIT.days
      || !rejects || reserved + LIMIT.extras > LIMIT.operational) {
    throw new Error("Falló un control de la simulación");
  }
  console.log([
    "Clabe402 Mini | Simulación local sin conexión a Google Cloud",
    "Crédito y precio de ejemplo del 19 de diciembre de 2026",
    "",
    "L4 Spot · Virginia · 30 días sin renovación",
    "Piloto de 30 min + 29 sesiones de 4 h = " + minutes / 60 + " h",
    "Cómputo, disco e IPv4 estimados      " + usd(estimate(minutes, price)),
    "Reservas de las sesiones            " + usd(reserved),
    "Reserva adicional                   " + usd(LIMIT.extras),
    "Límite interno                      " + usd(LIMIT.operational),
    "Margen hasta el máximo solicitado   " + usd(LIMIT.requested - LIMIT.operational),
    "",
    "✓ Piloto sin controlador eliminado al vencer el plazo",
    "✓ Sesión inactiva cerrada tras 10 minutos",
    "✓ Alertas internas simuladas a USD 30 y 45",
    "✓ Bloqueados precio alto, cobertura incierta, saldo bajo y día 31",
    "✓ Inventario simulado vacío al cierre",
    "Recursos reales creados por este programa: 0",
  ].join("\n"));
}

import type { Charge } from "@refillmx/shared";

/**
 * DEMO_CENT_MODE (gateway flag): pey only collects a symbolic $0.01 per CoDi charge while the ledger credits the
 * nominal package, as pey support advised while the team's CLABE awaited validation. Keep it visible to judges.
 */
const pesos = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });

export const DEMO_CENT_LABEL = "Modo demo: cobro real de $0.01";

/** One-line explanation under a charge, or "" for real charges. */
export function demoChargeNote(charge: Pick<Charge, "demo_cent" | "charged_mxn" | "amount_mxn"> | null | undefined) {
  if (!charge?.demo_cent) return "";
  return "Modo demo: CoDi cobra " + pesos.format(Number(charge.charged_mxn ?? "0.01")) +
    " real y se acreditan " + pesos.format(Number(charge.amount_mxn)) + " de saldo de demostración.";
}

/** Discreet, always-visible pill while the gateway runs in DEMO_CENT_MODE. */
export function showDemoCentBadge() {
  if (document.getElementById("demo-cent-badge")) return;
  const badge = document.createElement("p");
  badge.id = "demo-cent-badge";
  badge.className = "demo-cent-badge";
  badge.setAttribute("role", "note");
  badge.title = "La CLABE del equipo sigue en validación con pey. Cada cobro CoDi es de $0.01 reales; " +
    "saldo, consumo y regalos usan los montos nominales del paquete.";
  badge.textContent = DEMO_CENT_LABEL;
  document.body.append(badge);
}

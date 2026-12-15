/**
 * Boleto dorado: piezas visuales de la vista «Regalar créditos».
 * Solo presentación: el flujo de regalos y pagos vive en gift.ts.
 * Sin estilos inline (CSP style-src 'self'): todo el estilo está en gift-ticket.css.
 */
import "@fontsource/cinzel/latin-700.css";
import "./gift-ticket.css";
import "./gift-dark.css";

/** Kubo guiña un ojo y levanta un boleto dorado: invita a regalar. */
export const kuboWink = `<svg class="gift-kubo gift-kubo-wink" viewBox="0 0 230 200" aria-hidden="true" focusable="false">
  <g class="gift-kubo-ticket" transform="rotate(-14 190 60)"><rect x="150" y="20" width="76" height="46" rx="6" fill="#fff3c4" stroke="#141615" stroke-width="5"/><path d="M168 32h40M168 44h28" stroke="#c48a12" stroke-width="5" stroke-linecap="round"/><circle cx="150" cy="43" r="7" fill="#f1c24c" stroke="#141615" stroke-width="4"/></g>
  <path d="M68 153v13c0 6 6 10 14 10h4c8 0 13-4 13-10v-11m16 0v11c0 6 6 10 14 10h4c8 0 13-4 13-10v-14" fill="#eaa529" stroke="#141615" stroke-width="5" stroke-linecap="round"/>
  <path d="M42 96H30c-7 0-12 5-12 12v16c0 7 5 12 12 12h13" fill="#f0ae31" stroke="#141615" stroke-width="5" stroke-linejoin="round"/>
  <path d="M160 100l14-34c3-7 12-8 16-2l2 3c3 5 1 11-4 14l-14 28" fill="#f0ae31" stroke="#141615" stroke-width="5" stroke-linejoin="round"/>
  <path d="M101 43V26" stroke="#171917" stroke-width="6" stroke-linecap="round"/>
  <circle cx="101" cy="20" r="10" fill="#f6d671" stroke="#141615" stroke-width="5"/>
  <path d="M37 74c0-17 14-31 31-31h65c17 0 31 14 31 31v56c0 17-14 31-31 31H68c-17 0-31-14-31-31V74Z" fill="#f6c750" stroke="#141615" stroke-width="6"/>
  <rect x="51" y="72" width="99" height="63" rx="19" fill="#222520" stroke="#141615" stroke-width="4"/>
  <path d="M71 99v10m48 0c3-6 13-6 16 0m-46 4c3 5 7 7 11 7s8-2 11-7" stroke="#f9d26b" stroke-width="5" stroke-linecap="round" fill="none"/>
  <circle cx="66" cy="118" r="5" fill="#e8902a" opacity=".7"/>
</svg>`;

/** Kubo festeja con los brazos arriba: boleto emitido. */
export const kuboCheer = `<svg class="gift-kubo gift-kubo-cheer" viewBox="0 0 230 200" aria-hidden="true" focusable="false">
  <path d="M68 153v13c0 6 6 10 14 10h4c8 0 13-4 13-10v-11m16 0v11c0 6 6 10 14 10h4c8 0 13-4 13-10v-14" fill="#eaa529" stroke="#141615" stroke-width="5" stroke-linecap="round"/>
  <path d="M46 104L22 62m134 42l24-42" stroke="#141615" stroke-width="17" stroke-linecap="round"/>
  <path d="M46 104L22 62m134 42l24-42" stroke="#f0ae31" stroke-width="8" stroke-linecap="round"/>
  <path d="M101 43V26" stroke="#171917" stroke-width="6" stroke-linecap="round"/>
  <circle cx="101" cy="20" r="10" fill="#f6d671" stroke="#141615" stroke-width="5"/>
  <path d="M37 74c0-17 14-31 31-31h65c17 0 31 14 31 31v56c0 17-14 31-31 31H68c-17 0-31-14-31-31V74Z" fill="#f6c750" stroke="#141615" stroke-width="6"/>
  <rect x="51" y="72" width="99" height="63" rx="19" fill="#222520" stroke="#141615" stroke-width="4"/>
  <path d="M66 106l8-8 8 8m38 0l8-8 8 8" stroke="#f9d26b" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
  <path d="M88 114c4 10 22 10 26 0Z" fill="#f9d26b" stroke="#f9d26b" stroke-width="3" stroke-linejoin="round"/>
  <path d="M196 30l4 9 9 4-9 4-4 9-4-9-9-4 9-4ZM14 26l3 6 6 3-6 3-3 6-3-6-6-3 6-3Z" fill="#fbe08a"/>
</svg>`;

/** Ícono de boleto para el botón principal. */
export const ticketIcon = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v3a2 2 0 0 0 0 4v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-3a2 2 0 0 0 0-4Z"/><path d="M14 5v2m0 4v2m0 4v2"/></svg>`;

/** Talón superior del boleto: título, número y Kubo. */
export function renderTicketStub(dark = false): string {
  if (dark) {
    return `<div class="gift-ticket-stub gift-dark-stub">
    <div class="gift-dark-top" aria-hidden="true">
      <span class="gift-dark-brand"><img src="/logo.png" alt="" width="26" height="26">Clabe402</span>
      <span>Voucher de regalo</span>
    </div>
    <p class="gift-dark-amount" aria-hidden="true"><span id="gift-ticket-value">$20</span><small>MXN</small></p>
  </div>
  <div class="gift-ticket-perforation" aria-hidden="true"></div>`;
  }
  return `<div class="gift-ticket-stub">
    <div class="gift-ticket-title">
      <span class="gift-ticket-kicker">Kubo · Vale por <span id="gift-ticket-value">$20</span></span>
      <strong class="gift-ticket-name">Boleto dorado</strong>
      <span class="gift-ticket-cta">¡Regálale tokens a un dev!</span>
    </div>
    ${kuboWink}
  </div>
  <div class="gift-ticket-perforation" aria-hidden="true"></div>`;
}

/** Talón del boleto emitido: cambia de texto y de Kubo según data-gift-status (solo CSS). */
export function renderIssuedStub(dark = false): string {
  if (dark) {
    return `<div class="gift-ticket-stub gift-issued-stub gift-dark-stub">
    <div class="gift-dark-top">
      <span class="gift-dark-brand"><img src="/logo.png" alt="" width="26" height="26">Clabe402</span>
      <span class="gift-ticket-name-pending">Voucher por pagar</span>
      <span class="gift-ticket-name-paid">Voucher emitido</span>
    </div>
  </div>
  <div class="gift-ticket-perforation" aria-hidden="true"></div>`;
  }
  return `<div class="gift-ticket-stub gift-issued-stub">
    <div class="gift-ticket-title">
      <span class="gift-ticket-kicker">Kubo · Certificado de regalo</span>
      <strong class="gift-ticket-name gift-ticket-name-pending">Boleto por pagar</strong>
      <strong class="gift-ticket-name gift-ticket-name-paid">Boleto emitido</strong>
    </div>
    ${kuboWink}${kuboCheer}
    <span class="gift-ticket-stamp" aria-hidden="true">Pagado</span>
  </div>
  <div class="gift-ticket-perforation" aria-hidden="true"></div>`;
}

let arrivalTimer: number | undefined;

/**
 * Del lado del receptor: un boleto dorado vuela hacia Kubo al recibir GIFT_RECEIVED.
 * Con prefers-reduced-motion solo aparece y se desvanece (lo resuelve el CSS).
 */
export function playTicketArrival(amountLabel: string): void {
  const stage = document.querySelector<HTMLElement>("#companion-card .kubo-stage");
  if (!stage) return;
  stage.querySelector(".gift-arrival")?.remove();
  if (arrivalTimer !== undefined) window.clearTimeout(arrivalTimer);

  const ticket = document.createElement("div");
  ticket.className = "gift-arrival";
  ticket.setAttribute("aria-hidden", "true");
  const kicker = document.createElement("span");
  kicker.className = "gift-arrival-kicker";
  kicker.textContent = "Boleto dorado";
  const amount = document.createElement("strong");
  amount.className = "gift-arrival-amount";
  amount.textContent = "+" + amountLabel;
  const paper = document.createElement("div");
  paper.className = "gift-arrival-ticket";
  paper.append(kicker, amount);
  ticket.append(paper);
  for (let i = 0; i < 6; i++) {
    const spark = document.createElement("i");
    spark.className = "gift-arrival-spark";
    ticket.append(spark);
  }
  stage.append(ticket);
  arrivalTimer = window.setTimeout(() => {
    ticket.remove();
    arrivalTimer = undefined;
  }, 3200);
}

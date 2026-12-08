/* The "add balance" card: CoDi QR, amount buttons, voucher, and "Esperando tu pago…".
 * It only consumes the existing gateway flow (POST /v1/charges/codi, GET /v1/account/balance, voucher redeem). */
import QRCode from "qrcode";
import type { Charge } from "@refillmx/shared";
import { account, balance, createCharge, redeemVoucher } from "./api";
import { icons } from "./icons";

export type PaidHow = "codi" | "voucher";
export type PaymentOptions = {
  charge: Charge | null;
  title: string;
  text: string;
  allowCent: boolean;
  /** Why a voucher can't be used right now, or null when it can. */
  voucherBlocked: () => string | null;
  onPaid: (balanceMxn: string, how: PaidHow, amount: string) => void;
  peso: (value: string | number) => string;
};

const POLL_MS = 3000;
const WATCH_MS = 15 * 60_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

export function paymentCard(options: PaymentOptions) {
  const card = h("div", "pay-card");
  const title = h("p", "pay-title", options.title);
  const intro = h("p", "pay-text", options.text);

  const amounts = h("div", "amounts");
  amounts.setAttribute("role", "group");
  amounts.setAttribute("aria-label", "Monto a recargar");
  const more = h("div", "amounts amounts-more");
  more.hidden = true;
  const amountButton = (value: number, label: string, parent: HTMLElement) => {
    const button = h("button", "", label);
    button.type = "button";
    button.dataset.amount = String(value);
    button.setAttribute("aria-pressed", "false");
    button.addEventListener("click", () => void choose(value));
    parent.append(button);
    return button;
  };
  amountButton(20, "$20", amounts);
  amountButton(50, "$50", amounts);
  const other = h("button", "", "Otro");
  other.type = "button";
  other.setAttribute("aria-expanded", "false");
  other.addEventListener("click", () => {
    more.hidden = !more.hidden;
    other.setAttribute("aria-expanded", String(!more.hidden));
  });
  amounts.append(other);
  amountButton(10, "$10", more);
  if (options.allowCent) amountButton(0.01, "$0.01 (prueba)", more);

  const qrWrap = h("figure", "qr");
  const qrImg = h("img");
  qrImg.width = 200;
  qrImg.height = 200;
  qrImg.alt = "";
  const qrCaption = h("figcaption", "", "Abre la app de tu banco, entra a CoDi y escanea este código.");
  const save = h("a", "save-qr", "¿Estás en tu celular? Guarda el QR y ábrelo desde la app de tu banco.");
  save.setAttribute("download", "pago-codi-refillmx.png");
  save.hidden = true;
  qrWrap.append(qrImg, qrCaption, save);

  const status = h("p", "pay-status");
  status.setAttribute("role", "status");
  const statusDot = h("span", "dot");
  const statusText = h("span", "", "Preparando tu código…");
  status.append(statusDot, statusText);

  const actions = h("div", "pay-actions");
  const voucherButton = h("button", "ghost-btn");
  voucherButton.type = "button";
  voucherButton.innerHTML = icons.ticket;
  voucherButton.append(document.createTextNode("Voucher"));
  voucherButton.setAttribute("aria-expanded", "false");
  actions.append(voucherButton);

  const voucherForm = h("form", "voucher-form");
  voucherForm.hidden = true;
  const voucherLabel = h("label", "sr-only", "Código del voucher");
  const voucherInput = h("input");
  voucherInput.id = "voucher-" + Math.random().toString(36).slice(2, 8);
  voucherLabel.htmlFor = voucherInput.id;
  voucherInput.placeholder = "Escribe tu código";
  voucherInput.autocomplete = "off";
  voucherInput.spellcheck = false;
  voucherInput.maxLength = 40;
  voucherInput.setAttribute("autocapitalize", "characters");
  const voucherSubmit = h("button", "primary small", "Canjear");
  voucherSubmit.type = "submit";
  const voucherError = h("p", "error");
  voucherError.setAttribute("role", "alert");
  voucherForm.append(voucherLabel, voucherInput, voucherSubmit, voucherError);
  voucherButton.addEventListener("click", () => {
    voucherForm.hidden = !voucherForm.hidden;
    voucherButton.setAttribute("aria-expanded", String(!voucherForm.hidden));
    if (!voucherForm.hidden) voucherInput.focus();
  });

  const legal = h("p", "pay-legal", "Pagas con CoDi desde tu banco, sin tarjeta y sin comisión. El saldo no se puede retirar en efectivo.");
  card.append(title, intro, amounts, more, qrWrap, status, actions, voucherForm, legal);

  let current: Charge | null = null;
  let finished = false;
  let watchToken = 0;
  let baseline: number | undefined;

  const setStatus = (text: string, tone: "wait" | "ok" | "warn" = "wait") => {
    statusText.textContent = text;
    status.dataset.tone = tone;
  };

  const setPressed = (value: number) => {
    for (const button of card.querySelectorAll<HTMLButtonElement>("[data-amount]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.amount) === value));
    }
    other.setAttribute("aria-pressed", String(value !== 20 && value !== 50));
  };

  async function showCharge(charge: Charge) {
    current = charge;
    setPressed(Number(charge.amount_mxn));
    if (charge.qr_payload) {
      const url = await QRCode.toDataURL(charge.qr_payload, { width: 400, margin: 1, errorCorrectionLevel: "M" });
      qrImg.src = url;
      qrImg.alt = "Código QR de CoDi para pagar " + options.peso(charge.amount_mxn);
      save.href = url;
      save.hidden = false;
      qrWrap.dataset.ready = "true";
      setStatus("Esperando tu pago de " + options.peso(charge.amount_mxn) + "…");
    } else if (charge.payment_url && /^https:\/\//.test(charge.payment_url)) {
      qrWrap.dataset.ready = "link";
      const link = h("a", "primary", "Pagar con CoDi");
      link.href = charge.payment_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      qrWrap.replaceChildren(link, qrCaption);
      setStatus("Esperando tu pago de " + options.peso(charge.amount_mxn) + "…");
    } else {
      setStatus("Preparando tu código…");
    }
    void watch();
  }

  async function choose(amount: number) {
    if (finished) return;
    if (current && Number(current.amount_mxn) === amount && current.status !== "EXPIRED") return;
    setPressed(amount);
    qrWrap.dataset.ready = "false";
    setStatus("Preparando tu código…");
    try {
      await showCharge(await createCharge(amount));
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "No pudimos crear el cobro.", "warn");
    }
  }

  async function watch() {
    const token = ++watchToken;
    const owner = account.key;
    if (baseline === undefined) baseline = Number((await balance().catch(() => null))?.balance_mxn ?? 0);
    const until = Date.now() + WATCH_MS;
    while (!finished && token === watchToken && account.key === owner && Date.now() < until) {
      await sleep(POLL_MS);
      if (finished || token !== watchToken || !card.isConnected) return;
      const snapshot = await balance().catch(() => null);
      if (!snapshot) continue;
      const now = Number(snapshot.balance_mxn);
      if (now > baseline) {
        finish(snapshot.balance_mxn, "codi", (now - baseline).toFixed(2));
        return;
      }
      const pending = snapshot.pending_charge;
      if (current && pending?.id === current.id) {
        if (!current.qr_payload && pending.qr_payload) return void showCharge(pending);
        if (pending.status === "EXPIRED" || pending.status === "FAILED") {
          current = { ...current, status: pending.status };
          qrWrap.dataset.ready = "false";
          setStatus("Este código ya venció. Elige un monto para generar otro.", "warn");
          return;
        }
      }
    }
    if (!finished && token === watchToken && Date.now() >= until) {
      setStatus("Dejamos de esperar este pago. Si ya pagaste, tu saldo se actualiza solo.", "warn");
    }
  }

  function finish(balanceMxn: string, how: PaidHow, amount: string) {
    finished = true;
    watchToken++;
    card.dataset.state = "paid";
    for (const el of [amounts, more, qrWrap, actions, voucherForm, legal]) el.hidden = true;
    title.textContent = how === "voucher" ? "Voucher canjeado" : "¡Pago recibido!";
    intro.textContent = (how === "voucher" ? "Tu saldo ahora es " : "Se sumaron " + options.peso(amount) + ". Tu saldo: ") +
      options.peso(balanceMxn) + ".";
    setStatus(how === "voucher" ? "Listo." : "Listo. Seguimos.", "ok");
    options.onPaid(balanceMxn, how, amount);
  }

  voucherForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    voucherError.textContent = "";
    const code = voucherInput.value.trim();
    if (!code) return void (voucherError.textContent = "Escribe el código de tu voucher.");
    const blocked = options.voucherBlocked();
    if (blocked) return void (voucherError.textContent = blocked);
    voucherSubmit.disabled = true;
    try {
      const result = await redeemVoucher(code);
      finish(result.balance_mxn, "voucher", result.balance_mxn);
    } catch (error) {
      voucherError.textContent = error instanceof Error ? error.message : "No pudimos canjear ese código.";
    } finally {
      voucherSubmit.disabled = false;
    }
  });

  if (options.charge) void showCharge(options.charge);
  else void choose(20);

  return {
    el: card,
    stop() {
      finished = true;
      watchToken++;
    },
  };
}

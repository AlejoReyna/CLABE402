/* The "add balance" card: CoDi push to your phone or QR, amount buttons, voucher, and the same steps the CLI
 * prints in the terminal (`clabe402 recargar`): Recarga → solicitud enviada → Esperando tu pago… → Pago recibido →
 * GPU arrancando… → GPU lista → seguimos. It only consumes the existing gateway flow (POST /v1/charges/codi with
 * method qr|push, GET /v1/account/balance, POST /v1/warmup, voucher redeem). */
import QRCode from "qrcode";
import type { Charge } from "@refillmx/shared";
import type { TopupPricingInfo } from "./access";
import { account, balance, createCharge, phone, redeemVoucher, warmup } from "./api";
import { icons } from "./icons";

export type PaidHow = "codi" | "voucher";
export type PaymentOptions = {
  charge: Charge | null;
  title: string;
  text: string;
  allowCent: boolean;
  /** The balance moved: update the pill right away. */
  onPaid: (balanceMxn: string, how: PaidHow, amount: string) => void;
  /** Payment in and GPU answering: the thread can go on. */
  onReady?: () => void;
  /** Last line once the GPU is ready, e.g. "Sigo con tu mensaje." */
  readyText?: string;
  /** Amount preselected by the wallet's quick selector (one of the backend tiers: 10/20/50). */
  initialAmount?: number;
  /** Preview mode: no CoDi charging UI at all (amounts/methods/QR hidden); voucher redemption stays. */
  allowCodi?: boolean;
  /** Precios promocionales de recarga y límite diario para esta cuenta (desde GET /v1/account/access). */
  topupPricing?: TopupPricingInfo;
  /** false when the selected model does not run on the gateway's own GPU (it starts with the request, or is
   *  always on): then the card goes on after the payment without polling /v1/warmup for that GPU. */
  waitGpu?: boolean;
  peso: (value: string | number) => string;
};

const POLL_MS = 3000;
const WATCH_MS = 15 * 60_000;
const GPU_POLL_MS = 7000;
const GPU_MAX_MS = 8 * 60_000;
const GPU_TYPICAL_MS = 150_000;
const FRESH_MS = 30_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const mmss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

/* ─── The process log: one line per step, like the terminal ──────────────── */
type Tone = "wait" | "ok" | "warn" | "info";
const marks: Record<Tone, string> = { wait: "◌", ok: "✓", warn: "!", info: "●" };

export function processLog() {
  const el = h("ol", "steps");
  el.setAttribute("aria-live", "polite");
  const lines = new Map<string, { li: HTMLLIElement; text: HTMLSpanElement; meta: HTMLSpanElement; bar?: HTMLElement }>();
  function line(key: string, tone: Tone, text: string, meta = "", sub = false) {
    let found = lines.get(key);
    if (!found) {
      const li = h("li");
      const mark = h("span", "mark");
      mark.setAttribute("aria-hidden", "true");
      const body = h("span", "line");
      const t = h("span", "text");
      const m = h("span", "meta");
      body.append(t, m);
      li.append(mark, body);
      el.append(li);
      found = { li, text: t, meta: m };
      lines.set(key, found);
    }
    found.li.dataset.tone = tone;
    found.li.dataset.key = key;
    found.li.classList.toggle("sub", sub);
    found.li.querySelector(".mark")!.textContent = sub ? "" : marks[tone];
    found.text.textContent = text;
    found.meta.textContent = meta;
    return found;
  }
  function progress(key: string, fraction: number | null) {
    const found = lines.get(key);
    if (!found) return;
    if (fraction === null) {
      found.bar?.remove();
      found.bar = undefined;
      return;
    }
    if (!found.bar) {
      found.bar = h("span", "bar");
      found.bar.append(h("i"));
      found.li.querySelector(".line")!.append(found.bar);
    }
    (found.bar.firstChild as HTMLElement).style.width = Math.round(Math.min(0.96, Math.max(0.04, fraction)) * 100) + "%";
  }
  return { el, line, progress, has: (key: string) => lines.has(key) };
}

/** Waits until the gateway reports the GPU ready from a recent probe (the CLI's rule, with room for the payment's own probe). */
export async function waitForGpu(log: ReturnType<typeof processLog>, alive: () => boolean) {
  const since = Date.now();
  let shown = false;
  for (;;) {
    const status = await warmup().catch(() => undefined);
    if (!alive()) return false;
    // The payment itself fires a probe a moment before we start asking, so a probe from the last 30 s counts.
    const fresh = status?.checked_at ? Date.parse(status.checked_at) >= since - FRESH_MS : Date.now() - since > 35_000;
    if (status?.status === "ready" && fresh) {
      log.progress("gpu", null);
      log.line("gpu", "ok", "GPU lista", "en " + mmss(Date.now() - since));
      return true;
    }
    if (Date.now() - since > GPU_MAX_MS) {
      log.progress("gpu", null);
      log.line("gpu", "warn", "La GPU tardó más de lo normal", "Lo intento de todos modos");
      return false;
    }
    // Only show "arrancando" once the GPU is really cold, so a warm GPU reads "GPU lista en 0:00" like the terminal.
    if (shown || Date.now() - since > 1_500 || (status && fresh)) {
      shown = true;
      log.line("gpu", "wait", "GPU arrancando… " + mmss(Date.now() - since), "normal: ~2:30");
      log.progress("gpu", (Date.now() - since) / GPU_TYPICAL_MS);
    }
    const tick = setInterval(() => {
      if (!alive()) return clearInterval(tick);
      if (!shown) return;
      log.line("gpu", "wait", "GPU arrancando… " + mmss(Date.now() - since), "normal: ~2:30");
      log.progress("gpu", (Date.now() - since) / GPU_TYPICAL_MS);
    }, 1000);
    await sleep(status ? GPU_POLL_MS : 2_000);
    clearInterval(tick);
    if (!alive()) return false;
  }
}

/** A message with no payment hit a cold GPU (503 gpu_warming_up): show the GPU line and go on when it answers. */
export function gpuCard(onReady: () => void, alternative?: { name: string; use: () => void }) {
  const card = h("div", "pay-card gpu-card");
  const log = processLog();
  card.append(log.el);
  let stopped = false;
  log.line("gpu", "wait", "GPU arrancando… 0:00", "normal: ~2:30");
  if (alternative) {
    // The second model runs on a managed service that is always on, so it can answer while the GPU wakes up.
    const button = h("button", "ghost-btn md-ripple", "Responder ya con " + alternative.name);
    button.type = "button";
    button.addEventListener("click", () => {
      stopped = true;
      card.dataset.state = "paid";
      card.classList.add("md-200-morph");
      alternative.use();
    });
    card.append(button);
  }
  void waitForGpu(log, () => !stopped && card.isConnected).then(() => {
    if (stopped || !card.isConnected) return;
    log.line("go", "ok", "Sigo con tu mensaje.");
    card.dataset.state = "paid";
    card.classList.add("md-200-morph");
    onReady();
  });
  return { el: card, stop() { stopped = true; } };
}

export function paymentCard(options: PaymentOptions) {
  const card = h("div", "pay-card");
  const httpHead = h("div", "pay-http font-digits");
  const httpLabel = h("span", "pay-http-label", "HTTP 402 · SALDO INSUFICIENTE");
  const httpBalance = h("span", "pay-balance font-digits", "");
  httpHead.append(httpLabel, httpBalance);
  const title = h("p", "pay-title", options.title);
  const intro = h("p", "pay-text", options.text);

  const amounts = h("div", "amounts");
  amounts.setAttribute("role", "group");
  amounts.setAttribute("aria-label", "Monto a recargar");
  const more = h("div", "amounts amounts-more");
  more.hidden = true;
  const tierCharge = (creditValue: number) =>
    options.topupPricing?.tiers.find((t) => t.credit_mxn === creditValue)?.charge_mxn;
  const chargeTier = (c: Charge) => Number(c.credit_mxn ?? c.amount_mxn);
  const amountButton = (value: number, label: string, parent: HTMLElement) => {
    const button = h("button", "md-ripple");
    button.type = "button";
    button.dataset.amount = String(value);
    button.setAttribute("aria-pressed", "false");
    const realCharge = tierCharge(value);
    if (realCharge !== undefined && realCharge !== value) {
      const main = h("span", "amount-main", label);
      const sub = h("span", "amount-sub", "pagas " + options.peso(realCharge));
      button.append(main, sub);
    } else {
      button.textContent = label;
    }
    button.addEventListener("click", () => void choose(value));
    parent.append(button);
    return button;
  };
  amountButton(10, "$10", amounts);
  amountButton(20, "$20", amounts);
  amountButton(50, "$50", amounts);
  if (options.allowCent) { amountButton(0.01, "$0.01 (prueba)", more); more.hidden = false; }

  // How to pay: a CoDi request to your phone (the CLI's --push) or a QR to scan (--qr).
  const methods = h("div", "methods");
  methods.setAttribute("role", "tablist");
  methods.setAttribute("aria-label", "Cómo pagar");
  const methodButton = (value: "push" | "qr", label: string, icon: string) => {
    const button = h("button", "md-ripple");
    button.type = "button";
    button.setAttribute("role", "tab");
    button.dataset.method = value;
    button.innerHTML = icon;
    button.append(document.createTextNode(label));
    button.addEventListener("click", () => void setMethod(value));
    methods.append(button);
    return button;
  };
  methodButton("push", "A mi celular", icons.phone);
  methodButton("qr", "Código QR", icons.qr);

  const pushForm = h("form", "push-form");
  const phoneId = "phone-" + Math.random().toString(36).slice(2, 8);
  const phoneLabel = h("label", "", "Tu celular (10 dígitos)");
  phoneLabel.htmlFor = phoneId;
  const phoneRow = h("div", "push-row");
  const phoneInput = h("input");
  phoneInput.id = phoneId;
  phoneInput.type = "tel";
  phoneInput.inputMode = "numeric";
  phoneInput.autocomplete = "tel-national";
  phoneInput.placeholder = "55 1234 5678";
  phoneInput.maxLength = 14;
  phoneInput.value = phone.get();
  const pushSubmit = h("button", "primary small md-ripple-dark", "Mandar cobro");
  pushSubmit.type = "submit";
  phoneRow.append(phoneInput, pushSubmit);
  const pushNote = h("p", "push-note", "Te llega una solicitud de cobro CoDi a la app de tu banco. Solo la autorizas.");
  const pushError = h("p", "error");
  pushError.setAttribute("role", "alert");
  pushForm.append(phoneLabel, phoneRow, pushNote, pushError);

  const qrWrap = h("figure", "qr");
  const qrImg = h("img");
  qrImg.width = 200;
  qrImg.height = 200;
  qrImg.alt = "";
  const qrCaption = h("figcaption", "", "Abre la app de tu banco, entra a CoDi y escanea este código.");
  const save = h("a", "save-qr", "¿Estás en tu celular? Guarda el QR y ábrelo desde la app de tu banco.");
  save.setAttribute("download", "pago-codi-clabe402.png");
  save.hidden = true;
  qrWrap.append(qrImg, qrCaption, save);

  const log = processLog();

  const actions = h("div", "pay-actions");
  const voucherButton = h("button", "ghost-btn md-ripple");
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
  const voucherSubmit = h("button", "primary small md-ripple-dark", "Canjear");
  voucherSubmit.type = "submit";
  const voucherError = h("p", "error");
  voucherError.setAttribute("role", "alert");
  voucherForm.append(voucherLabel, voucherInput, voucherSubmit, voucherError);
  voucherButton.addEventListener("click", () => {
    voucherForm.hidden = !voucherForm.hidden;
    voucherButton.setAttribute("aria-expanded", String(!voucherForm.hidden));
    if (!voucherForm.hidden) voucherInput.focus();
  });

  const dailyLimit = options.topupPricing?.daily_limit_mxn;
  const creditedToday = Number(options.topupPricing?.credited_today_mxn ?? 0);
  const limitNote = dailyLimit
    ? ` Límite diario: $${dailyLimit} MXN` + (creditedToday > 0 ? ` (llevas ${options.peso(creditedToday)} hoy).` : ".")
    : "";
  const legal = h("p", "pay-legal", "Pagas con CoDi desde tu banco, sin tarjeta y sin comisión. El saldo no se puede retirar en efectivo." + limitNote);
  card.append(httpHead, title, intro, amounts, more, methods, pushForm, qrWrap, log.el, actions, voucherForm, legal);

  let current: Charge | null = null;
  let finished = false;
  let stopped = false;
  let watchToken = 0;
  let baseline: number | undefined;
  let method: "push" | "qr" = "qr";
  let amount = options.initialAmount ?? 20;
  let clock: ReturnType<typeof setInterval> | undefined;
  /** The QR charge the 402 brought, kept for when you switch to "Código QR". */
  let spare: Charge | null = options.charge?.method === "qr" ? options.charge : null;

  const alive = () => !stopped && card.isConnected;

  const setPressed = (value: number) => {
    for (const button of card.querySelectorAll<HTMLButtonElement>("[data-amount]")) {
      button.setAttribute("aria-pressed", String(Number(button.dataset.amount) === value));
    }
  };

  function setMethod(value: "push" | "qr", create = true) {
    if (finished) return;
    method = value;
    card.dataset.method = value;
    for (const button of methods.querySelectorAll<HTMLButtonElement>("[data-method]")) {
      button.setAttribute("aria-selected", String(button.dataset.method === value));
    }
    pushForm.hidden = value !== "push";
    qrWrap.hidden = value !== "qr";
    if (value === "qr" && create && spare && !current) {
      void showCharge(spare);
      spare = null;
      return;
    }
    if (value === "qr" && create && (!current || current.method !== "qr" || chargeTier(current) !== amount ||
      current.status === "EXPIRED")) void choose(amount, true);
    if (value === "push" && !phoneInput.value) phoneInput.focus();
  }

  async function knownBalance() {
    if (baseline === undefined) baseline = Number((await balance().catch(() => null))?.balance_mxn ?? 0);
    return baseline;
  }

  /** The first lines of the terminal: what we're charging and where it went. */
  async function announce(charge: Charge, digits?: string) {
    const before = await knownBalance();
    httpBalance.textContent = "saldo " + options.peso(before) + " MXN";
    const creditLabel = charge.credit_mxn && charge.credit_mxn !== charge.amount_mxn
      ? `Recarga de ${options.peso(charge.credit_mxn)} MXN (cobro CoDi ${options.peso(charge.amount_mxn)})`
      : "Recarga de " + options.peso(charge.amount_mxn) + " MXN con CoDi";
    log.line("charge", "info", creditLabel, "saldo actual " + options.peso(before));
    log.line("sent", "info", charge.method === "push" && digits
      ? "Te mandamos la solicitud de cobro CoDi al …" + digits.slice(-4) + ". Autorízala en la app de tu banco."
      : "Escanea el código con la app de tu banco (CoDi).", "", true);
    startClock(charge);
  }

  function startClock(charge: Charge) {
    if (clock) clearInterval(clock);
    const started = Date.now();
    const deadline = charge.expires_at ? Date.parse(charge.expires_at) : started + 6 * 60_000;
    const paint = () => {
      if (finished || !alive()) return void clearInterval(clock);
      if (Date.now() >= deadline) {
        clearInterval(clock);
        log.line("wait", "warn", "El cobro venció sin pago", "Elige un monto para generar otro");
        return;
      }
      log.line("wait", "wait", "Esperando tu pago… " + mmss(Date.now() - started), "vence en " + mmss(deadline - Date.now()));
    };
    paint();
    clock = setInterval(paint, 1000);
  }

  async function showCharge(charge: Charge, digits?: string) {
    current = charge;
    amount = chargeTier(charge);
    setPressed(amount);
    if (charge.method === "push") {
      await announce(charge, digits);
    } else if (charge.qr_payload) {
      const url = await QRCode.toDataURL(charge.qr_payload, { width: 400, margin: 1, errorCorrectionLevel: "M" });
      qrImg.src = url;
      qrImg.alt = "Código QR de CoDi para pagar " + options.peso(charge.amount_mxn);
      save.href = url;
      save.hidden = false;
      qrWrap.dataset.ready = "true";
      await announce(charge);
    } else if (charge.payment_url && /^https:\/\//.test(charge.payment_url)) {
      qrWrap.dataset.ready = "link";
      const link = h("a", "primary md-ripple-dark", "Pagar con CoDi");
      link.href = charge.payment_url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      qrWrap.replaceChildren(link, qrCaption);
      await announce(charge);
    } else {
      log.line("wait", "wait", "Preparando tu código…");
    }
    void watch();
  }

  async function choose(value: number, force = false) {
    if (finished) return;
    amount = value;
    setPressed(value);
    // Push asks for the phone first; the charge goes out when you press "Mandar cobro".
    if (method === "push") {
      const realCharge = tierCharge(value);
      const labelAmount = realCharge !== undefined && realCharge !== value
        ? `${options.peso(value)} (pagas ${options.peso(realCharge)})` : options.peso(value);
      if (current?.method === "push" && chargeTier(current) !== value) pushSubmit.textContent = "Mandar cobro de " + labelAmount;
      return;
    }
    if (!force && current && current.method === "qr" && chargeTier(current) === value && current.status !== "EXPIRED") return;
    qrWrap.dataset.ready = "false";
    log.line("wait", "wait", "Preparando tu código…");
    try {
      await showCharge(await createCharge(value));
    } catch (error) {
      log.line("wait", "warn", error instanceof Error ? error.message : "No pudimos crear el cobro.");
    }
  }

  pushForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    pushError.textContent = "";
    const digits = phoneInput.value.replace(/\D/g, "").slice(-10);
    if (digits.length !== 10) return void (pushError.textContent = "Escribe tus 10 dígitos, sin +52.");
    pushSubmit.disabled = true;
    try {
      const charge = await createCharge(amount, digits);
      phone.set(digits);
      phoneInput.value = digits.replace(/(\d{2})(\d{4})(\d{4})/, "$1 $2 $3");
      pushSubmit.textContent = "Mandar otra vez";
      await showCharge(charge, digits);
    } catch (error) {
      pushError.textContent = error instanceof Error ? error.message : "No pudimos mandar el cobro.";
    } finally {
      pushSubmit.disabled = false;
    }
  });

  async function watch() {
    const token = ++watchToken;
    const owner = account.key;
    const start = await knownBalance();
    const until = Date.now() + WATCH_MS;
    while (!finished && token === watchToken && account.key === owner && Date.now() < until) {
      await sleep(POLL_MS);
      if (finished || token !== watchToken || !alive()) return;
      const snapshot = await balance().catch(() => null);
      if (!snapshot) continue;
      const now = Number(snapshot.balance_mxn);
      if (now > start) {
        void finish(snapshot.balance_mxn, "codi", (now - start).toFixed(2));
        return;
      }
      const pending = snapshot.pending_charge;
      if (current && pending?.id === current.id) {
        if (current.method === "qr" && !current.qr_payload && pending.qr_payload) return void showCharge(pending);
        if (pending.status === "EXPIRED" || pending.status === "FAILED") {
          current = { ...current, status: pending.status };
          qrWrap.dataset.ready = "false";
          if (clock) clearInterval(clock);
          log.line("wait", "warn", pending.status === "FAILED" ? "El banco rechazó el cobro" : "Este cobro ya venció",
            "Elige un monto para generar otro");
          return;
        }
      }
    }
    if (!finished && token === watchToken && Date.now() >= until) {
      log.line("wait", "warn", "Dejamos de esperar este pago", "Si ya pagaste, tu saldo se actualiza solo");
    }
  }

  async function finish(balanceMxn: string, how: PaidHow, paid: string) {
    finished = true;
    watchToken++;
    if (clock) clearInterval(clock);
    card.dataset.state = "paid";
    card.classList.add("md-200-morph");
    httpLabel.textContent = how === "voucher" ? "HTTP 200 · ACREDITADO" :
      "HTTP 200 · ACREDITADO (+" + options.peso(paid) + " MXN)";
    httpBalance.textContent = current?.id ? "folio " + current.id.slice(0, 8) : "saldo " + options.peso(balanceMxn) + " MXN";
    for (const el of [amounts, more, methods, pushForm, qrWrap, actions, voucherForm, legal]) el.hidden = true;
    title.textContent = how === "voucher" ? "Voucher canjeado" : "¡Pago recibido!";
    intro.textContent = (how === "voucher" ? "Tu saldo ahora es " : "Se sumaron " + options.peso(paid) + ". Tu saldo: ") +
      options.peso(balanceMxn) + ".";
    if (!log.has("charge") && how === "voucher") log.line("charge", "info", "Canje de voucher");
    log.line("wait", "ok", how === "voucher" ? "Voucher canjeado" : "Pago recibido", "saldo " + options.peso(balanceMxn) + " MXN");
    const waitGpu = options.waitGpu ?? true;
    if (waitGpu) log.line("gpu-note", "info", "La GPU ya se está prendiendo (la enciende el pago).", "", true);
    options.onPaid(balanceMxn, how, paid);
    if (waitGpu) await waitForGpu(log, alive);
    if (!alive()) return;
    log.line("go", "ok", options.readyText ?? "Listo. Ya puedes escribir.");
    options.onReady?.();
  }

  voucherForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    voucherError.textContent = "";
    const code = voucherInput.value.trim();
    if (!code) return void (voucherError.textContent = "Escribe el código de tu voucher.");
    voucherSubmit.disabled = true;
    try {
      const result = await redeemVoucher(code);
      void finish(result.balance_mxn, "voucher", result.balance_mxn);
    } catch (error) {
      voucherError.textContent = error instanceof Error ? error.message : "No pudimos canjear ese código.";
    } finally {
      voucherSubmit.disabled = false;
    }
  });

  // Preview: CoDi charging is switched off in the chat — the card only offers the voucher.
  const allowCodi = options.allowCodi ?? true;
  if (!allowCodi) {
    for (const el of [amounts, more, methods, pushForm, qrWrap, legal]) el.hidden = true;
    voucherForm.hidden = false;
    voucherButton.setAttribute("aria-expanded", "true");
  }

  // Push first when we know your phone (like `clabe402 recargar --push`) or when you're on the phone itself,
  // where you can't scan your own screen. Otherwise the QR, which the 402 already brings.
  const onPhone = matchMedia("(pointer: coarse)").matches;
  if (!allowCodi) {
    // Voucher-only: no charge is shown or watched; redeeming the voucher finishes the card.
  } else if (phone.get() || onPhone) {
    setMethod("push", false);
    setPressed(amount);
  } else {
    setMethod("qr", false);
    spare = null;
    if (options.charge) void showCharge(options.charge);
    else void choose(amount, true);
  }

  return {
    el: card,
    stop() {
      stopped = true;
      finished = true;
      watchToken++;
      if (clock) clearInterval(clock);
    },
  };
}

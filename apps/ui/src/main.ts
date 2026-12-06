import "./style.css";
import { initAudio, playTone } from "./audio";
import QRCode from "qrcode";
import {
  accountSchema, chargeSchema, eventSchema, fundHandle, fundInput, modelListSchema, publicConfigSchema, readSse, routingInput,
  sessionSchema,
} from "@refillmx/shared";
import type { Account, Charge, DomainEvent } from "@refillmx/shared";
import { icon } from "./icons";
import {
  createGiftCheckout, renderCheckoutModeSwitch, renderGiftCheckout,
  type CheckoutMode, type GiftCheckoutController,
} from "./gift";
import {
  applyLiveAccount, autonomyText, liveDone, liveFailed, liveWorking, renderLiveAccount, reservedBalance, setLiveBalance,
} from "./live-account";
import { native, notification, setupNative, type PopoverAnchor } from "./native";
import {
  createPanelViewController, renderPanelStage, renderPanelTabs,
  type PanelViewController, type PanelViewDefinition, type PanelViewId,
} from "./panel-views";

type Status = "IDLE" | "WORKING" | "THREAD_DONE" | "LOW_BALANCE" | "PAYMENT_PENDING_402" | "RECHARGED";
type Amount = 0.01 | 10 | 20 | 50;

const statuses: Record<Status, [string, string]> = {
  IDLE: ["Listo para trabajar", "Kubo vigila tu saldo mientras tu agente trabaja."],
  WORKING: ["Kubo está trabajando", "Tu agente usa el modelo. El cargo exacto llega al terminar."],
  THREAD_DONE: ["¡Terminé!", "Tu consumo quedó registrado en el saldo."],
  LOW_BALANCE: ["Saldo bajo", "Recarga antes de tu próxima solicitud."],
  PAYMENT_PENDING_402: ["Solicitud en pausa", "Recarga para volver a enviar tu solicitud con la misma clave."],
  RECHARGED: ["Saldo acreditado", "Pago confirmado. Tu mismo acceso ya puede seguir trabajando."],
};
const app = document.querySelector<HTMLDivElement>("#app")!;
const originName = "refillmx-origin";
const keyName = "refillmx-key";
let base = native ? (localStorage.getItem(originName) ?? import.meta.env.VITE_API_ORIGIN ?? "") : window.location.origin;
let key = localStorage.getItem(keyName) ?? "";
let account: Account | undefined;
let charge: Charge | null = null;
let status: Status = "IDLE";
let amount: Amount = 20;
let testCent = false;
let method: Charge["method"] = "qr";
let paused: { prompt: string; model: string } | null = null;
let viewer: AbortController | undefined;
let starting: Promise<void> | undefined;
let connecting = false;
let charging = false;
let renderingQr = 0;
let chargeExpiry: number | undefined;
let warmedUpBase = "";
let panelViews: PanelViewController | null = null;
let checkoutMode: CheckoutMode = "self";
let giftCheckout: GiftCheckoutController | null = null;
let badgePreviewRequest: AbortController | undefined;
const liveRequests = new Set<string>();

const prices = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const peso = (value: string | number) => prices.format(Number(value));
const usagePrice = new Intl.NumberFormat("es-MX", {
  style: "currency", currency: "MXN", minimumFractionDigits: 2, maximumFractionDigits: 6,
});
const root = "/kubo.svg";
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const maybeEl = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;
const say = (id: string, message: string) => {
  const target = document.getElementById(id);
  if (target) target.textContent = message;
};
const endpoint = (path: string) => base + path;

let lastHop = 0;

/** Kubo gives a small hop each time the panel opens (focus), skipped under prefers-reduced-motion. */
function hopKubo() {
  const card = maybeEl("companion-card");
  if (!card || prefersReducedMotion() || panelViews?.getActive() === "recharge") return;
  const now = Date.now();
  if (now - lastHop < 800) return;
  lastHop = now;
  card.classList.remove("kubo-hop");
  void card.offsetWidth;
  card.classList.add("kubo-hop");
}

function setPanelView(view: PanelViewId, options?: { focusTab?: boolean; instant?: boolean }) {
  panelViews?.setActive(view, options);
}

function syncRechargeBadge() {
  if (!panelViews) return;
  const needsAttention = status === "PAYMENT_PENDING_402"
    || status === "LOW_BALANCE"
    || Boolean(charge && (charge.status === "PENDING" || charge.status === "CREATING"))
    || Boolean(giftCheckout?.hasPending());
  panelViews.setBadge("recharge", needsAttention);
}

function humanError(error: unknown) {
  return error instanceof Error ? error.message : "El servicio no pudo responder.";
}

function headers(json = false) {
  return { ...(key ? { Authorization: "Bearer " + key } : {}), ...(json ? { "Content-Type": "application/json" } : {}) };
}

async function reply(response: Response) {
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error?.message ?? "El servicio no pudo responder.");
  return data as unknown;
}

function prefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let lastDialogTrigger: HTMLElement | null = null;

function openDialog(id: "settings-dialog" | "editor-dialog" | "fund-badge-dialog", focusId: string) {
  lastDialogTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const dialog = el<HTMLDialogElement>(id);
  if (!dialog.open) dialog.showModal();
  requestAnimationFrame(() => {
    document.getElementById(focusId)?.focus();
  });
}

function setLiveStatus(text: string, online: boolean) {
  const live = el("live");
  live.dataset.online = String(online);
  live.title = text;
  live.setAttribute("aria-label", text);
  say("live-text", text);
}

function applyAnchor(anchor: PopoverAnchor) {
  const bar = document.querySelector<SVGSVGElement>("#popover-caret-bar");
  const group = document.querySelector<SVGGElement>("#popover-caret-group");
  const panel = document.querySelector<HTMLElement>("#popover-panel");
  if (!bar || !group || !panel) return;
  if (anchor.caretX === null) {
    bar.toggleAttribute("hidden", true);
    panel.dataset.anchored = "false";
    return;
  }
  const width = Math.max(320, Math.round(anchor.panelWidth));
  bar.toggleAttribute("hidden", false);
  panel.dataset.anchored = "true";
  bar.setAttribute("width", String(width));
  bar.setAttribute("viewBox", "0 0 " + width + " 12");
  const offset = Math.max(4, Math.min(width - 26, anchor.caretX - 11));
  group.setAttribute("transform", "translate(" + offset.toFixed(2) + ", 0)");
}

function syncPrimaryAction() {
  if (!native) return;
  const start = document.getElementById("start-session") as HTMLButtonElement | null;
  const action = document.getElementById("primary-action") as HTMLButtonElement | null;
  const label = document.getElementById("primary-action-label");
  if (!start || !action || !label) return;
  if (!account) {
    start.hidden = false;
    action.hidden = true;
    return;
  }
  start.hidden = true;
  action.hidden = false;
  if (charge && (charge.status === "PENDING" || charge.status === "CREATING")) {
    action.disabled = false;
    action.dataset.intent = "view-charge";
    label.textContent = (charge.method === "qr" ? "Ver QR CoDi (" : "Ver cobro CoDi (") + peso(charge.amount_mxn) + ")";
    return;
  }
  const low = status === "PAYMENT_PENDING_402"
    || status === "LOW_BALANCE"
    || Number(account.balance_mxn) < Number(account.low_balance_threshold_mxn);
  if (low) {
    action.disabled = charging;
    action.dataset.intent = "recharge-now";
    label.textContent = method === "push"
      ? "Enviar CoDi Push ($" + amount + ")"
      : method === "link"
        ? "Crear enlace CoDi ($" + amount + ")"
        : "Recargar $" + amount + " MXN";
    return;
  }
  action.disabled = false;
  if (status === "RECHARGED") {
    action.dataset.intent = "connect-editor";
    label.textContent = "Conectar editor";
    return;
  }
  action.dataset.intent = "open-checkout";
  label.textContent = "Recargar créditos";
}

function setHeroError(message: string) {
  const heroError = document.getElementById("hero-error");
  if (heroError) heroError.textContent = message;
}

function syncCheckoutDescription() {
  const checkoutDescription = maybeEl("checkout-description");
  if (!checkoutDescription) return;
  checkoutDescription.hidden = checkoutMode === "gift";
  if (checkoutDescription.hidden) return;
  checkoutDescription.dataset.alert = String(status === "PAYMENT_PENDING_402");
  checkoutDescription.textContent = status === "PAYMENT_PENDING_402"
    ? "Saldo insuficiente (402). Escanea el QR para continuar."
    : "Recarga con CoDi desde tu app bancaria.";
}

function setCheckoutMode(next: CheckoutMode, options?: { focusRecipient?: boolean }) {
  checkoutMode = next;
  const checkoutCard = maybeEl("checkout-card");
  if (checkoutCard) checkoutCard.dataset.mode = next;
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-checkout-mode]")) {
    button.setAttribute("aria-pressed", String(button.dataset.checkoutMode === next));
  }
  const selfPane = maybeEl("self-checkout");
  const giftPane = maybeEl("gift-checkout");
  if (selfPane) selfPane.hidden = next !== "self";
  if (giftPane) giftPane.hidden = next !== "gift";
  say("checkout-title", next === "gift" ? "Regalar créditos" : "Recargar créditos");
  const headingIcon = maybeEl("checkout-icon");
  if (headingIcon) headingIcon.innerHTML = next === "gift" ? icon.gift : icon.qr;
  syncCheckoutDescription();
  if (options?.focusRecipient && next === "gift") giftCheckout?.focusRecipient();
}

function pulseBalance() {
  const target = maybeEl("balance");
  if (!target || prefersReducedMotion()) return;
  target.classList.remove("balance-bump");
  void target.offsetWidth;
  target.classList.add("balance-bump");
}

function setStatus(next: Status) {
  status = next;
  const [title, subtitle] = statuses[status];
  say("status-text", title);
  const left = autonomyText();
  say("status-detail", next === "LOW_BALANCE" && left ? "Te alcanza para " + left + "." : subtitle);
  const card = el("companion-card");
  card.dataset.state = status;
  if (next !== "RECHARGED") {
    delete card.dataset.celebration;
    el("gift-note").hidden = true;
    const banner = maybeEl("gift-banner");
    if (banner) banner.hidden = true;
  }
  const bubbleRecharge = maybeEl("bubble-recharge");
  if (bubbleRecharge) bubbleRecharge.hidden = !(next === "LOW_BALANCE" || next === "PAYMENT_PENDING_402");
  say("activity-status", status === "PAYMENT_PENDING_402" ? "HTTP 402" : title);
  syncCheckoutDescription();
  syncPrimaryAction();
  syncRechargeBadge();
  if (account) syncBalanceIndicator(account.balance_mxn);
}

function addActivity(message: string, side: string) {
  const list = maybeEl("activity");
  if (!list) return;
  const item = document.createElement("li");
  const description = document.createElement("span");
  const detail = document.createElement("span");
  description.textContent = message;
  detail.textContent = side;
  item.append(description, detail);
  list.prepend(item);
  while (list.children.length > 4) list.lastElementChild?.remove();
}

async function showCharge(next: Charge | null, reveal = false): Promise<void> {
  if (chargeExpiry !== undefined) window.clearTimeout(chargeExpiry);
  chargeExpiry = undefined;
  if (next?.status === "PENDING" && next.expires_at) {
    const remaining = Date.parse(next.expires_at) - Date.now();
    if (remaining <= 0) return showCharge({ ...next, status: "EXPIRED" });
    const pending = next;
    chargeExpiry = window.setTimeout(() => void showCharge({ ...pending, status: "EXPIRED" }), remaining);
  }
  charge = next;
  syncPrimaryAction();
  syncRechargeBadge();
  const revision = ++renderingQr;
  const display = el("charge");
  const checkoutCard = maybeEl("checkout-card");
  display.hidden = !next;
  display.dataset.hasQr = "false";
  if (checkoutCard) checkoutCard.dataset.hasCharge = String(Boolean(next));
  if (!next) return;
  say("charge-caption", next.status === "PAID" ? "Pago confirmado" :
    next.status === "CREATING" ? "Estamos preparando el cobro…" :
    next.status === "FAILED" ? "No se pudo completar el cobro." :
    next.status === "EXPIRED" ? "El cobro expiró. Genera otro." :
    next.method === "push" ? "Abre la notificación CoDi de tu banco y autoriza el pago." :
    "Abre CoDi en tu app bancaria, escanea y autoriza el pago.");
  say("charge-amount", peso(next.amount_mxn) + " MXN");
  const qrImage = el<HTMLImageElement>("charge-qr");
  const share = el<HTMLAnchorElement>("share-link");
  qrImage.hidden = true;
  share.hidden = !next.payment_url || next.status !== "PENDING";
  if (next.payment_url) share.href = next.payment_url;
  const autoReveal = native && reveal && status !== "RECHARGED";
  if (autoReveal && (next.status === "PENDING" || next.status === "CREATING")) {
    setPanelView("recharge");
  }
  if (next.status !== "PENDING" || !next.qr_payload) return;
  try {
    const image = await QRCode.toDataURL(next.qr_payload, { width: 236, margin: 3, errorCorrectionLevel: "M" });
    if (revision !== renderingQr) return;
    qrImage.src = image;
    qrImage.hidden = false;
    display.dataset.hasQr = "true";
    if (autoReveal && status !== "RECHARGED") setPanelView("recharge");
  } catch {
    if (revision === renderingQr) say("charge-caption", "No se pudo mostrar el QR. Prueba con CoDi Push.");
  }
}

function syncBalanceIndicator(value: string) {
  const indicator = el("balance-indicator");
  const numeric = Number(value);
  const low = numeric <= 0
    || status === "PAYMENT_PENDING_402"
    || status === "LOW_BALANCE"
    || Boolean(account && numeric < Number(account.low_balance_threshold_mxn));
  indicator.classList.toggle("empty", low);
}

let shownBalance: number | undefined;
let balanceFrame = 0;

/** Counts the visible balance down when a request is charged, so the spend reads as live. */
function paintBalance(value: number) {
  cancelAnimationFrame(balanceFrame);
  const from = shownBalance;
  shownBalance = value;
  if (from === undefined || !native || prefersReducedMotion() || value >= from || from - value > 50) {
    say("balance", peso(value));
    return;
  }
  const started = performance.now();
  const step = (now: number) => {
    const progress = Math.min(1, (now - started) / 700);
    const eased = 1 - (1 - progress) ** 3;
    say("balance", peso(from + (value - from) * eased));
    if (progress < 1) balanceFrame = requestAnimationFrame(step);
  };
  balanceFrame = requestAnimationFrame(step);
}

function setBalance(value: string) {
  if (account) account.balance_mxn = value;
  paintBalance(Number(value));
  setLiveBalance(value);
  syncBalanceIndicator(value);
  syncPrimaryAction();
  giftCheckout?.refreshBalance();
}

function showSavings(totals?: Account["codi"]) {
  say("codi-savings", peso(totals?.estimated_savings_mxn ?? 0) + " MXN");
  say("codi-total", peso(totals?.confirmed_topups_mxn ?? 0) + " MXN");
}

const fundBadgeAlt = "Fund my tokens en RefillMX";
const fundBadgeUrl = (handle: string) => endpoint("/badge/" + encodeURIComponent(handle) + ".svg");

function updateFundBadge(handle?: string) {
  badgePreviewRequest?.abort();
  badgePreviewRequest = undefined;
  const preview = el<HTMLImageElement>("fund-badge-preview");
  preview.hidden = true;
  preview.removeAttribute("src");
  const field = el<HTMLInputElement>("fund-badge-markdown");
  field.hidden = true;
  say("fund-badge-status", "");
  field.value = handle
    ? `[![${fundBadgeAlt}](${fundBadgeUrl(handle)})](${el<HTMLAnchorElement>("fund-link").href})`
    : "";
  if (native) {
    el("fund-badge-preview-error").hidden = true;
    if (!handle) el<HTMLDialogElement>("fund-badge-dialog").close();
  } else if (handle) {
    preview.src = fundBadgeUrl(handle);
    preview.hidden = false;
  }
}

async function loadNativeFundBadge(handle: string) {
  const preview = el<HTMLImageElement>("fund-badge-preview");
  if (preview.hasAttribute("src") || badgePreviewRequest) return;
  const request = new AbortController();
  badgePreviewRequest = request;
  const error = el("fund-badge-preview-error");
  error.hidden = true;
  try {
    const response = await fetch(fundBadgeUrl(handle), { signal: request.signal, credentials: "omit" });
    if (!response.ok || !/^image\/svg\+xml(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
      throw new Error("Vista previa no disponible.");
    }
    const svg = await response.text();
    if (request.signal.aborted) return;
    preview.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    preview.hidden = false;
  } catch {
    if (!request.signal.aborted) error.hidden = false;
  } finally {
    if (badgePreviewRequest === request) badgePreviewRequest = undefined;
  }
}

function applyAccount(result: Account) {
  account = result;
  applyLiveAccount(result);
  setBalance(result.balance_mxn);
  showSavings(result.codi);
  showRouting();
  say("session-label", "@" + result.handle);
  const fundLink = el<HTMLAnchorElement>("fund-link");
  fundLink.href = endpoint("/fund/@" + encodeURIComponent(result.handle));
  const fundShareUrl = el<HTMLInputElement>("fund-share-url");
  fundShareUrl.value = fundLink.href;
  fundShareUrl.hidden = true;
  say("fund-share-status", "");
  updateFundBadge(result.handle);
  el("fund-share").hidden = false;
  el("gift-note").hidden = true;
  const banner = maybeEl("gift-banner");
  if (banner) banner.hidden = true;
  delete el("companion-card").dataset.celebration;
  el("start-session").hidden = true;
  el("integration").hidden = false;
  const activityList = maybeEl("activity");
  if (activityList && result.recent.length) {
    activityList.replaceChildren();
    for (const entry of [...result.recent.slice(0, 4)].reverse()) {
      const topup = entry.type === "TOPUP_CODI";
      const label = topup ? "Recarga CoDi confirmada" : entry.type === "USAGE_LLM" ? "Solicitud completada" : "Ajuste";
      addActivity(label, (topup ? "+" : "") + usagePrice.format(Number(entry.amount_mxn)));
    }
  }
  void showCharge(result.pending_charge);
  if (Number(result.balance_mxn) < Number(result.low_balance_threshold_mxn) && status === "IDLE") setStatus("LOW_BALANCE");
  setHeroError("");
  syncPrimaryAction();
}

function triggerWarmup() {
  if (!base || warmedUpBase === base) return;
  warmedUpBase = base;
  void fetch(endpoint("/v1/warmup"), { method: "POST" }).catch(() => undefined);
}

/** Show the $0.01 test top-up when the gateway has ALLOW_TEST_CENT on. */
async function loadTestCent() {
  const config = publicConfigSchema.safeParse(await fetch(endpoint("/v1/public/config")).then((r) => r.json()).catch(() => null));
  const row = maybeEl("self-amounts");
  if (!row || !config.success || !config.data.allow_test_cent || row.querySelector('[data-amount="0.01"]')) return;
  testCent = true;
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.amount = "0.01";
  button.textContent = "$0.01";
  button.addEventListener("click", () => { amount = 0.01; renderCheckout(); });
  row.prepend(button);
  row.classList.add("amounts-four");
  amount = 0.01;
  renderCheckout();
}

async function loadModels() {
  void loadTestCent();
  const list = maybeEl<HTMLSelectElement>("models");
  if (!list) return;
  const response = await fetch(endpoint("/v1/models"));
  const { data } = modelListSchema.parse(await reply(response));
  const prior = list.value;
  list.replaceChildren(...data.map((model) => {
    const entry = new Option(model.label, model.id);
    entry.dataset.input = model.pricing_mxn_per_million.input;
    entry.dataset.output = model.pricing_mxn_per_million.output;
    return entry;
  }));
  if ([...list.options].some((entry) => entry.value === prior)) list.value = prior;
  modelPricing();
}

function showRouting() {
  const routing = maybeEl<HTMLSelectElement>("routing");
  const models = maybeEl<HTMLSelectElement>("models");
  if (!routing || !models) return;
  const mode = account?.routing_mode ?? "manual";
  routing.value = mode;
  models.disabled = mode === "auto_saver";
  modelPricing();
}

function modelPricing() {
  if (account?.routing_mode === "auto_saver") {
    say("pricing", "El gateway elige el modelo según cada solicitud.");
    return;
  }
  const selected = maybeEl<HTMLSelectElement>("models")?.selectedOptions[0];
  if (!selected?.dataset.input || !selected.dataset.output) return;
  say("pricing", peso(selected.dataset.input) + " entrada · " + peso(selected.dataset.output) + " salida por millón de tokens");
}

async function connectAccount() {
  const result = await fetch(endpoint("/v1/account/balance"), { headers: headers() });
  if (result.status === 401) {
    key = "";
    localStorage.removeItem(keyName);
    throw new Error("La clave de acceso es inválida.");
  }
  applyAccount(accountSchema.parse(await reply(result)));
  if (!account) return;
  viewer?.abort();
  viewer = new AbortController();
  void watchEvents(account.event_cursor, viewer.signal);
}

async function ensureSession() {
  if (!base) {
    openDialog("settings-dialog", "server-url");
    throw new Error("Configura la dirección HTTPS de tu servidor.");
  }
  if (account) return;
  if (starting) return starting;
  starting = (async () => {
    if (!key) {
      const result = await fetch(endpoint("/v1/demo/session"), { method: "POST" });
      key = sessionSchema.parse(await reply(result)).api_key;
      localStorage.setItem(keyName, key);
    }
    await connectAccount();
  })().finally(() => { starting = undefined; });
  return starting;
}

function handlePaymentRequired402(incomingCharge: Charge | null) {
  // Only jump on the transition into 402 so repeated 402s don't keep pulling the user away from Companion.
  const entering = status !== "PAYMENT_PENDING_402";
  setStatus("PAYMENT_PENDING_402");
  if (native && entering) {
    setCheckoutMode("self");
    setPanelView("recharge");
  }
  const validIncoming = incomingCharge && (incomingCharge.status === "PENDING" || incomingCharge.status === "CREATING");
  if (validIncoming) {
    const sameCharge = charge?.id === incomingCharge.id;
    const shouldReplace = !charge
      || sameCharge
      || charge.status !== "PENDING"
      || (native && !charge.qr_payload && Boolean(incomingCharge.qr_payload));
    // Leave the user's amount/method selection alone unless the incoming charge is the one we show.
    if (!shouldReplace) return;
    const incomingAmount = Number(incomingCharge.amount_mxn);
    if (incomingAmount === 0.01 || incomingAmount === 10 || incomingAmount === 20 || incomingAmount === 50) {
      amount = incomingAmount;
    }
    method = incomingCharge.method;
    renderCheckout();
    void showCharge(incomingCharge, entering || !sameCharge);
    return;
  }
  if (!native || charging) return;
  const hasPendingQr = charge?.status === "PENDING" && charge.method === "qr" && Boolean(charge.qr_payload);
  if (hasPendingQr) return;
  amount = 20;
  method = "qr";
  renderCheckout();
  void createCharge("qr", 20, true);
}

function receive(event: DomainEvent) {
  if ("balance_mxn" in event) setBalance(event.balance_mxn);
  switch (event.type) {
    case "WORKING":
      liveRequests.add(event.request_id);
      liveWorking(event);
      if (status !== "PAYMENT_PENDING_402") setStatus("WORKING");
      break;
    case "PAYMENT_REQUIRED_402":
      handlePaymentRequired402(event.charge);
      break;
    case "BALANCE_LOW":
      if (!liveRequests.size && !paused && status !== "PAYMENT_PENDING_402") {
        if (status !== "LOW_BALANCE") {
          const left = autonomyText();
          void notification("RefillMX · Saldo bajo", left ? "Te alcanza para " + left + ". Recarga con CoDi." : "Recarga con CoDi.")
            .catch(() => undefined);
        }
        setStatus("LOW_BALANCE");
        if (!charge || charge.status !== "PENDING" || (charge.expires_at && Date.parse(charge.expires_at) <= Date.now())) {
          void createCharge("qr", 20);
        }
      }
      break;
    case "THREAD_DONE":
      playTone("chime");
      if (event.request_id) liveRequests.delete(event.request_id);
      liveDone(event);
      if (!liveRequests.size && !paused && status !== "PAYMENT_PENDING_402") setStatus("THREAD_DONE");
      addActivity(event.title ?? "Solicitud completada", event.cost_mxn ? "-" + usagePrice.format(Number(event.cost_mxn)) : "Terminada");
      {
        const label = event.title ?? "Kubo terminó de procesar tu solicitud.";
        const cost = event.cost_mxn ? usagePrice.format(Number(event.cost_mxn)) + " MXN" : undefined;
        const left = autonomyText();
        if (cost && status === "THREAD_DONE") {
          say("status-detail", native
            ? "Costó " + cost + (left ? ". Te alcanza para " + left + "." : ".")
            : label + " · Costo " + cost);
        }
        void notification("RefillMX · Solicitud terminada", cost ? label + " · Costo " + cost : label).catch(() => undefined);
      }
      break;
    case "THREAD_FAILED":
      liveRequests.delete(event.request_id);
      liveFailed(event.request_id);
      if (status === "WORKING" && !liveRequests.size) setStatus("IDLE");
      break;
    case "GIFT_RECEIVED":
    case "CHARGE_PAID": {
      setStatus("RECHARGED");
      playTone("ping");
      pulseBalance();
      if (event.codi) showSavings(event.codi);
      if (event.type === "GIFT_RECEIVED") {
        const from = event.supporter_name || "Una persona";
        const summary = from + " compró " + peso(event.amount_mxn) + " MXN en créditos de API.";
        el("companion-card").dataset.celebration = "gift";
        const banner = maybeEl("gift-banner");
        if (banner) {
          banner.hidden = false;
          say("gift-banner-text", "Regalo +" + peso(event.amount_mxn));
        }
        say("status-text", "¡Créditos de API recibidos!");
        say("status-detail", summary);
        el("gift-note").hidden = !event.supporter_note;
        say("gift-note", event.supporter_note ?? "");
        addActivity(event.supporter_note ? summary + " «" + event.supporter_note + "»" : summary, "+" + peso(event.amount_mxn));
        void notification("RefillMX · Créditos recibidos", event.supporter_note ? summary + " " + event.supporter_note : summary)
          .catch(() => undefined);
        giftCheckout?.onGiftReceived(event.charge_id);
      } else {
        delete el("companion-card").dataset.celebration;
        const banner = maybeEl("gift-banner");
        if (banner) banner.hidden = true;
        el("gift-note").hidden = true;
        addActivity("Recarga CoDi confirmada", "+" + peso(event.amount_mxn));
        void notification("RefillMX · Recarga confirmada", peso(event.amount_mxn) + " MXN acreditados").catch(() => undefined);
      }
      if (charge?.id === event.charge_id) void showCharge({ ...charge, status: "PAID" });
      if (native) {
        setPanelView("companion");
        if (event.type === "GIFT_RECEIVED") hopKubo();
      }
      if (paused) {
        const retry = paused;
        paused = null;
        void runPrompt(retry.prompt, retry.model);
      }
      break;
    }
  }
  giftCheckout?.refreshBalance();
}

async function watchEvents(cursor: string, signal: AbortSignal) {
  let backoff = 300;
  while (!signal.aborted) {
    try {
      const response = await fetch(endpoint("/v1/events"), {
        headers: { ...headers(), "Last-Event-ID": cursor }, signal,
      });
      if (response.status === 401) {
        setLiveStatus("Sesión vencida", false);
        return;
      }
      if (!response.ok || !response.body) throw new Error("Conexión interrumpida");
      setLiveStatus("En vivo", true);
      backoff = 300;
      for await (const frame of readSse(response.body)) {
        if (signal.aborted) return;
        const event = eventSchema.safeParse(JSON.parse(frame.data));
        if (event.success) receive(event.data);
        cursor = frame.id ?? cursor;
      }
    } catch {
      if (signal.aborted) return;
    }
    if (signal.aborted) return;
    setLiveStatus("Reconectando", false);
    await new Promise<void>((resolve) => setTimeout(resolve, backoff));
    backoff = Math.min(backoff * 2, 5000);
  }
}

async function createCharge(target = method, total = amount, reveal = true) {
  if (charging) return;
  charging = true;
  const button = el<HTMLButtonElement>("create-charge");
  button.disabled = true;
  syncPrimaryAction();
  say("checkout-error", "");
  setHeroError("");
  try {
    const phone = el<HTMLInputElement>("phone").value.replaceAll(/\s/g, "");
    if (target === "push" && !/^\d{10}$/.test(phone)) throw new Error("Escribe un celular de 10 dígitos.");
    await ensureSession();
    const response = await fetch(endpoint("/v1/charges/codi"), {
      method: "POST", headers: headers(true),
      body: JSON.stringify({ method: target, amount_mxn: total, ...(target === "push" ? { phone_mx: phone } : {}) }),
    });
    const result = chargeSchema.parse(await reply(response));
    await showCharge(result, reveal);
    if (result.status === "CREATING") {
      say("checkout-error", "El cobro se está generando. Vuelve a consultar en unos segundos.");
    }
  } catch (error) {
    const message = humanError(error);
    say("checkout-error", message);
    setHeroError(message);
  } finally {
    charging = false;
    button.disabled = false;
    syncPrimaryAction();
  }
}

async function runPrompt(prompt: string, model: string) {
  const button = el<HTMLButtonElement>("run-prompt");
  if (button.disabled) return;
  button.disabled = true;
  say("prompt-error", "");
  const output = el("output");
  output.hidden = false;
  output.textContent = "Conectando…";
  try {
    await ensureSession();
    const response = await fetch(endpoint("/v1/chat/completions"), {
      method: "POST", headers: headers(true),
      body: JSON.stringify({
        model, messages: [{ role: "user", content: prompt }], max_tokens: 256, stream: true,
      }),
    });
    if (response.status === 402) {
      const data = await response.json();
      paused = { prompt, model };
      setBalance(data.error.balance_mxn);
      const parsed = chargeSchema.safeParse(data.error.charge);
      if (native) {
        handlePaymentRequired402(parsed.success ? parsed.data : null);
      } else {
        setStatus("PAYMENT_PENDING_402");
        if (parsed.success && (!charge || charge.status !== "PAID")) void showCharge(parsed.data, true);
      }
      addActivity("Solicitud pausada", "HTTP 402");
      output.textContent = "Saldo insuficiente. RefillMX volverá a enviar esta solicitud al confirmar tu recarga.";
      return;
    }
    if (response.status === 503) {
      const data = await response.json().catch(() => null);
      if (data?.error?.code === "gpu_warming_up") {
        const notice = "Encendiendo GPU dedicada... reintenta en unos segundos";
        say("status-text", "Encendiendo GPU dedicada");
        say("status-detail", notice);
        addActivity("Encendiendo GPU dedicada", "Cold start");
        output.textContent = notice;
        return;
      }
      throw new Error(data?.error?.message ?? "El servicio no pudo responder.");
    }
    if (!response.ok || !response.body) { await reply(response); throw new Error("Respuesta vacía."); }
    paused = null;
    setStatus("WORKING");
    output.textContent = "";
    for await (const frame of readSse(response.body)) {
      if (frame.data === "[DONE]") break;
      const chunk = JSON.parse(frame.data);
      if (chunk.error) throw new Error(chunk.error.message);
      const content = chunk.choices?.[0]?.delta?.content;
      if (typeof content === "string") output.append(content);
    }
    if (!output.textContent) output.textContent = "El modelo terminó sin devolver texto.";
  } catch (error) {
    say("prompt-error", humanError(error));
    if (status === "WORKING") setStatus("IDLE");
    if (output.textContent === "Conectando…") output.hidden = true;
  } finally {
    button.disabled = false;
  }
}

function renderCheckout() {
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-amount]")) {
    button.setAttribute("aria-pressed", String(Number(button.dataset.amount) === amount));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-method]")) {
    button.setAttribute("aria-pressed", String(button.dataset.method === method));
  }
  el("phone-row").hidden = method !== "push";
  say("charge-action", method === "push" ? "Enviar notificación" : method === "link" ? "Crear enlace CoDi" : "Generar QR CoDi");
  say("checkout-error", "");
  syncPrimaryAction();
}

async function shareCheckout(id: string) {
  app.innerHTML = `<main class="public-payment"><img src="${root}" width="104" height="96" alt="">
    <h1>Recarga RefillMX</h1><p id="public-status" role="status">Consultando el cobro…</p>
    <strong id="public-amount"></strong><img id="public-qr" hidden alt="Código QR CoDi"></main>`;
  try {
    const result = chargeSchema.parse(await reply(await fetch(endpoint("/v1/public/charges/" + encodeURIComponent(id)))));
    say("public-amount", peso(result.amount_mxn) + " MXN");
    if (result.status === "PAID") { say("public-status", "Pago confirmado."); return; }
    if (result.status !== "PENDING" || !result.qr_payload) { say("public-status", "Este cobro ya no está disponible."); return; }
    say("public-status", "Escanea desde CoDi en tu app bancaria y autoriza el pago.");
    const qr = el<HTMLImageElement>("public-qr");
    qr.src = await QRCode.toDataURL(result.qr_payload, { width: 256, margin: 3, errorCorrectionLevel: "M" });
    qr.hidden = false;
    const timer = setInterval(async () => {
      try {
        const current = chargeSchema.parse(await reply(await fetch(endpoint("/v1/public/charges/" + encodeURIComponent(id)))));
        if (current.status === "PENDING") return;
        clearInterval(timer);
        qr.hidden = true;
        say("public-status", current.status === "PAID" ? "Pago confirmado." : "Este cobro ya expiró.");
      } catch { /* Retry while the page is open. */ }
    }, 2500);
  } catch (error) { say("public-status", humanError(error)); }
}

const chargePanel = `<div id="charge" class="charge" hidden>
            <strong id="charge-amount"></strong><p id="charge-caption"></p>
            <img id="charge-qr" width="196" height="196" alt="Código QR CoDi para escanear" hidden>
            <a id="share-link" target="_blank" rel="noopener noreferrer" hidden>Abrir enlace de pago</a>
          </div>`;

async function fundCheckout(pathHandle: string) {
  app.innerHTML = `<main class="public-payment fund-payment">
    <img src="${root}" width="104" height="96" alt="">
    <h1 id="fund-title">Compra créditos de API</h1>
    <p>Créditos de cómputo prepagados para RefillMX, no retirables en efectivo.</p>
    <form id="fund-form" hidden>
      <label>Monto en MXN <select name="amount"><option value="10">$10</option>
        <option value="20" selected>$20</option><option value="50">$50</option></select></label>
      <label>Método CoDi <select name="method" id="fund-method"><option value="qr">QR</option>
        <option value="push">Push</option><option value="link">Enlace</option></select></label>
      <label id="fund-phone-row" hidden>Tu celular mexicano
        <input name="phone" id="fund-phone" type="tel" inputmode="numeric" autocomplete="tel-national">
      </label>
      <label>Tu nombre (opcional) <input name="supporter" maxlength="140" autocomplete="name"></label>
      <label>Nota (opcional) <textarea name="note" maxlength="140" rows="2"></textarea></label>
      <button class="primary" id="fund-buy" type="submit">Comprar créditos con CoDi</button>
    </form>
    <p id="fund-status" role="status"></p>
    ${chargePanel}
  </main>`;
  const form = el<HTMLFormElement>("fund-form");
  const selector = el<HTMLSelectElement>("fund-method");
  const phone = el<HTMLInputElement>("fund-phone");
  const submit = el<HTMLButtonElement>("fund-buy");
  let handle: string;
  try {
    handle = fundHandle.parse(decodeURIComponent(pathHandle));
    await reply(await fetch(endpoint("/v1/public/fund/" + encodeURIComponent(handle))));
    say("fund-title", "Fondea créditos de API para @" + handle);
    form.hidden = false;
  } catch {
    say("fund-status", "No se pudo encontrar este usuario.");
    return;
  }

  selector.addEventListener("change", () => {
    phone.required = selector.value === "push";
    el("fund-phone-row").hidden = !phone.required;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    say("fund-status", "");
    try {
      const fields = new FormData(form);
      const payload = fundInput.safeParse({
        handle, method: selector.value, amount_mxn: Number(fields.get("amount")),
        supporter_name: fields.get("supporter"), supporter_note: fields.get("note"),
        ...(phone.required ? { phone_mx: phone.value.replaceAll(/\s/g, "") } : {}),
      });
      if (!payload.success) {
        const invalidPhone = payload.error.issues.some((issue) => issue.path[0] === "phone_mx");
        throw new Error(invalidPhone ? "Ingresa los 10 dígitos de tu celular mexicano." : "Revisa los datos de la compra.");
      }
      const result = chargeSchema.parse(await reply(await fetch(endpoint("/v1/charges/codi/fund"), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload.data),
      })));
      await showCharge(result);
      let current = result;
      let lastStatus = result.status;
      while ((current.status === "PENDING" || current.status === "CREATING") &&
        current.expires_at && Date.parse(current.expires_at) > Date.now()) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        try {
          current = chargeSchema.parse(await reply(await fetch(endpoint("/v1/public/charges/" + result.id))));
          if (current.status !== lastStatus) {
            await showCharge(current);
            lastStatus = current.status;
          }
        } catch { /* Retry until expiration. */ }
      }
      if (current.status === "PAID") say("fund-status", "Pago confirmado. Créditos acreditados a @" + handle + ".");
      if (current.status === "PENDING" || current.status === "CREATING") {
        await showCharge({ ...current, status: "EXPIRED" });
      }
    } catch (error) {
      say("fund-status", error instanceof Error && error.name === "ZodError"
        ? "El servicio devolvió datos de cobro inválidos." : humanError(error));
    } finally {
      submit.disabled = false;
    }
  });
}

function launch() {
  document.documentElement.classList.toggle("native", native);
  document.body.classList.toggle("native", native);

  const savingsBlock = `<p class="subtle codi-savings">Comisión pagada con CoDi: $0.00 MXN<br>
    Recargas confirmadas: <strong id="codi-total">$0.00 MXN</strong><br>
    Ahorrado vs. tarjeta/agregador (~5.5% + fijo): <strong id="codi-savings">$0.00 MXN</strong> estimado al 5.5%.</p>`;
  const fundBadgeContent = `<div class="fund-badge-content">
    <img id="fund-badge-preview" alt="${fundBadgeAlt}" hidden>
    <button id="copy-fund-badge" class="secondary" type="button">Copiar Markdown</button>
    <input id="fund-badge-markdown" aria-label="Markdown para el README de GitHub" readonly hidden>
    <p id="fund-badge-status" class="subtle" role="status"></p>
  </div>`;

  const companionCard = `<section id="companion-card" class="card companion" aria-labelledby="companion-title">
    <div class="hero-top">
      <div class="card-heading"><span class="section-icon">${icon.panel}</span><h2 id="companion-title">Tu companion</h2></div>
      ${native ? `<span id="session-label" class="session-label">Demo pública</span>` : ""}
    </div>
    <div class="kubo-row">
      <div class="kubo-stage"><span class="orbit orbit-one"></span><span class="orbit orbit-two"></span>
        <span class="spark spark-one">+</span><span class="spark spark-two">+</span><span class="spark spark-three">+</span>
        <img src="${root}" width="166" height="154" alt="Kubo, un robot amarillo"></div>
      <div class="companion-status" role="status">
        <span id="gift-banner" class="gift-banner" hidden>${icon.gift}<span id="gift-banner-text"></span></span>
        <strong id="status-text">Listo para trabajar</strong><p id="status-detail"></p>
        ${native ? `<button id="bubble-recharge" class="bubble-action" type="button" hidden>Recargar ${icon.arrowRight}</button>` : ""}</div>
    </div>
    <p id="gift-note" class="gift-note" role="status" hidden></p>
    ${renderLiveAccount()}
    ${native ? "" : `<div class="balance-box"><div><span>${icon.wallet} Saldo disponible</span><strong id="balance">$0.00</strong> <small>MXN</small></div>
      <span id="balance-indicator" class="balance-indicator empty" aria-hidden="true">${icon.zap}</span></div>`}
    ${native ? `<p class="codi-savings-line" title="Estimado: 5.5% de tus recargas CoDi confirmadas. No incluye el cargo fijo de tarjeta.">
      ${icon.wallet}<span>Comisión CoDi $0 · Ahorro vs. tarjeta <strong id="codi-savings">$0.00 MXN</strong></span></p>` : ""}
    ${native ? `<div class="hero-actions">
      <button id="primary-action" class="primary" type="button" hidden>${icon.zap}<span id="primary-action-label">Recargar $20 MXN</span></button>
      <p id="hero-error" class="error" role="status"></p>
    </div>` : savingsBlock}
    <div id="fund-share" class="fund-share" hidden>
      <div class="fund-share-actions">
        <button id="copy-fund-link" class="secondary" type="button">Copiar enlace de créditos</button>
        <a id="fund-link" target="_blank" rel="noopener noreferrer">Ver página de créditos</a>
        ${native ? `<button id="open-fund-badge" class="secondary" type="button" aria-haspopup="dialog">Badge README</button>` : ""}
      </div>
      <input id="fund-share-url" type="url" aria-label="Enlace público para recibir créditos de API" readonly hidden>
      <p id="fund-share-status" class="subtle" role="status"></p>
      ${native ? "" : `<section class="fund-badge-card" aria-labelledby="fund-badge-title">
        <h3 id="fund-badge-title">Badge para tu README de GitHub</h3>
        ${fundBadgeContent}
      </section>`}
    </div>
  </section>`;

  const checkoutCard = `<section id="checkout-card" class="card checkout" data-mode="self" aria-labelledby="checkout-title">
    <div class="checkout-top">
      <div class="card-heading"><span id="checkout-icon" class="section-icon">${icon.qr}</span><h2 id="checkout-title">Recargar créditos</h2></div>
      ${renderCheckoutModeSwitch("self")}
    </div>
    <p id="checkout-description" class="section-description">Recarga con CoDi desde tu app bancaria.</p>
    <div id="self-checkout" class="self-checkout">
      <div class="field-label">Monto en MXN</div>
      <div id="self-amounts" class="amounts" aria-label="Monto en MXN">
        <button type="button" data-amount="10" aria-pressed="false">$10</button>
        <button type="button" data-amount="20" aria-pressed="true">$20</button>
        <button type="button" data-amount="50" aria-pressed="false">$50</button>
      </div>
      <div class="field-label">Método de pago</div>
      <div class="methods" aria-label="Método de pago">
        <button type="button" data-method="qr" aria-pressed="true">${icon.qr} QR</button>
        <button type="button" data-method="push" aria-pressed="false">${icon.phone} Push</button>
        <button type="button" data-method="link" aria-pressed="false">${icon.link} Enlace</button>
      </div>
      <label id="phone-row" class="phone-field" hidden>Celular mexicano
        <input id="phone" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="10 dígitos" maxlength="13">
        <span class="subtle">Envía el cobro a quien lo solicitó.</span>
      </label>
      <button id="create-charge" class="primary" type="button">${icon.zap} <span id="charge-action">Generar QR CoDi</span></button>
      <p class="subtle payment-note">${icon.lock} El pago se autoriza en tu banco.</p>
      <p id="checkout-error" class="error" role="status"></p>
      ${chargePanel}
    </div>
    ${renderGiftCheckout(native)}
  </section>`;

  const consoleCard = `<section id="console-card" class="card console" aria-labelledby="console-title">
    <div class="card-heading"><span class="section-icon">${icon.code}</span><h2 id="console-title">Prueba el gateway</h2></div>
    <p class="section-description">Envía una solicitud a nuestra inferencia abierta (Apache 2.0) y sigue el consumo en vivo.</p>
    <form id="playground">
      <label>Selección de modelo <select id="routing"><option value="manual">Manual</option>
        <option value="auto_saver">Ahorro automático</option></select></label>
      <label>Modelo <select id="models"><option value="qwen3.6-35b-a3b">Qwen 3.6 35B A3B (Apache 2.0)</option></select></label>
      <p id="pricing" class="subtle pricing"></p>
      <label for="prompt">Mensaje</label>
      <textarea id="prompt" rows="3" maxlength="6000" required>Escribe una función TypeScript que convierta centavos a pesos mexicanos.</textarea>
      <button id="run-prompt" class="secondary" type="submit">${icon.play} Ejecutar solicitud</button>
    </form>
    <p id="prompt-error" class="error" role="status"></p>
    <pre id="output" aria-live="polite" hidden></pre>
  </section>`;

  const historyCard = `<section id="history-card" class="card history" aria-labelledby="history-title">
    <div class="card-heading"><span class="section-icon">${icon.radio}</span><h2 id="history-title">Actividad en vivo</h2></div>
    <p id="activity-status" class="section-description">Listo para trabajar</p>
    <ul id="activity"><li><span>Companion listo</span><span>Inicio</span></li></ul>
  </section>`;

  const dialogs = `
    ${native ? `<dialog id="fund-badge-dialog" aria-labelledby="fund-badge-title">
      <form method="dialog" class="dialog-close"><button class="icon-button" aria-label="Cerrar">${icon.x}</button></form>
      <h2 id="fund-badge-title">Badge para tu README de GitHub</h2>
      <p id="fund-badge-preview-error" class="subtle" role="status" hidden>Vista previa no disponible.</p>
      ${fundBadgeContent}
    </dialog>` : ""}
    <dialog id="editor-dialog"><form method="dialog" class="dialog-close"><button class="icon-button" aria-label="Cerrar">${icon.x}</button></form>
      <h2>Conecta tu editor</h2><p>Agrega esta URL y tu clave al configurar un proveedor compatible con OpenAI.</p>
      <label>URL base<input id="editor-url" readonly></label>
      <label>Clave de acceso<input id="editor-key" type="password" readonly></label>
      <button class="secondary" id="copy-config" type="button">${icon.copy} Copiar configuración</button>
      <p id="copy-status" role="status"></p>
    </dialog>
    <dialog id="settings-dialog"><form method="dialog" class="dialog-close"><button class="icon-button" aria-label="Cerrar">${icon.x}</button></form>
      <h2>Conectar RefillMX</h2><p>Conecta el companion con la misma sesión que usas en el navegador o en tu editor.</p>
      <form id="connect-form">
        <label>URL HTTPS del servidor<input id="server-url" type="url" placeholder="https://refill.example" required></label>
        <label>Clave de acceso<input id="server-key" type="password" autocomplete="off"></label>
        <button class="primary" type="submit">Conectar</button><p id="settings-error" class="error" role="status"></p>
      </form>
    </dialog>`;

  const nativeViews: readonly PanelViewDefinition[] = [
    { id: "companion", label: "Companion", icon: icon.panel, render: () => companionCard },
    { id: "recharge", label: "Recargar", icon: icon.qr, render: () => checkoutCard },
  ];

  if (native) {
    app.innerHTML = `
      <div id="popover-shell" class="popover-shell">
        <svg id="popover-caret-bar" class="popover-caret-bar" width="396" height="12" viewBox="0 0 396 12" aria-hidden="true">
          <g id="popover-caret-group" transform="translate(187, 0)">
            <path d="M0.5 12 L11 1.5 L21.5 12 Z" fill="#191c1c" />
            <path d="M0.5 11.2 L11 1.5 L21.5 11.2" fill="none" stroke="#343838" stroke-width="1" stroke-linejoin="round" />
          </g>
        </svg>
        <div id="popover-panel" class="popover-panel" data-anchored="true">
          <header class="site-header">
            <div class="brand">
              <span class="brand-mark">${icon.zap}</span>
              <span>Refill<span>MX</span></span>
              <span id="live" class="live" title="Sin conexión" aria-label="Sin conexión"><i aria-hidden="true"></i><span id="live-text">Sin conexión</span></span>
            </div>
            <nav class="header-controls" aria-label="Sesión">
              <button id="integration" class="secondary header-chip" type="button" aria-label="Conectar editor" title="Conectar editor" hidden>${icon.code}<span>Editor</span></button>
              <button id="start-session" class="icon-button" type="button" aria-label="Iniciar demo" title="Iniciar demo">${icon.play}</button>
              <button id="audio-toggle" class="icon-button" type="button" data-icon-only="true" aria-pressed="false" aria-label="Silenciar" title="Silenciar">
                <span class="audio-on">${icon.volumeOn}</span>
                <span class="audio-off" hidden>${icon.volumeOff}</span>
              </button>
              <button id="native-settings" class="icon-button" type="button" aria-label="Configuración" title="Configuración">${icon.settings}</button>
              <button id="hide-window" class="icon-button" type="button" aria-label="Ocultar panel" title="Ocultar panel">${icon.x}</button>
            </nav>
          </header>
          <div class="balance-strip" aria-label="Saldo disponible">
            <span class="balance-strip-label">${icon.wallet}<span>Saldo disponible</span></span>
            <div class="balance-strip-value">
              <span id="balance-hold" class="balance-hold" title="Reservado para la petición en curso; se ajusta al costo real al terminar." hidden></span>
              <strong id="balance">$0.00</strong>
              <small>MXN</small>
              <span id="balance-indicator" class="balance-indicator empty" aria-hidden="true">${icon.zap}</span>
            </div>
          </div>
          ${renderPanelTabs(nativeViews, "companion")}
          ${renderPanelStage(nativeViews, "companion")}
        </div>
      </div>
      ${dialogs}`;
    panelViews = createPanelViewController(nativeViews, "companion", prefersReducedMotion);
  } else {
    app.innerHTML = `
      <header class="site-header" data-tauri-drag-region>
        <div class="brand"><span class="brand-mark">${icon.zap}</span><span>Refill<span>MX</span></span></div>
        <nav class="header-controls" aria-label="Sesión">
          <button id="audio-toggle" class="secondary" type="button" aria-pressed="false">Silenciar</button>
          <span id="live" class="live"><i></i><span id="live-text">Sin conexión</span></span>
          <button id="integration" class="secondary" type="button" hidden>${icon.code} Conectar editor</button>
          <button id="start-session" class="secondary" type="button">Iniciar demo</button>
          <button id="native-settings" class="icon-button" type="button" aria-label="Configuración" hidden>${icon.settings}</button>
          <button id="hide-window" class="icon-button" type="button" aria-label="Ocultar ventana" hidden>${icon.x}</button>
        </nav>
      </header>
      <main class="shell">
        <section class="intro">
          <div><h1>Que no se corte el hilo<span>.</span></h1>
          <p>Créditos de cómputo en pesos mexicanos sobre inferencia propia de modelos abiertos (Apache 2.0). Recarga con CoDi y sigue donde te quedaste.</p></div>
          <span id="session-label" class="session-label">Demo pública</span>
        </section>
        <div class="dashboard">
          ${companionCard}
          ${checkoutCard}
          ${consoleCard}
          ${historyCard}
        </div>
        <footer><span>RefillMX</span> · Integrado con CoDi a través del API de pey</footer>
      </main>
      ${dialogs}`;
  }

  initAudio(el<HTMLButtonElement>("audio-toggle"));
  giftCheckout = createGiftCheckout({
    native,
    endpoint,
    reply,
    hasBase: () => Boolean(base),
    requireBase: () => openDialog("settings-dialog", "server-url"),
    senderHandle: () => account?.handle,
    availableBalance: () => Number(account?.balance_mxn ?? 0) - reservedBalance(),
    authenticatedHeaders: () => headers(true),
    onBalanceChange: setBalance,
    peso,
    humanError,
    addActivity,
    notify: notification,
    onPendingChange: syncRechargeBadge,
    onGoCompanion: () => setPanelView("companion"),
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-checkout-mode]")) {
    button.addEventListener("click", () => {
      const next = button.dataset.checkoutMode as CheckoutMode;
      if (next === "self" || next === "gift") setCheckoutMode(next, { focusRecipient: next === "gift" });
    });
  }
  setStatus("IDLE");
  setCheckoutMode("self");
  renderCheckout();
  el("copy-fund-link").addEventListener("click", async () => {
    const field = el<HTMLInputElement>("fund-share-url");
    try {
      await navigator.clipboard.writeText(field.value);
      field.hidden = true;
      say("fund-share-status", "Enlace de créditos copiado.");
    } catch {
      field.hidden = false;
      field.focus();
      field.select();
      say("fund-share-status", "Copia el enlace seleccionado.");
    }
  });
  maybeEl("open-fund-badge")?.addEventListener("click", () => {
    if (!account) return;
    openDialog("fund-badge-dialog", "copy-fund-badge");
    void loadNativeFundBadge(account.handle);
  });
  el("copy-fund-badge").addEventListener("click", async () => {
    const field = el<HTMLInputElement>("fund-badge-markdown");
    const markdown = field.value;
    if (!markdown) return;
    const canShowResult = () =>
      field.value === markdown && (!native || el<HTMLDialogElement>("fund-badge-dialog").open);
    try {
      await navigator.clipboard.writeText(markdown);
      if (!canShowResult()) return;
      field.hidden = true;
      say("fund-badge-status", "Markdown copiado.");
    } catch {
      if (!canShowResult()) return;
      field.hidden = false;
      field.focus();
      field.select();
      say("fund-badge-status", "Copia el Markdown seleccionado.");
    }
  });
  el("start-session").addEventListener("click", async () => {
    if (connecting) return;
    connecting = true;
    setHeroError("");
    try { await ensureSession(); } catch (error) {
      const message = humanError(error);
      say("prompt-error", message);
      setHeroError(message);
    } finally { connecting = false; }
  });
  document.getElementById("primary-action")?.addEventListener("click", () => {
    const intent = document.getElementById("primary-action")?.dataset.intent;
    if (intent === "view-charge") {
      setCheckoutMode("self");
      setPanelView("recharge");
      const link = el<HTMLAnchorElement>("share-link");
      if (!link.hidden) link.focus();
      return;
    }
    if (intent === "recharge-now") {
      setCheckoutMode("self");
      setPanelView("recharge");
      const phoneInput = el<HTMLInputElement>("phone");
      if (method === "push" && !/^\d{10}$/.test(phoneInput.value.replaceAll(/\s/g, ""))) {
        phoneInput.focus();
        say("checkout-error", "Escribe un celular de 10 dígitos.");
        return;
      }
      void createCharge(method, amount, true);
      return;
    }
    if (intent === "connect-editor") {
      el<HTMLInputElement>("editor-url").value = endpoint("/v1");
      el<HTMLInputElement>("editor-key").value = key;
      say("copy-status", "");
      openDialog("editor-dialog", "copy-config");
      return;
    }
    setCheckoutMode("self");
    setPanelView("recharge");
    document.querySelector<HTMLButtonElement>('[data-amount][aria-pressed="true"]')?.focus();
  });
  el("create-charge").addEventListener("click", () => void createCharge());
  document.getElementById("bubble-recharge")?.addEventListener("click", () => {
    setCheckoutMode("self");
    setPanelView("recharge", { focusTab: true });
  });
  const routing = maybeEl<HTMLSelectElement>("routing");
  if (routing) {
    routing.addEventListener("change", async () => {
      const requested = routing.value;
      routing.disabled = true;
      say("prompt-error", "");
      try {
        await ensureSession();
        const current = account!;
        const saved = routingInput.parse(await reply(await fetch(endpoint("/v1/account/routing"), {
          method: "POST", headers: headers(true), body: JSON.stringify({ routing_mode: requested }),
        })));
        if (current === account) current.routing_mode = saved.routing_mode;
      } catch (error) {
        say("prompt-error", humanError(error));
      } finally {
        routing.disabled = false;
        showRouting();
      }
    });
  }
  maybeEl("models")?.addEventListener("change", modelPricing);
  maybeEl("playground")?.addEventListener("submit", (event) => {
    event.preventDefault();
    void runPrompt(el<HTMLTextAreaElement>("prompt").value, el<HTMLSelectElement>("models").value);
  });
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-amount]")) {
    button.addEventListener("click", () => { amount = Number(button.dataset.amount) as Amount; renderCheckout(); });
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>("[data-method]")) {
    button.addEventListener("click", () => { method = button.dataset.method as Charge["method"]; renderCheckout(); });
  }
  el("integration").addEventListener("click", () => {
    el<HTMLInputElement>("editor-url").value = endpoint("/v1");
    el<HTMLInputElement>("editor-key").value = key;
    say("copy-status", "");
    openDialog("editor-dialog", "copy-config");
  });
  el("copy-config").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText('OPENAI_BASE_URL="' + endpoint("/v1") + '"\nOPENAI_API_KEY="' + key + '"');
      say("copy-status", "Configuración copiada.");
    } catch {
      el<HTMLInputElement>("editor-key").type = "text";
      say("copy-status", "Puedes copiar la URL y la clave desde los campos.");
    }
  });
  el("native-settings").addEventListener("click", () => {
    el<HTMLInputElement>("server-url").value = base;
    el<HTMLInputElement>("server-key").value = key;
    say("settings-error", "");
    openDialog("settings-dialog", "server-url");
  });
  for (const dialogId of ["editor-dialog", "settings-dialog", "fund-badge-dialog"]) {
    maybeEl<HTMLDialogElement>(dialogId)?.addEventListener("close", () => {
      if (lastDialogTrigger?.isConnected) lastDialogTrigger.focus();
      lastDialogTrigger = null;
    });
  }
  el("connect-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const value = new URL(el<HTMLInputElement>("server-url").value.trim());
      const loopback = value.hostname === "127.0.0.1" || value.hostname === "localhost" || value.hostname === "[::1]";
      if ((value.protocol !== "https:" && !(loopback && value.protocol === "http:")) || value.username || value.password) {
        throw new Error("Escribe una URL HTTPS válida.");
      }
      viewer?.abort();
      account = undefined;
      giftCheckout?.clear();
      el("fund-share").hidden = true;
      updateFundBadge();
      key = el<HTMLInputElement>("server-key").value.trim();
      base = value.origin;
      await ensureSession();
      triggerWarmup();
      await loadModels();
      localStorage.setItem(originName, base);
      localStorage.setItem(keyName, key);
      el<HTMLDialogElement>("settings-dialog").close();
    } catch (error) { say("settings-error", humanError(error)); }
  });
  if (base) {
    triggerWarmup();
    void loadModels().catch(() => say("pricing", "El catálogo se cargará al conectar el gateway."));
    if (key) void connectAccount().catch((error) => {
      const message = humanError(error);
      say("prompt-error", message);
      setHeroError(message);
    });
  }
  if (native) {
    hopKubo();
    window.addEventListener("focus", hopKubo);
  }
  void setupNative(() => {
    amount = testCent ? 0.01 : 20;
    method = "qr";
    setCheckoutMode("self");
    renderCheckout();
    setPanelView("recharge");
    void createCharge("qr", amount, true);
  }, applyAnchor).catch(() => undefined);
}

const checkoutId = location.pathname.match(/^\/pay\/([^/]+)$/)?.[1];
const fundPath = !native && location.pathname.match(/^\/fund\/([^/]+)$/)?.[1];
if (fundPath) void fundCheckout(fundPath);
else if (checkoutId) void shareCheckout(checkoutId);
else launch();

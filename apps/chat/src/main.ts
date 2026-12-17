import "./storage-guard";
import { createGiftCheckout, renderGiftCheckout } from "../../ui/src/gift";
import type { GiftCheckoutController } from "../../ui/src/gift";
import type { Account, UsageToday } from "@refillmx/shared";
import {
  GATEWAY, accessState, account, authHeaders, balance, cancelStream, config, deleteSavedThread, deleteSavedThreads, earlyAccessRound,
  endpoint, gpuStatus, models, redeemVoucher, reply, requestEmailCode, saveThread, saveWithEmail, savedThreads, streamChat, threadTitle,
  usageToday, verifyEmailCode, warmup,
} from "./api";
import { canSend, isAuthorized, isExploring, resolveAccess, roundExhausted, staleModelChoice, voucherError } from "./access";
import type { AccessState, ServerAccess } from "./access";
import type { ChatMessage, ContentPart, GpuStatus, Model } from "./api";
import { icons } from "./icons";
import type { IconName } from "./icons";
import { gpuCard, paymentCard } from "./payment";
import { initRipple, positionSlidingPill, prefersReducedMotion, replayEnter, runLogoScramble, tweenNumber } from "./motion";
import { initGreetingParticles, initWelcomeDots } from "./task-dots";
import { renderReply, renderSources } from "./render";
import { LiveActivity, renderActivity, splitThinking } from "./activity";
import type { Activity } from "./activity";
import {
  LEGACY_STORE, cleanGeneratedTitle, clearThreads, estimateContextTokens, fallbackTitle, fitHistory, loadThreads, mergeThreads, normalizeThreads, saveThreads,
  setThreadsOwner, titleFrom, toStored, trimOldImages, uid, when,
} from "./threads";
import type { Message, Thread } from "./threads";

const HISTORY_TURNS = 20;
const SYSTEM_PROMPT = "Eres un asistente útil y amable. Respondes en español de México, salvo que te escriban en otro " +
  "idioma. Eres claro y breve; usas listas cortas y bloques de código solo cuando ayudan. Si no sabes algo, lo dices. " +
  `Esto es un hilo del chat de Clabe402: con cada mensaje recibes los anteriores de este mismo hilo (hasta los últimos ${HISTORY_TURNS}) ` +
  "y son tu memoria de la conversación. Si te preguntan qué se dijo antes en el hilo, responde a partir de ellos. " +
  "No ves otros hilos del usuario ni lo que pasó fuera de este.";
const PRO_STORE = "rfl.chat.pro";
const DEPTH_STORE = "rfl.chat.depth";
const WEB_STORE = "rfl.chat.web";
const EMAIL_STORE = "rfl.email";
/** The message being written, so it survives a reload or a trip to the home page to get access. */
const DRAFT_STORE = "rfl.chat.draft";
/* Fallback display rates (MXN per 1M tokens) until the chat's catalog answers. */
const FALLBACK = { id: "", input: 9.4896, output: 28.4688 };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $("app");
const conversation = $("conversation");
const home = $("home");
const list = $("messages");
const form = $<HTMLFormElement>("composer");
const input = $<HTMLTextAreaElement>("input");
const sendButton = $<HTMLButtonElement>("send");
const modelButton = $<HTMLButtonElement>("model-button");
const modelMenu = $("model-menu");
const gpuPill = $<HTMLButtonElement>("gpu-pill");
const gpuPanel = $("gpu-panel");
const threadsPanel = $("threads");
const walletPanel = $("wallet");
const scrim = $("scrim");

let threads = loadThreads();
let activeId: string | null = null;
/** Handle of the account whose threads are loaded (null: no account, the browser-only store). */
let threadsOwner: string | null = null;

/** Saves one thread on the account too, so another device sees it. Best effort: the local copy is the fallback. */
function pushThread(thread: Thread) {
  if (!threadsOwner || !thread.messages.length) return;
  const owner = threadsOwner;
  void saveThread(toStored(thread)).catch(() => {
    if (owner === threadsOwner) console.warn("No se pudo guardar el hilo en tu cuenta; sigue en este navegador");
  });
}

/**
 * Switches the thread list to this account's (or to the browser-only list with no account), merges it with what
 * the gateway saved for the account, and uploads what only this browser had. Threads from before per-account
 * storage (LEGACY_STORE) move into the first account that syncs here.
 */
async function syncThreads(owner: string | null) {
  if (owner === threadsOwner) return;
  threadsOwner = owner;
  setThreadsOwner(owner);
  let local = loadThreads();
  if (owner) {
    const legacy = loadThreads(LEGACY_STORE);
    if (legacy.length) {
      local = mergeThreads(local, legacy).threads;
      saveThreads(local);
      clearThreads(LEGACY_STORE);
    }
  }
  const showLocal = () => {
    if (busy) return;
    threads = local;
    if (activeId && !threads.some((t) => t.id === activeId)) activeId = null;
    renderThreadList();
    if (!pendingPayment) renderConversation();
  };
  if (!owner) return showLocal();
  showLocal();
  try {
    const remote = await savedThreads();
    if (owner !== threadsOwner) return;
    const { threads: merged, upload } = mergeThreads(busy ? threads : local, normalizeThreads(remote));
    const changed = !busy;
    if (changed) {
      threads = merged;
      saveThreads(threads);
      renderThreadList();
      if (!pendingPayment) renderConversation();
    }
    for (const thread of upload) pushThread(thread);
  } catch {
    console.warn("No se pudieron leer los hilos guardados en tu cuenta; se muestran los de este navegador");
  }
}
let busy: AbortController | undefined;
/** Resumable-stream id of the in-flight reply, so Detener can cancel it server-side (F2). */
let activeStreamId: string | undefined;

/** Detener: abort locally AND cancel upstream at the gateway (fire-and-forget). */
function stopBusy() {
  const streamId = activeStreamId;
  busy?.abort();
  if (streamId) void cancelStream(streamId).catch(() => console.warn("No se pudo avisar la cancelación al gateway"));
}
let snapshot: Account | undefined;
let today: UsageToday | undefined;
let catalog: Model[] = [];
let allowCent = false;
let gift: GiftCheckoutController | undefined;
let pendingPayment: { stop(): void } | undefined;
const savedDepth = Number(localStorage.getItem(DEPTH_STORE));
let depth = savedDepth === 1024 ? 4096 : savedDepth === 2048 ? 16384 : savedDepth || 4096;
/** "Buscar en la web" toggle (T7): on = web tools (loop) or clabe402_web (prefetch). */
let webOn = localStorage.getItem(WEB_STORE) !== "0";
/** Model picked in the header selector, by id ("1" = the always-on model, from older versions of the chat). */
let selectedId = localStorage.getItem(PRO_STORE) ?? "";
/** Last GPU status from /v1/gpu/status, and when it arrived (to count elapsed time without trusting the local clock). */
let gpu: { status: GpuStatus; receivedAt: number } | undefined;
/* Access (see access.ts). The gateway says what the saved key may do; until it answers, the chat is in exploration. */
let serverAccess: ServerAccess | null = null;
let redeeming = false;
let access: AccessState = "EXPLORATION";
/** All three early-access cards of this round are taken (GET /v1/early-access/status). */
let roundOver = false;
/** The home page offers `npx clabe402` (CLI_NPX_ENABLED). */
let cliNpx = false;
/** EMAIL_LOGIN_ENABLED on the gateway: offers "Entra con tu correo" (email -> 6-digit code -> account). */
let emailLogin = false;
/* Ordinary CoDi top-ups follow the account's real access: only a valid key with can_topup gets the buttons, and
 * the gateway refuses the charge anyway for anyone else. Gifting follows the same rule: it spends the sender's
 * balance, so it needs a valid access, and the gateway checks the account again on /v1/gifts. */
const rechargeEnabled = () => serverAccess?.can_topup === true && isAuthorized(access);
/** CoDi QR gifts are public; balance/voucher modes still require a valid key on the gateway. */
const giftEnabled = () => true;
/** Downscaled image data URLs waiting in the composer (max 4 per message). */
let pendingImages: string[] = [];
const MAX_IMAGES = 4;
const IMAGE_MAX_PX = 1024;

const peso = (value: string | number) => "$" + Number(value).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Usage can be fractions of a cent; say so instead of showing $0.00. */
const small = (value: string) => Number(value) > 0 && Number(value) < 0.005 ? "< $0.01" : peso(value);
const active = () => threads.find((t) => t.id === activeId);
const setIcon = (el: Element, name: IconName) => { el.innerHTML = icons[name]; };
const apiBase = () => (GATEWAY || location.origin).replace(/\/+$/, "");
const displayModel = (): Model => currentModel() ?? catalog[0] ?? ({ ...FALLBACK, tier: "extra", name: "Modelo", maxOutput: 2048, available: false } as Model);
const costOf = (m: Model, promptTokens: number, completionTokens: number) =>
  (promptTokens * m.input + completionTokens * m.output) / 1_000_000;

/* ─── Toasts & clipboard (never alert/confirm/prompt) ─────────────────────── */
function toast(text: string, tone: "ok" | "error" = "ok") {
  const el = document.createElement("div");
  el.className = "toast md-toast";
  el.dataset.tone = tone;
  el.innerHTML = icons[tone === "ok" ? "check" : "x"];
  el.append(document.createTextNode(text));
  $("toasts").append(el);
  window.setTimeout(() => {
    el.classList.add("md-toast-out");
    window.setTimeout(() => el.remove(), 200);
  }, 3600);
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    area.remove();
    return ok;
  }
}

/* ─── Icons in static markup ──────────────────────────────────────────────── */
for (const el of document.querySelectorAll<HTMLElement>("[data-icon]")) setIcon(el, el.dataset.icon as IconName);
setIcon($("modal-close"), "x");
initRipple();
$("new-thread").innerHTML = icons.plus + "<span>Nuevo hilo</span><span class=\"kbd font-digits\">⌘K</span>";
/* Brand: scramble on mount/hover, and a click goes home to a fresh thread. */
const scrambleEl = $("scramble-logo");
const brandLogoBtn = $("brand-logo");
brandLogoBtn.addEventListener("mouseenter", () => runLogoScramble(scrambleEl));
brandLogoBtn.addEventListener("click", () => {
  runLogoScramble(scrambleEl);
  newThread();
  input.focus();
});
runLogoScramble(scrambleEl);

/* ─── Panels: drawers on small screens, columns on wide ones ─────────────── */
type PanelName = "threads" | "wallet";
/* Both side sheets pin at ≥1024px; below that they work as overlay drawers. */
const wide = matchMedia("(min-width: 1024px)");
const medium = matchMedia("(min-width: 1024px)");
const pinned = (name: PanelName) => name === "threads" ? medium.matches : wide.matches;
const panels: Record<PanelName, { el: HTMLElement; trigger: HTMLElement }> = {
  threads: { el: threadsPanel, trigger: $("open-threads") },
  wallet: { el: walletPanel, trigger: $("open-wallet-panel") },
};
/* Desktop collapse prefs, persisted independently per panel (drawer state on
 * small screens never touches them). Migrates the legacy closed-set. */
type PanelPrefs = { leftCollapsed: boolean; rightCollapsed: boolean };
function loadPanelPrefs(): PanelPrefs {
  try {
    const raw = localStorage.getItem("rfl.chat.panels");
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<PanelPrefs>;
      return { leftCollapsed: !!parsed.leftCollapsed, rightCollapsed: !!parsed.rightCollapsed };
    }
    const legacy = new Set<string>(JSON.parse(localStorage.getItem("rfl.chat.closed") ?? "[]"));
    return { leftCollapsed: legacy.has("threads"), rightCollapsed: legacy.has("wallet") };
  } catch {
    return { leftCollapsed: false, rightCollapsed: false };
  }
}
let panelPrefs = loadPanelPrefs();
const collapsedPref = (name: PanelName) => name === "threads" ? panelPrefs.leftCollapsed : panelPrefs.rightCollapsed;
function persistPanelPrefs(name: PanelName, collapsed: boolean) {
  panelPrefs = name === "threads"
    ? { ...panelPrefs, leftCollapsed: collapsed }
    : { ...panelPrefs, rightCollapsed: collapsed };
  try { localStorage.setItem("rfl.chat.panels", JSON.stringify(panelPrefs)); } catch { /* private mode */ }
}

function isOpen(name: PanelName) { return panels[name].el.dataset.open === "true"; }

function setPanel(name: PanelName, open: boolean, focus = true) {
  const { el, trigger } = panels[name];
  el.dataset.open = String(open);
  trigger.setAttribute("aria-expanded", String(open));
  if (pinned(name)) {
    persistPanelPrefs(name, !open);
  } else if (open) {
    const other: PanelName = name === "threads" ? "wallet" : "threads";
    if (!pinned(other) && isOpen(other)) setPanel(other, false, false);
  }
  if (name === "wallet" && open) void refreshWallet();
  layout();
  if (open && focus && !pinned(name)) el.querySelector<HTMLElement>("button, a, input")?.focus();
  if (!open && focus && !pinned(name)) trigger.focus();
}

function layout() {
  const overlay = (Object.keys(panels) as PanelName[]).some((name) => !pinned(name) && isOpen(name));
  scrim.classList.toggle("is-open", overlay);
  scrim.setAttribute("aria-hidden", String(!overlay));
  for (const name of Object.keys(panels) as PanelName[]) {
    const open = isOpen(name);
    app.dataset[name] = open ? (pinned(name) ? "pinned" : "drawer") : (pinned(name) ? "collapsed" : "closed");
    panels[name].el.inert = !open;
    if (open) panels[name].el.removeAttribute("aria-hidden");
    else panels[name].el.setAttribute("aria-hidden", "true");
    panels[name].trigger.setAttribute("aria-expanded", String(open));
    document.querySelector<HTMLElement>(`[data-close="${name}"]`)?.setAttribute("aria-expanded", String(open));
  }
}

function applyBreakpoints() {
  for (const name of Object.keys(panels) as PanelName[]) {
    panels[name].el.dataset.open = String(pinned(name) && !collapsedPref(name));
    panels[name].trigger.setAttribute("aria-expanded", panels[name].el.dataset.open!);
  }
  layout();
}
wide.addEventListener("change", applyBreakpoints);
medium.addEventListener("change", applyBreakpoints);

$("open-threads").addEventListener("click", () => setPanel("threads", !isOpen("threads")));
$("open-wallet-panel").addEventListener("click", () => setPanel("wallet", !isOpen("wallet")));
for (const button of document.querySelectorAll<HTMLElement>("[data-close]")) {
  button.addEventListener("click", () => setPanel(button.dataset.close as PanelName, false));
}
scrim.addEventListener("click", () => {
  for (const name of Object.keys(panels) as PanelName[]) if (!pinned(name) && isOpen(name)) setPanel(name, false, false);
});

/* ─── Modals (recharge / voucher / gift / email / privacy / clear) ────────── */
type ModalView = "recharge" | "voucher" | "gift" | "email" | "privacy" | "clear" | "access" | "apps";
const modalTitles: Record<ModalView, string> = {
  recharge: "Recargar con CoDi", voucher: "Canjear voucher", gift: "Regalar cómputo",
  email: "Guardar con mi correo", privacy: "Privacidad", clear: "Borrar todos los hilos",
  access: "Activa tu acceso anticipado", apps: "Usar Clabe402 en otra app",
};
const modal = $("modal");
let modalView: ModalView | null = null;
let lastFocus: HTMLElement | null = null;

let modalCloseTimer: number | undefined;
function openModal(view: ModalView, code = "") {
  if (view === "recharge" && !rechargeEnabled()) { setPanel("wallet", true); return; }
  if (view === "gift" && !giftEnabled()) { setPanel("wallet", true); return; }
  modalView = view;
  window.clearTimeout(modalCloseTimer);
  modal.classList.remove("is-closing");
  lastFocus = document.activeElement as HTMLElement | null;
  $("modal-title").textContent = modalTitles[view];
  for (const name of Object.keys(modalTitles) as ModalView[]) $(viewId(name)).hidden = name !== view;
  modal.hidden = false;
  void modal.offsetWidth; // start from the closed sheet frame, then animate in
  requestAnimationFrame(() => modal.classList.add("is-open"));
  if (view === "recharge") void openRecharge();
  if (view === "voucher") renderVoucherView(code);
  if (view === "access") renderAccessView(code);
  if (view === "apps") renderAppsView();
  if (view === "gift") {
    const checkout = $("view-gift").querySelector<HTMLElement>("#gift-checkout");
    if (checkout) checkout.hidden = false;
    gift?.refreshBalance();
  }
  if (view === "email") renderEmailView();
  const focusTarget = $(viewId(view)).querySelector<HTMLElement>("input, button, a[href]") ?? $("modal-close");
  focusTarget.focus();
}
function viewId(view: ModalView) { return "view-" + view; }
function closeModal() {
  if (modal.hidden || modal.classList.contains("is-closing")) return;
  modal.classList.remove("is-open");
  modal.classList.add("is-closing");
  window.clearTimeout(modalCloseTimer);
  modalCloseTimer = window.setTimeout(() => {
    modal.hidden = true;
    modal.classList.remove("is-closing");
    modalView = null;
  }, 240);
  walletPayment?.stop();
  lastFocus?.focus?.();
}
$("modal-close").addEventListener("click", closeModal);
for (const el of document.querySelectorAll<HTMLElement>("[data-modal-close]")) el.addEventListener("click", closeModal);

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    newThread();
    input.focus();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "b") {
    event.preventDefault();
    setPanel("threads", !isOpen("threads"), false);
    return;
  }
  if (event.key !== "Escape") return;
  if (!modal.hidden) return closeModal();
  if (busy) return stopBusy();
  for (const name of Object.keys(panels) as PanelName[]) if (!pinned(name) && isOpen(name)) setPanel(name, false);
});

/* ─── Threads list ────────────────────────────────────────────────────────── */
function renderThreadList() {
  const ul = $("thread-list");
  ul.replaceChildren();
  const sorted = [...threads].filter((t) => t.messages.length).sort((a, b) => b.updatedAt - a.updatedAt);
  $("thread-empty").hidden = sorted.length > 0;
  $("thread-count").textContent = String(sorted.length);
  for (const thread of sorted) {
    const li = document.createElement("li");
    li.className = "thread-item";
    if (thread.id === activeId) li.dataset.active = "true";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "thread-open md-ripple";
    const title = document.createElement("span");
    title.className = "thread-title";
    title.textContent = thread.title;
    const count = document.createElement("span");
    count.className = "thread-count-msg font-digits";
    count.textContent = String(thread.messages.length);
    open.append(title, count);
    if (thread.id === activeId) open.setAttribute("aria-current", "true");
    open.addEventListener("click", () => {
      openThread(thread.id);
      if (!pinned("threads")) setPanel("threads", false, false);
      input.focus();
    });
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-btn thread-delete";
    remove.setAttribute("aria-label", "Borrar hilo «" + thread.title + "»");
    setIcon(remove, "trash");
    remove.addEventListener("click", () => {
      threads = threads.filter((t) => t.id !== thread.id);
      saveThreads(threads);
      if (threadsOwner) void deleteSavedThread(thread.id).catch(() => toast("No se pudo borrar el hilo de tu cuenta", "error"));
      if (activeId === thread.id) newThread();
      else renderThreadList();
    });
    li.append(open, remove);
    ul.append(li);
  }
}

$("new-thread").addEventListener("click", () => {
  newThread();
  if (!pinned("threads")) setPanel("threads", false, false);
  input.focus();
});
$("open-privacy").addEventListener("click", () => openModal("privacy"));
$("open-apps").addEventListener("click", () => openModal("apps"));
$("clear-threads").addEventListener("click", () => { if (threads.length) openModal("clear"); });
$("confirm-clear").addEventListener("click", () => {
  threads = [];
  clearThreads();
  closeModal();
  newThread();
  if (threadsOwner) {
    void deleteSavedThreads().then(() => toast("Hilos borrados de tu cuenta y de este navegador"))
      .catch(() => toast("Se borraron de este navegador, pero no de tu cuenta. Intenta de nuevo.", "error"));
  } else toast("Hilos borrados de este navegador");
});

function newThread() {
  busy?.abort();
  pendingPayment?.stop();
  activeId = null;
  homeEntered = false;
  renderConversation();
  renderThreadList();
}

function openThread(id: string) {
  busy?.abort();
  pendingPayment?.stop();
  activeId = id;
  renderConversation({ staggerMessages: true });
  renderThreadList();
}

/* ─── Conversation ────────────────────────────────────────────────────────── */
const welcomeDots = initWelcomeDots(
  document.getElementById("welcome-dots") as HTMLCanvasElement | null,
  document.getElementById("emblem-label"),
  document.getElementById("emblem-index"),
  home,
);
void welcomeDots;
const greetingParticles = initGreetingParticles(
  document.getElementById("greeting-stage"),
  document.getElementById("greeting"),
  document.getElementById("greeting-canvas") as HTMLCanvasElement | null,
);

/** Replays the particle-assembled greeting once per home visit; newThread() re-arms it. */
let homeEntered = false;
function playHomeEnter() {
  if (home.hidden || homeEntered) return;
  homeEntered = true;
  requestAnimationFrame(() => greetingParticles.replay());
}

function renderConversation(opts: { staggerMessages?: boolean } = {}) {
  list.replaceChildren();
  const thread = active();
  home.hidden = Boolean(thread?.messages.length);
  conversation.dataset.empty = String(home.hidden === false);
  (thread?.messages ?? []).forEach((message, index) => {
    const node = messageNode(message);
    list.append(node);
    if (opts.staggerMessages) replayEnter(node, "y", Math.min(index * 45, 220));
  });
  const last = thread?.messages.at(-1);
  if (last?.role === "user") list.append(retryNode());
  if (!home.hidden) playHomeEnter();
  updateEstimate();
  scrollDown(false);
}

function shellEscape(s: string) { return s.replace(/'/g, "'\\''"); }

function curlSnippet(m: Message) {
  const prompt = m.prompt ?? "";
  return [
    `curl -X POST ${apiBase()}/v1/chat/completions \\`,
    `  -H "Authorization: Bearer cl402_live_••••••••" \\`,
    `  -H "Content-Type: application/json" \\`,
    `  -d '{`,
    `  "model": "${m.model ?? displayModel().id}",`,
    `  "max_tokens": ${m.maxTokens ?? depth},`,
    `  "messages": [`,
    `    {"role": "user", "content": "${shellEscape(prompt).replace(/"/g, '\\"')}"}`,
    `  ]`,
    `}'`,
    ``,
    `# HTTP 200 OK · ${m.inTokens ?? 0} in + ${m.outTokens ?? 0} out = ${(m.inTokens ?? 0) + (m.outTokens ?? 0)} tok · $${(m.costMxn ?? 0).toFixed(4)} MXN`,
  ].join("\n");
}

function pythonSnippet(m: Message) {
  const prompt = (m.prompt ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return [
    `from openai import OpenAI`,
    ``,
    `client = OpenAI(`,
    `    base_url="${apiBase()}/v1",`,
    `    api_key="cl402_live_••••••••",  # tu clave de Clabe402`,
    `)`,
    ``,
    `resp = client.chat.completions.create(`,
    `    model="${m.model ?? displayModel().id}",`,
    `    max_tokens=${m.maxTokens ?? depth},`,
    `    messages=[{"role": "user", "content": "${prompt}"}],`,
    `)`,
    `print(resp.choices[0].message.content)`,
    `print(resp.usage)  # prompt_tokens / completion_tokens reales`,
  ].join("\n");
}

function costJson(m: Message) {
  const model = catalog.find((c) => c.id === m.model) ?? displayModel();
  const inT = m.inTokens ?? 0;
  const outT = m.outTokens ?? 0;
  const inputMxn = (inT * model.input) / 1_000_000;
  const outputMxn = (outT * model.output) / 1_000_000;
  const totalMxn = m.costMxn ?? inputMxn + outputMxn;
  return JSON.stringify({
    model: m.model ?? model.id,
    usage: { prompt_tokens: inT, completion_tokens: outT, total_tokens: inT + outT },
    x_clabe402_billing: {
      input_mxn: Number(inputMxn.toFixed(6)),
      output_mxn: Number(outputMxn.toFixed(6)),
      total_mxn: Number(totalMxn.toFixed(6)),
      total_micropesos: Math.round(totalMxn * 1_000_000),
      payment_rail: "CoDi (Banxico)",
      commission_mxn: 0.00,
    },
  }, null, 2);
}

function buildApiCard(message: Message) {
  const card = document.createElement("div");
  card.className = "api-card";
  const bar = document.createElement("div");
  bar.className = "api-bar";
  const tabs = document.createElement("div");
  tabs.className = "api-tabs font-digits";
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Vista de API");
  const snippets: Record<string, () => string> = { curl: () => curlSnippet(message), python: () => pythonSnippet(message), cost: () => costJson(message) };
  const labels: Record<string, string> = { curl: "cURL", python: "Python", cost: "Costo / JSON" };
  let current = "curl";
  const pre = document.createElement("pre");
  const body = document.createElement("div");
  body.className = "api-body";
  body.append(pre);
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "api-copy md-ripple";
  copy.innerHTML = icons.copy + "<span>Copiar</span>";
  copy.addEventListener("click", async () => {
    const ok = await copyText(snippets[current]?.() ?? "");
    toast(ok ? "Copiado al portapapeles" : "No pudimos copiar. Copia el texto manualmente.", ok ? "ok" : "error");
    if (ok) {
      copy.innerHTML = icons.check + "<span>Copiado</span>";
      setTimeout(() => { copy.innerHTML = icons.copy + "<span>Copiar</span>"; }, 1600);
    }
  });
  for (const key of Object.keys(snippets)) {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.className = "font-digits md-ripple";
    tab.textContent = labels[key]!;
    tab.setAttribute("aria-pressed", String(key === current));
    tab.addEventListener("click", () => {
      current = key;
      for (const b of tabs.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b === tab));
      pre.textContent = snippets[key]?.() ?? "";
      replayEnter(pre, "x");
    });
    tabs.append(tab);
  }
  pre.textContent = snippets.curl?.() ?? "";
  bar.append(tabs, copy);
  card.append(bar, body);
  const note = document.createElement("p");
  note.className = "api-note";
  note.textContent = "La clave va oculta: usa la tuya de Clabe402. Mismos tokens y costo que esta respuesta.";
  body.append(note);
  return card;
}

function receiptNode(message: Message) {
  if (message.inTokens === undefined && message.outTokens === undefined) return null;
  const inT = message.inTokens ?? 0;
  const outT = message.outTokens ?? 0;
  const p = document.createElement("p");
  p.className = "receipt font-digits";
  const cost = document.createElement("span");
  cost.className = "receipt-cost";
  cost.textContent = "-$" + (message.costMxn ?? 0).toFixed(4);
  p.append(
    document.createTextNode(`in ${inT} · out ${outT} (${inT + outT} tok) · `),
    cost,
    document.createTextNode(message.balanceAfter !== undefined
      ? ` MXN · Saldo $${message.balanceAfter.toFixed(2)}`
      : " MXN · 0% comisión CoDi"),
  );
  return p;
}

function messageNode(message: Message) {
  const li = document.createElement("li");
  li.className = "msg " + message.role;
  if (message.role === "user") {
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (message.images?.length) {
      const row = document.createElement("div");
      row.className = "msg-images";
      for (const url of message.images) {
        const img = document.createElement("img");
        img.src = url;
        img.alt = "Imagen adjunta";
        row.append(img);
      }
      bubble.append(row);
    }
    if (message.text) bubble.append(document.createTextNode(message.text));
    li.append(bubble);
    return li;
  }
  const head = document.createElement("div");
  head.className = "assistant-head";
  const who = document.createElement("span");
  who.className = "assistant-model";
  const avatar = document.createElement("span");
  avatar.className = "assistant-avatar";
  avatar.setAttribute("aria-hidden", "true");
  const avatarImg = document.createElement("img");
  avatarImg.src = "/logo.png";
  avatarImg.alt = "";
  avatar.append(avatarImg);
  const modelNameEl = document.createElement("span");
  modelNameEl.textContent = message.model ?? displayModel().id;
  who.append(avatar, modelNameEl);
  const segmented = document.createElement("div");
  segmented.className = "segmented";
  segmented.setAttribute("role", "group");
  segmented.setAttribute("aria-label", "Ver como respuesta o como API");
  const replyBtn = document.createElement("button");
  replyBtn.type = "button";
  replyBtn.textContent = "Respuesta";
  replyBtn.className = "md-ripple";
  replyBtn.setAttribute("aria-pressed", "true");
  const apiBtn = document.createElement("button");
  apiBtn.type = "button";
  apiBtn.className = "api-btn font-digits md-ripple";
  apiBtn.textContent = "</> API";
  apiBtn.setAttribute("aria-pressed", "false");
  segmented.append(replyBtn, apiBtn);
  head.append(who, segmented);
  const bubble = document.createElement("div");
  bubble.className = "bubble reply-view";
  renderReply(bubble, message.text);
  const apiView = buildApiCard(message);
  apiView.hidden = true;
  segmented.addEventListener("click", (event) => {
    const target = event.target as HTMLElement;
    const isApi = target === apiBtn || target.closest("button") === apiBtn;
    bubble.hidden = isApi;
    apiView.hidden = !isApi;
    replyBtn.setAttribute("aria-pressed", String(!isApi));
    apiBtn.setAttribute("aria-pressed", String(isApi));
    replayEnter(isApi ? apiView : bubble, "x");
  });
  li.append(head);
  if (message.activity) li.append(renderActivity(message.activity));
  li.append(bubble, apiView);
  if (message.sources?.length) li.append(renderSources(message.sources));
  const receipt = receiptNode(message);
  if (receipt) li.append(receipt);
  return li;
}

function retryNode() {
  const li = document.createElement("li");
  li.className = "msg notice";
  const text = document.createElement("span");
  text.textContent = "Este mensaje no recibió respuesta.";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost-btn md-ripple";
  button.innerHTML = icons.retry;
  button.append(document.createTextNode("Reintentar"));
  button.addEventListener("click", () => {
    li.remove();
    void respond();
  });
  li.append(text, button);
  return li;
}

function scrollDown(smooth = true) {
  const behavior = smooth && !prefersReducedMotion() ? "smooth" : "auto";
  requestAnimationFrame(() => conversation.scrollTo({ top: conversation.scrollHeight, behavior }));
}

function currentModel(): Model | undefined {
  return catalog.find((m) => m.id === selectedId && m.available)
    ?? (selectedId === "1" ? catalog.find((m) => m.tier === "pro") : undefined)
    ?? catalog.find((m) => m.isDefault) ?? catalog[0];
}

/** The model this page shows runs on the gateway's own AWS GPU, whose live status /v1/gpu/status reports. */
const onOwnGpu = () => displayModel().tier === "normal" && displayModel().available;

function updateModelPill() {
  const m = displayModel();
  $("model-name").textContent = m.name;
  modelButton.title = "Modelo: " + m.name + (m.detail ? " · " + m.detail : "") + (catalog.length > 1 ? " · toca para cambiar" : " · ver detalles");
  $("model-dot").dataset.gpu = !m.available ? "stuck" : m.tier === "pro" ? "ready" : m.tier === "extra" ? "unknown" : gpu?.status.state ?? "unknown";
  const rates = $("model-rates");
  rates.hidden = !m.available;
  rates.textContent = `$${m.input.toFixed(2)} / $${m.output.toFixed(2)} MXN · 1M tok`;
  renderModelMenu();
}

async function submit(text: string) {
  const clean = text.trim();
  if ((!clean && !pendingImages.length) || busy) return;
  const images = [...pendingImages];
  pendingImages = [];
  renderAttachments();
  let thread = active();
  if (!thread) {
    thread = { id: uid(), title: titleFrom(clean), updatedAt: Date.now(), messages: [] };
    threads.unshift(thread);
    activeId = thread.id;
  }
  pendingPayment?.stop();
  list.querySelectorAll(".msg.notice, .msg.pay").forEach((node) => node.remove());
  const message: Message = { id: uid(), role: "user", text: clean, at: Date.now(), images: images.length ? images : undefined };
  thread.messages.push(message);
  thread.updatedAt = Date.now();
  saveThreads(threads);
  pushThread(thread);
  home.hidden = true;
  conversation.dataset.empty = "false";
  const userNode = messageNode(message);
  list.append(userNode);
  replayEnter(userNode, "y");
  renderThreadList();
  scrollDown();
  await respond();
}

/** After the first reply: ask the same model for the thread title (T9). Never blocks or errors out. */
async function generateThreadTitle(thread: Thread, model: Model, firstPrompt: string) {
  let title: string | undefined;
  try {
    title = cleanGeneratedTitle(await threadTitle(model, firstPrompt)) || undefined;
  } catch {
    title = undefined; // no balance or upstream hiccup: fall back below, silently
  }
  if (!threads.includes(thread)) return;
  thread.title = title ?? fallbackTitle(firstPrompt);
  thread.updatedAt = Date.now();
  saveThreads(threads);
  pushThread(thread);
  renderThreadList();
}

/** Answers the last user message of the open thread. Also used to retry after a payment. */
async function respond() {
  const thread = active();
  if (!thread || busy) return;
  // Without access nothing is sent: no request reaches the gateway's inference routes.
  if (!canSend(access)) return void blockedSend();
  const controller = new AbortController();
  busy = controller;
  setBusy(true);
  const promptText = [...thread.messages].reverse().find((m) => m.role === "user")?.text ?? "";
  const usedDepth = depth;
  const li = document.createElement("li");
  li.className = "msg assistant";
  const head = document.createElement("div");
  head.className = "assistant-head";
  head.innerHTML = `<span class="assistant-model"><span class="assistant-avatar" aria-hidden="true"><img src="/logo.png" alt=""></span><span class="stream-model"></span></span>`;
  const bubble = document.createElement("div");
  bubble.className = "bubble typing";
  bubble.setAttribute("aria-label", "Escribiendo…");
  bubble.innerHTML = "<i></i><i></i><i></i>";
  const counter = document.createElement("p");
  counter.className = "stream-count font-digits";
  // Live agent activity ("Pensando…", "Buscando «…»") replaces the typing dots until text arrives.
  const activity = new LiveActivity();
  bubble.hidden = true;
  let activitySnapshot: Activity | undefined;
  const track = document.createElement("div");
  track.className = "md-linear-track";
  track.setAttribute("aria-hidden", "true");
  track.innerHTML = '<div class="md-linear-bar"></div>';
  li.append(head, track, activity.el, bubble, counter);
  list.append(li);
  replayEnter(li, "y");
  scrollDown();
  let text = "";
  try {
    if (!catalog.length) catalog = await models();
    const model = currentModel();
    if (!model || !model.available) throw new Error("El modelo del chat no está disponible por ahora. Tu mensaje sigue aquí.");
    head.querySelector(".stream-model")!.textContent = model.id;
    // Images ride on every user turn in the window; if that body would pass the server's size
    // limit, trimOldImages replaces the oldest ones with a placeholder (never the current turn's).
    const rawHistory: ChatMessage[] = fitHistory(thread.messages.slice(-HISTORY_TURNS)).map((m) => {
      if (m.role === "user" && m.images?.length) {
        const parts: ContentPart[] = [
          ...(m.text ? [{ type: "text" as const, text: m.text }] : []),
          ...m.images.map((url) => ({ type: "image_url" as const, image_url: { url } })),
        ];
        return { role: m.role, content: parts };
      }
      return { role: m.role, content: m.text };
    });
    const { messages: history, trimmed: trimmedImages } = trimOldImages(rawHistory);
    if (trimmedImages > 0) {
      const note = document.createElement("li");
      note.className = "msg notice image-trim-note";
      const noteText = document.createElement("span");
      noteText.textContent = "Se quitó una imagen anterior para no exceder el límite de tamaño.";
      note.append(noteText);
      list.insertBefore(note, li);
    }
    // Taximeter: while it streams, the counter and the balance pill move with an estimate of what this
    // message costs (≈4 characters per token); the exact charge replaces it when the reply ends.
    const estIn = Math.ceil((SYSTEM_PROMPT.length + history.reduce((sum, m) =>
      sum + (typeof m.content === "string" ? m.content.length : m.content.reduce((n, p) => n + (p.type === "text" ? p.text.length : 4096), 0)), 0)) / 4);
    const startBalance = snapshot ? Number(snapshot.balance_mxn) : undefined;
    setStatus("", "Respondiendo…", "busy");
    const result = await streamChat(model, [{ role: "system", content: SYSTEM_PROMPT }, ...history], (partial) => {
      // Models that think inline (<think>…</think>) feed the timeline, not the bubble.
      const split = splitThinking(partial);
      if (split.thinking) activity.reasoning(split.thinking);
      text = partial;
      if (!split.answer.trim()) return;
      activity.writing();
      bubble.hidden = false;
      track.remove(); // first chunk: the indeterminate bar has done its job
      bubble.classList.remove("typing");
      bubble.innerHTML = "";
      renderReply(bubble, partial, { streaming: true });
      const outTok = Math.ceil(partial.length / 4);
      const live = costOf(model, estIn, outTok);
      counter.textContent = "~" + (estIn + outTok).toLocaleString("es-MX") + " tok · ~$" + live.toFixed(4) + " MXN";
      if (startBalance !== undefined) {
        cancelBalanceTween?.();
        cancelBalanceTween = undefined;
        paintBalance(Math.max(0, startBalance - live));
        $("open-wallet").dataset.live = "true";
      }
      if (nearBottom()) scrollDown(false);
    }, controller.signal, usedDepth, (event) => {
      if (event.type === "tool_start") activity.toolStart(event);
      else if (event.type === "tool_end") activity.toolEnd(event);
      else return;
      if (nearBottom()) scrollDown(false);
    }, {
      webOn, onStreamId: (id) => { activeStreamId = id; },
      onReasoning: (reasoning) => { activity.reasoning(reasoning); if (nearBottom()) scrollDown(false); },
    });
    activitySnapshot = activity.finish();
    if (result.kind === "payment") {
      li.remove();
      setStatus("402", "Payment Required · recarga con CoDi", "pay");
      showPayment(result.charge);
      return;
    }
    const inTokens = result.usage?.prompt_tokens;
    const outTokens = result.usage?.completion_tokens;
    const costMxn = inTokens !== undefined && outTokens !== undefined ? costOf(model, inTokens, outTokens) : undefined;
    const answer: Message = {
      id: uid(), role: "assistant", text: result.text || "…", model: model.id, at: Date.now(),
      prompt: promptText, inTokens, outTokens, costMxn,
      sources: result.sources.length ? result.sources : undefined,
      activity: activitySnapshot,
      balanceAfter: startBalance !== undefined && costMxn !== undefined ? Math.max(0, startBalance - costMxn) : undefined,
      maxTokens: Math.min(usedDepth, model.maxOutput),
    };
    const firstReply = thread.messages.filter((m) => m.role === "assistant").length === 0;
    thread.messages.push(answer);
    thread.updatedAt = Date.now();
    saveThreads(threads);
    pushThread(thread);
    updateEstimate();
    if (firstReply && promptText) void generateThreadTitle(thread, model, promptText);
    li.replaceWith(messageNode(answer));
    renderThreadList();
    setStatus("200", "OK" + (inTokens !== undefined && outTokens !== undefined
      ? " · " + (inTokens + outTokens).toLocaleString("es-MX") + " tok" : "") +
      (answer.costMxn !== undefined ? " · $" + answer.costMxn.toFixed(4) + " MXN" : ""), "ok");
    void afterSpend();
  } catch (error) {
    const status = (error as { status?: number }).status;
    if (controller.signal.aborted) setStatus("", "Respuesta detenida", "idle");
    else setStatus(status ? String(status) : "ERR", (error as { code?: string }).code ?? "sin respuesta", status === 503 ? "warn" : "err");
    const stoppedActivity = activity.finish(controller.signal.aborted ? "stopped" : "done");
    if (controller.signal.aborted && text) {
      const answer: Message = {
        id: uid(), role: "assistant", text: text + " …", at: Date.now(), prompt: promptText, maxTokens: usedDepth,
        activity: stoppedActivity,
      };
      thread.messages.push(answer);
      thread.updatedAt = Date.now();
      saveThreads(threads);
      pushThread(thread);
      li.replaceWith(messageNode(answer));
    } else if (["access_pending", "access_not_granted", "trial_expired", "invalid_api_key", "invite_required"]
      .includes((error as { code?: string }).code ?? "") || status === 401) {
      // The key stopped being valid or the access ended mid-session: back to the state the gateway reports.
      li.remove();
      const notice = retryNode();
      notice.querySelector("span")!.textContent = error instanceof Error ? error.message : "Tu acceso ya no está activo.";
      if (activeId === thread.id) list.append(notice);
      void refreshAccess();
    } else if (displayModel().tier === "extra" && (status === 503 || status === 504) && activeId === thread.id) {
      // An on-demand GPU (Cloud Run) answers 503/504 while it starts. The gateway charges nothing for it.
      li.remove();
      const notice = retryNode();
      notice.querySelector("span")!.textContent = displayModel().name +
        " se está encendiendo en su GPU bajo demanda; el primer arranque puede tardar varios minutos. Este intento no se cobró. Reintenta en un momento.";
      list.append(notice);
    } else if ((error as { code?: string }).code === "gpu_warming_up" && activeId === thread.id) {
      li.remove();
      showGpuWait();
    } else if (["gpu_busy", "gpu_full"].includes((error as { code?: string }).code ?? "") && activeId === thread.id) {
      li.remove();
      const notice = retryNode();
      notice.querySelector("span")!.textContent = (error as Error).message;
      const alternative = alternativeModel();
      if (alternative) notice.append(alternativeButton(alternative, () => notice.remove()));
      list.append(notice);
    } else {
      li.remove();
      if (activeId === thread.id) {
        const notice = retryNode();
        notice.querySelector("span")!.textContent = controller.signal.aborted ? "Detuviste la respuesta." :
          error instanceof Error ? error.message : "No pudimos responder.";
        list.append(notice);
      }
    }
    void refreshBalance();
  } finally {
    if (busy === controller) busy = undefined;
    activeStreamId = undefined;
    delete $("open-wallet").dataset.live;
    setBusy(false);
    scrollDown();
  }
}

function nearBottom() {
  return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 120;
}

function setBusy(on: boolean) {
  sendButton.innerHTML = icons[on ? "stop" : "send"] + `<span class="send-label">${on ? "Detener" : "Enviar"}</span>`;
  sendButton.setAttribute("aria-label", on ? "Detener respuesta" : "Enviar");
  sendButton.dataset.busy = String(on);
}

function showPayment(charge: import("@refillmx/shared").Charge | null) {
  const li = document.createElement("li");
  li.className = "msg pay";
  const threadId = activeId;
  let retried = false;
  const card = paymentCard({
    charge, allowCent, peso, allowCodi: rechargeEnabled(), waitGpu: onOwnGpu(),
    topupPricing: serverAccess?.topup_pricing,
    title: Number(snapshot?.balance_mxn ?? 0) > 0 ? "Tu saldo no alcanza para este mensaje" : "Se te acabó el saldo",
    text: rechargeEnabled()
      ? "Recarga con CoDi desde la app de tu banco. En cuanto llegue tu pago y la GPU esté lista, sigo con tu mensaje solito."
      : "Canjea un voucher con saldo para seguir. En cuanto se acredite y la GPU esté lista, sigo con tu mensaje solito.",
    readyText: "Sigo con tu mensaje.",
    onPaid: (balanceMxn) => {
      setBalance(balanceMxn);
      toast("Saldo acreditado · " + peso(balanceMxn) + " MXN");
      void refreshAccess();
    },
    onReady: () => {
      if (pendingPayment === card) pendingPayment = undefined;
      if (retried) return;
      retried = true;
      if (activeId === threadId) setTimeout(() => void respond(), 500);
    },
  });
  pendingPayment = card;
  li.append(card.el);
  list.append(li);
  replayEnter(li, "y");
  scrollDown();
  void refreshBalance();
}

/** The always-on second model, when this message can go to it: it reads text only, so not with images in the chat. */
function alternativeModel(): Model | undefined {
  const pro = catalog.find((m) => m.tier === "pro");
  if (!pro || currentModel()?.id === pro.id) return undefined;
  if (active()?.messages.some((m) => m.role === "user" && m.images?.length)) return undefined;
  return pro;
}

function useModel(model: Model) {
  if (!model.available) return;
  selectedId = model.id;
  const fallback = catalog.find((m) => m.isDefault) ?? catalog[0];
  try { localStorage.setItem(PRO_STORE, model.id === fallback?.id ? "" : model.id); } catch { /* private mode */ }
  updateModelPill();
  void pollGpu();
  applyAccess();
  updateEstimate();
  renderWalletMain();
}

function alternativeButton(model: Model, done: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost-btn md-ripple";
  button.textContent = "Usar " + model.name;
  button.addEventListener("click", () => {
    done();
    useModel(model);
    void respond();
  });
  return button;
}

function showGpuWait() {
  void pollGpu();
  const li = document.createElement("li");
  li.className = "msg pay";
  const threadId = activeId;
  let retried = false;
  const alternative = alternativeModel();
  const card = gpuCard(() => {
    if (pendingPayment === card) pendingPayment = undefined;
    if (retried) return;
    retried = true;
    if (activeId === threadId) setTimeout(() => void respond(), 500);
  }, alternative ? {
    name: alternative.name,
    use: () => {
      if (pendingPayment === card) pendingPayment = undefined;
      retried = true;
      li.remove();
      useModel(alternative);
      if (activeId === threadId) void respond();
    },
  } : undefined);
  pendingPayment = card;
  li.append(card.el);
  list.append(li);
  replayEnter(li, "y");
  scrollDown();
}

/* ─── Status bar: the last message's HTTP code, tokens and cost ───────────── */
function setStatus(code: string, detail: string, tone: "ok" | "pay" | "warn" | "err" | "busy" | "idle") {
  const bar = $("status-bar");
  bar.dataset.tone = tone;
  bar.textContent = code ? "HTTP " + code + " · " + detail : detail;
}

/* ─── Model selector (header) ─────────────────────────────────────────────── */
function modelOption(m: Model) {
  const option = document.createElement("button");
  option.type = "button";
  option.className = "model-option md-ripple";
  option.disabled = !m.available;
  option.setAttribute("role", "option");
  const selected = displayModel().id === m.id;
  option.setAttribute("aria-selected", String(selected));
  option.dataset.model = m.tier;
  const ownGpu = m.tier === "normal";
  const state = !m.available ? "stuck" : ownGpu ? gpu?.status.state ?? "unknown" : m.tier === "extra" ? "unknown" : "ready";
  const head = document.createElement("span");
  head.className = "model-option-head";
  head.innerHTML = `<span class="model-dot" data-gpu="${state}" aria-hidden="true"></span>`;
  const name = document.createElement("strong");
  name.textContent = m.name;
  head.append(name);
  if (m.detail) {
    const detail = document.createElement("span");
    detail.className = "font-digits model-option-detail";
    detail.textContent = m.detail;
    head.append(detail);
  }
  if (selected) {
    const mark = document.createElement("span");
    mark.className = "model-option-check";
    mark.setAttribute("aria-hidden", "true");
    mark.innerHTML = icons.check;
    head.append(mark);
  }
  const where = document.createElement("span");
  where.className = "model-option-where";
  where.textContent = !m.available
    ? "No disponible por ahora. Puedes seguir explorando el chat."
    : ownGpu
      ? "GPU propia en AWS · " + (onOwnGpu() && isAuthorized(access) ? gpuWords(state) : "se enciende con una cuenta activa")
      : m.tier === "extra"
        ? "GPU propia en " + (m.servedOn ?? "Google Cloud") + " · se enciende al recibir un mensaje" + (m.textOnly ? " · solo texto" : "")
        : "Respaldo siempre listo · " + (m.servedOn ?? "Amazon Bedrock") + " · solo texto";
  option.append(head, where);
  if (m.available) {
    const facts = document.createElement("span");
    facts.className = "model-option-where font-digits";
    facts.textContent = "~$" + costOf(m, 500, Math.min(depth, m.maxOutput)).toFixed(2) + " por mensaje"
      + (m.contextLength ? " · contexto de " + m.contextLength.toLocaleString("es-MX") + " tokens" : "");
    option.append(facts);
  }
  option.addEventListener("click", () => {
    if (!m.available) return;
    useModel(m);
    closeModelMenu();
    modelButton.focus();
  });
  return option;
}

function renderModelMenu() {
  modelMenu.replaceChildren(...catalog.map(modelOption));
}

function closeModelMenu() {
  modelMenu.hidden = true;
  modelButton.setAttribute("aria-expanded", "false");
}

modelButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (!catalog.length) return void toast("No pudimos leer los modelos del chat. Intenta de nuevo en un momento.", "error");
  const open = modelMenu.hidden;
  closeGpuPanel();
  renderModelMenu();
  modelMenu.hidden = !open;
  modelButton.setAttribute("aria-expanded", String(open));
  if (open) modelMenu.querySelector<HTMLButtonElement>("[aria-selected=true]")?.focus();
});
modelMenu.addEventListener("keydown", (event) => {
  const options = [...modelMenu.querySelectorAll<HTMLButtonElement>(".model-option")];
  const at = options.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    options[(at + (event.key === "ArrowDown" ? 1 : options.length - 1)) % options.length]?.focus();
  } else if (event.key === "Escape") {
    closeModelMenu();
    modelButton.focus();
  }
});

/* ─── GPU status (header pill + detail panel) ─────────────────────────────── */
const GPU_REASONS: Record<NonNullable<GpuStatus["reason"]>, string> = {
  aws_capacity: "AWS no tiene GPUs libres de este tipo ahora mismo.",
  aws_permission: "El servidor no tiene permiso para prender la GPU.",
  aws_error: "AWS rechazó el arranque de la máquina.",
  machine_not_starting: "Se pidió prenderla, pero la máquina sigue apagada.",
  machine_slow: "La máquina lleva demasiado tiempo arrancando.",
  model_slow: "La máquina está prendida, pero el modelo no termina de cargar.",
};

const mmss = (seconds: number) => Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");

/** Seconds in the current state, counted from the server's own clock. */
function gpuElapsed() {
  if (!gpu?.status.since) return undefined;
  const server = Date.parse(gpu.status.checked_at) - Date.parse(gpu.status.since);
  return Math.max(0, (server + Date.now() - gpu.receivedAt) / 1000);
}

function gpuWords(state: GpuStatus["state"]) {
  const elapsed = gpuElapsed();
  const clock = elapsed !== undefined ? " " + mmss(elapsed) : "";
  switch (state) {
    case "ready": return "lista";
    case "off": return "apagada";
    case "starting": return "prendiendo" + clock;
    case "loading": return "cargando modelo" + clock;
    case "stuck": return "no arranca";
    case "stopping": return "apagándose";
    default: return "sin datos";
  }
}

/** GPU pill for a model that does not run on the gateway's own GPU, or for a visitor: fixed text, no network. */
function paintStaticGpuPill() {
  const m = displayModel();
  const label = !m.available ? "No disponible" : m.tier === "pro" ? "Siempre lista" : m.tier === "extra" ? "GPU bajo demanda" : "GPU";
  gpuPill.dataset.state = !m.available ? "stuck" : m.tier === "pro" ? "ready" : "unknown";
  $("gpu-label").textContent = label;
  gpuPill.title = label + " · toca para ver el detalle";
  $("model-dot").dataset.gpu = gpuPill.dataset.state;
  if (!gpuPanel.hidden) renderGpuPanel();
}

const GPU_DOT_COUNT = 16;

function buildGpuDotBar(filled: number, tone: "ready" | "wait" | "fail" = "ready") {
  const bar = document.createElement("div");
  bar.className = "gpu-dot-bar";
  bar.dataset.tone = tone;
  bar.setAttribute("aria-hidden", "true");
  const clamped = Math.max(0, Math.min(GPU_DOT_COUNT, Math.round(filled)));
  for (let i = 0; i < GPU_DOT_COUNT; i++) {
    const dot = document.createElement("span");
    if (i < clamped) dot.className = "on";
    bar.append(dot);
  }
  return bar;
}

function updateGpuDotBar(bar: HTMLElement | null, filled: number) {
  if (!bar) return;
  const clamped = Math.max(0, Math.min(GPU_DOT_COUNT, Math.round(filled)));
  const dots = bar.children;
  for (let i = 0; i < dots.length; i++) {
    dots[i]!.classList.toggle("on", i < clamped);
  }
}

function paintGpuPill() {
  if (!onOwnGpu() || !isAuthorized(access)) return paintStaticGpuPill();
  const state = gpu?.status.state ?? "unknown";
  gpuPill.dataset.state = state;
  $("gpu-label").textContent = "GPU " + gpuWords(state);
  gpuPill.title = "GPU " + gpuWords(state) + " · toca para ver el detalle";
  $("model-dot").dataset.gpu = displayModel().tier === "pro" ? "ready" : displayModel().tier === "extra" ? "unknown" : state;
  if (gpuPanel.hidden) return;
  // Same state: only the clock and the dot-bar move, so a focused button in the panel keeps its focus.
  if (gpuPanel.dataset.state !== state) return renderGpuPanel();
  const elapsed = gpuElapsed();
  const time = gpuPanel.querySelector(".gpu-panel-time");
  if (time && elapsed !== undefined && gpu) {
    time.textContent = "Lleva " + mmss(elapsed) + " · lo normal es ~" + mmss(gpu.status.normal_seconds);
    const ratio = Math.min(0.96, Math.max(0.06, elapsed / gpu.status.normal_seconds));
    updateGpuDotBar(gpuPanel.querySelector<HTMLElement>(".gpu-dot-bar"), ratio * GPU_DOT_COUNT);
  }
  const title = gpuPanel.querySelector(".gpu-panel-title");
  if (title) title.textContent = "GPU propia (Qwen3.6 en AWS): " + gpuWords(state);
}

function gpuStep(label: string, state: "done" | "wait" | "todo" | "fail", note: string) {
  const li = document.createElement("li");
  li.className = "gpu-step";
  li.dataset.step = state;
  const mark = document.createElement("span");
  mark.className = "gpu-step-mark font-digits";
  mark.textContent = state === "done" ? "✓" : state === "fail" ? "✗" : state === "wait" ? "…" : "·";
  const text = document.createElement("span");
  text.textContent = label;
  const small = document.createElement("small");
  small.className = "font-digits";
  small.textContent = note;
  li.append(mark, text, small);
  return li;
}

/** What runs the chat's model, without asking it: an on-demand GPU is never probed from here (a probe could start it). */
function renderStaticGpuPanel() {
  const m = displayModel();
  gpuPanel.dataset.state = "static";
  const title = document.createElement("p");
  title.className = "gpu-panel-title";
  title.textContent = m.name + (m.detail ? " · " + m.detail : "");
  const note = document.createElement("p");
  note.className = "gpu-panel-note";
  note.textContent = !m.available
    ? "Este modelo no está disponible por ahora. Puedes seguir explorando el chat; no se envía ni se cobra nada."
    : m.tier === "extra"
      ? "Corre en una GPU propia" + (m.servedOn ? " (" + m.servedOn + ")" : "") + " que se enciende al recibir un mensaje de una cuenta con acceso y se apaga sola cuando nadie la usa. El primer arranque puede tardar varios minutos."
      : m.tier === "pro"
        ? "Corre en un servicio administrado que siempre está listo."
        : "Corre en la GPU propia de Clabe402 en AWS. Su estado en vivo aparece cuando tu acceso está activo.";
  const dots = buildGpuDotBar(!m.available ? 4 : m.tier === "pro" ? 16 : 6, !m.available ? "fail" : m.tier === "pro" ? "ready" : "wait");
  gpuPanel.replaceChildren(title, dots, note);
}

function renderGpuPanel() {
  if (!onOwnGpu() || !isAuthorized(access)) return renderStaticGpuPanel();
  const status = gpu?.status;
  const state = status?.state ?? "unknown";
  const elapsed = gpuElapsed();
  gpuPanel.dataset.state = state;
  const machineFailed = state === "stuck" && status?.reason !== "model_slow";
  const title = document.createElement("p");
  title.className = "gpu-panel-title";
  title.textContent = "GPU propia (Qwen3.6 en AWS): " + gpuWords(state);
  const steps = document.createElement("ol");
  steps.className = "gpu-steps";
  steps.append(
    gpuStep("Máquina en AWS",
      state === "ready" || state === "loading" || status?.reason === "model_slow" ? "done"
        : machineFailed ? "fail" : state === "starting" ? "wait" : "todo",
      state === "off" ? "apagada" : state === "stopping" ? "apagándose" : state === "starting" ? "prendiendo" : machineFailed ? "no arrancó" : state === "unknown" ? "?" : "prendida"),
    gpuStep("Modelo cargado en la GPU",
      state === "ready" ? "done" : state === "loading" ? "wait" : status?.reason === "model_slow" ? "fail" : "todo",
      state === "ready" ? "listo" : state === "loading" ? "cargando" : status?.reason === "model_slow" ? "no termina" : "—"),
    gpuStep("Lista para responder", state === "ready" ? "done" : "todo", state === "ready" ? "sí" : "aún no"),
  );
  const nodes: HTMLElement[] = [title, steps];
  if ((state === "starting" || state === "loading") && elapsed !== undefined && status) {
    const time = document.createElement("p");
    time.className = "gpu-panel-time font-digits";
    time.textContent = "Lleva " + mmss(elapsed) + " · lo normal es ~" + mmss(status.normal_seconds);
    const ratio = Math.min(0.96, Math.max(0.06, elapsed / status.normal_seconds));
    nodes.push(time, buildGpuDotBar(ratio * GPU_DOT_COUNT, "wait"));
  } else {
    const filled = state === "ready" ? 16 : state === "stuck" ? 4 : 0;
    const tone = state === "ready" ? "ready" : state === "stuck" ? "fail" : "wait";
    nodes.push(buildGpuDotBar(filled, tone));
  }
  const note = document.createElement("p");
  note.className = "gpu-panel-note";
  note.textContent = state === "stuck" ? GPU_REASONS[status?.reason ?? "aws_error"]
    : state === "off" ? "Se prende sola cuando escribes y tienes saldo. Tarda unos 2 minutos y medio."
    : state === "stopping" ? "Se apaga sola cuando nadie la usa. Si escribes, se vuelve a prender."
    : state === "ready" ? "Responde al momento."
    : state === "unknown" ? "No pudimos leer el estado de la GPU. Puedes escribir de todos modos."
    : "Puedes escribir: tu mensaje sale en cuanto esté lista.";
  nodes.push(note);
  const actions = document.createElement("div");
  actions.className = "gpu-panel-actions";
  const pro = catalog.find((m) => m.tier === "pro");
  if (pro && state !== "ready" && displayModel().id !== pro.id) {
    const use = document.createElement("button");
    use.type = "button";
    use.className = "btn-platinum md-ripple-dark";
    use.textContent = "Responder con " + pro.name;
    use.addEventListener("click", () => {
      useModel(pro);
      closeGpuPanel();
      toast(pro.name + " responde mientras la GPU se prende.");
    });
    actions.append(use);
  }
  if (state === "stuck") {
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "btn-ghost md-ripple";
    retry.textContent = "Reintentar";
    retry.addEventListener("click", () => void retryGpu(retry));
    actions.append(retry);
  }
  if (actions.childElementCount) nodes.push(actions);
  gpuPanel.replaceChildren(...nodes);
}

async function retryGpu(button: HTMLButtonElement) {
  if (!isAuthorized(access)) return void openModal("access");
  button.disabled = true;
  try {
    const result = await warmup();
    toast(result.needs_balance ? "Necesitas saldo para prender la GPU." : "Pedí prender la GPU otra vez.");
  } catch (error) {
    toast(error instanceof Error ? error.message : "No se pudo pedir el arranque.");
  } finally {
    button.disabled = false;
    void pollGpu();
  }
}

function closeGpuPanel() {
  gpuPanel.hidden = true;
  gpuPill.setAttribute("aria-expanded", "false");
}

gpuPill.addEventListener("click", (event) => {
  event.stopPropagation();
  const open = gpuPanel.hidden;
  closeModelMenu();
  if (open) renderGpuPanel();
  gpuPanel.hidden = !open;
  gpuPill.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (event) => {
  const target = event.target as Node;
  if (!modelMenu.hidden && !modelMenu.contains(target)) closeModelMenu();
  if (!gpuPanel.hidden && !gpuPanel.contains(target)) closeGpuPanel();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !gpuPanel.hidden) {
    closeGpuPanel();
    gpuPill.focus();
  }
});

let gpuTimer: ReturnType<typeof setTimeout> | undefined;
let gpuTick: ReturnType<typeof setInterval> | undefined;
/** Reads /v1/gpu/status: every 5 s while it is starting, every 30 s otherwise, and not while the tab is hidden. */
async function pollGpu() {
  clearTimeout(gpuTimer);
  // Only a valid access on a model of the gateway's own GPU reads its status. A visitor, or a model on an on-demand
  // GPU (Cloud Run), never polls: opening the chat must not touch any GPU.
  if (!onOwnGpu() || !isAuthorized(access)) {
    clearInterval(gpuTick);
    gpu = undefined;
    paintGpuPill();
    return;
  }
  if (document.hidden) return;
  try {
    gpu = { status: await gpuStatus(), receivedAt: Date.now() };
  } catch {
    gpu = gpu && Date.now() - gpu.receivedAt < 90_000 ? gpu : undefined;
  }
  const moving = gpu?.status.state === "starting" || gpu?.status.state === "loading" || gpu?.status.state === "stopping";
  clearInterval(gpuTick);
  if (moving) gpuTick = setInterval(paintGpuPill, 1000);
  paintGpuPill();
  if (modelMenu.hidden) renderModelMenu();
  gpuTimer = setTimeout(() => void pollGpu(), moving || gpu?.status.state === "stuck" ? 5_000 : 30_000);
}
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void pollGpu();
});

/* ─── Composer: depth selector & live estimate ────────────────────────────── */

/* ─── Image attachments: pick, paste or drop; downscaled to ≤1024px JPEG ──── */
function renderAttachments() {
  const wrap = $("attachments");
  wrap.replaceChildren();
  wrap.hidden = pendingImages.length === 0;
  pendingImages.forEach((url, index) => {
    const thumb = document.createElement("div");
    thumb.className = "attach-thumb";
    const img = document.createElement("img");
    img.src = url;
    img.alt = "Imagen adjunta " + (index + 1);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "attach-remove";
    remove.setAttribute("aria-label", "Quitar imagen " + (index + 1));
    remove.innerHTML = icons.x;
    remove.addEventListener("click", () => {
      pendingImages = pendingImages.filter((_, i) => i !== index);
      renderAttachments();
      updateEstimate();
    });
    thumb.append(img, remove);
    wrap.append(thumb);
  });
}

/** Re-encodes through canvas: caps size (base64 inflates ~33%) and strips EXIF/location metadata. */
async function fileToDataUrl(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("No pudimos leer esa imagen. Prueba con JPG o PNG."));
      el.src = url;
    });
    const scale = Math.min(1, IMAGE_MAX_PX / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No pudimos procesar esa imagen.");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addImageFiles(files: FileList | File[]) {
  const incoming = [...files].filter((f) => f.type.startsWith("image/"));
  if (!incoming.length) return;
  if (pendingImages.length + incoming.length > MAX_IMAGES) {
    toast("Máximo " + MAX_IMAGES + " imágenes por mensaje", "error");
    incoming.splice(MAX_IMAGES - pendingImages.length);
  }
  for (const file of incoming) {
    try {
      pendingImages.push(await fileToDataUrl(file));
    } catch (error) {
      toast(error instanceof Error ? error.message : "No pudimos leer esa imagen.", "error");
    }
  }
  renderAttachments();
  updateEstimate();
  input.focus();
}

const fileInput = $<HTMLInputElement>("image-input");
$("attach").addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", async () => {
  await addImageFiles(fileInput.files ?? []);
  fileInput.value = "";
});
input.addEventListener("paste", (event) => {
  const files = event.clipboardData?.files;
  if (files?.length) void addImageFiles(files);
});
form.addEventListener("dragover", (event) => event.preventDefault());
form.addEventListener("drop", (event) => {
  event.preventDefault();
  if (event.dataTransfer?.files.length) void addImageFiles(event.dataTransfer.files);
});

function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
}
input.addEventListener("input", () => { autosize(); updateEstimate(); });
input.addEventListener("keydown", (event) => {
  const touch = matchMedia("(pointer: coarse)").matches;
  if (event.key === "Enter" && !event.shiftKey && !touch && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return stopBusy();
  const text = input.value;
  if (!text.trim() && !pendingImages.length) return input.focus();
  // Known in advance: without access the message is not sent. The draft stays in the composer.
  if (!canSend(access)) return void blockedSend();
  if (!displayModel().available) return void blockedSend();
  input.value = "";
  saveDraft();
  autosize();
  updateEstimate();
  void submit(text);
});

function saveDraft() {
  try {
    if (input.value) localStorage.setItem(DRAFT_STORE, input.value.slice(0, 12_000));
    else localStorage.removeItem(DRAFT_STORE);
  } catch { /* private mode */ }
}
input.addEventListener("input", saveDraft);

/** A send that cannot happen yet: explain why without sending anything, and keep what was written. */
function blockedSend() {
  if (access === "UNAVAILABLE" || (canSend(access) && !displayModel().available)) {
    toast(displayModel().name + " no está disponible por ahora. Tu mensaje sigue aquí.", "error");
    return;
  }
  openModal("access");
}

const depthButtons = [...document.querySelectorAll<HTMLButtonElement>("[data-depth]")];
const depthPill = document.getElementById("depth-pill");
function positionDepthPill(animate = true) {
  if (!depthPill) return;
  const activeButton = depthButtons.find((b) => Number(b.dataset.depth) === depth) ?? null;
  positionSlidingPill(depthPill, activeButton, animate && !prefersReducedMotion());
}
function paintDepths() {
  for (const b of depthButtons) b.setAttribute("aria-pressed", String(Number(b.dataset.depth) === depth));
  positionDepthPill();
}
/* The pill follows <main>'s real width while the side sheets open/close:
 * instant reposition (no trailing transition) during resizes. */
{
  const mainEl = document.querySelector<HTMLElement>(".main");
  if (mainEl && "ResizeObserver" in window) {
    const pillObserver = new ResizeObserver(() => positionDepthPill(false));
    pillObserver.observe(mainEl);
    depthPill?.parentElement && pillObserver.observe(depthPill.parentElement);
  }
}
for (const b of depthButtons) {
  b.addEventListener("click", () => {
    depth = Number(b.dataset.depth) || 4096;
    localStorage.setItem(DEPTH_STORE, String(depth));
    paintDepths();
    updateEstimate();
  });
}
paintDepths();

function updateEstimate() {
  const m = displayModel();
  const estIn = (input.value.trim() ? Math.max(1, Math.ceil(input.value.trim().length / 4)) : 0) + pendingImages.length * 1024;
  const maxOut = Math.min(depth, m.maxOutput || depth);
  const estCost = (estIn * m.input + maxOut * m.output) / 1_000_000;
  $("estimate").textContent = estIn
    ? `~${(estIn + maxOut).toLocaleString("es-MX")} tok · ~$${estCost.toFixed(4)} MXN`
    : `Est. ~$${estCost.toFixed(4)} MXN`;
  updateContextMeter(m);
  updateWebToggle();
}

/** Web toggle state for the current model: disabled when the model has web access off (T7). */
function updateWebToggle() {
  const toggle = $<HTMLButtonElement>("web-toggle");
  const off = (displayModel().serverTools ?? "loop") === "off";
  toggle.disabled = off;
  toggle.dataset.mode = displayModel().serverTools ?? "loop";
  toggle.setAttribute("aria-pressed", String(webOn && !off));
  toggle.title = off ? "Este modelo no busca en la web" : "Buscar en la web";
}
$("web-toggle").addEventListener("click", () => {
  webOn = !webOn;
  try { localStorage.setItem(WEB_STORE, webOn ? "1" : "0"); } catch { /* private mode */ }
  updateWebToggle();
});

/** Discrete 5-dot context meter + percentage against the model's context_length (T11). */
function updateContextMeter(m: Model) {
  const meter = $("context-meter");
  if (!m.contextLength) {
    meter.hidden = true;
    return;
  }
  const thread = active();
  const last = thread ? [...thread.messages].reverse().find((msg) => msg.role === "assistant" && msg.inTokens !== undefined) : undefined;
  const base = last?.inTokens ?? (last ? 0 : Math.ceil((SYSTEM_PROMPT.length + input.value.length) / 4));
  const tokens = estimateContextTokens(base, last ? input.value : "", pendingImages.length);
  const pct = Math.min(999, Math.round((tokens / m.contextLength) * 100));
  const filledCount = pct <= 0 ? 0 : Math.max(1, Math.min(5, Math.round((pct / 100) * 5)));
  const dots = document.createElement("span");
  dots.className = "meter-dots";
  dots.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 5; i++) {
    const dot = document.createElement("span");
    if (i < filledCount) dot.className = "filled";
    dots.append(dot);
  }
  const pctEl = document.createElement("span");
  pctEl.textContent = pct + "%";
  meter.hidden = false;
  meter.title = "Uso de ventana de contexto: " + pct + "%";
  meter.replaceChildren(dots, pctEl);
  meter.dataset.warn = String(pct >= 80);
}

/* ─── Balance and the "Tu saldo" rail ─────────────────────────────────────── */
/* Quick top-up tiers: the gateway only accepts $10/$20/$50 CoDi charges
 * (shared `fundAmount`), so the wallet selector offers exactly those. */
const TOPUP_TIERS = [10, 20, 50] as const;
let walletTopup: (typeof TOPUP_TIERS)[number] = 20;
let displayedBalance: number | undefined;
let cancelBalanceTween: (() => void) | undefined;
let balancePulseUntil = 0;

function paintBalance(value: number) {
  displayedBalance = value;
  $("balance-pill").textContent = peso(value);
  const heroValue = document.querySelector(".balance-amount-value");
  if (heroValue) heroValue.textContent = peso(value);
}

function pulseBalanceHero() {
  balancePulseUntil = Date.now() + 560;
  const hero = document.querySelector<HTMLElement>(".balance-amount");
  if (!hero) return;
  hero.classList.remove("md-balance-pulse");
  void hero.offsetWidth;
  hero.classList.add("md-balance-pulse");
}

function setBalance(value: string) {
  const target = Number(value);
  // Red "no balance" only for a real account; a visitor's $0.00 is just no access yet, not a warning.
  $("open-wallet").dataset.empty = String(target < 0.01 && isAuthorized(access));
  if (snapshot) snapshot = { ...snapshot, balance_mxn: value };
  const from = displayedBalance;
  cancelBalanceTween?.();
  if (from === undefined || !Number.isFinite(target) || from === target) {
    cancelBalanceTween = undefined;
    paintBalance(target);
  } else {
    cancelBalanceTween = tweenNumber(from, target, 480, paintBalance);
    pulseBalanceHero();
  }
  gift?.refreshBalance();
}

async function refreshBalance() {
  if (!account.key || !isAuthorized(access)) {
    snapshot = undefined;
    setBalance("0");
    return;
  }
  try {
    snapshot = await balance();
    setBalance(snapshot.balance_mxn);
    void syncThreads(snapshot.handle);
    if (isOpen("wallet")) renderWalletMain();
  } catch (error) {
    // 401: the key was revoked or its account paused. It stays saved (an admin can lift a pause), but the chat
    // goes back to exploration and shows no balance for it.
    if ((error as { status?: number }).status === 401) await refreshAccess();
  }
}

let accessPoll: ReturnType<typeof setTimeout> | undefined;
/**
 * Asks the gateway what the saved key may do (GET /v1/account/access) and repaints the page for that state. Never
 * trusts what the browser remembers: a key, a cached balance or a "Redimido" from before the admin's cutoff
 * counts only if the gateway accepts it now. The key is not deleted on 401.
 */
async function refreshAccess() {
  clearTimeout(accessPoll);
  if (!account.key) serverAccess = null;
  else {
    try {
      serverAccess = await accessState();
    } catch (error) {
      const status = (error as { status?: number }).status;
      // Without an answer (offline, 5xx) an earlier valid state stays; a definite refusal drops it.
      if (status === 401 || status === 403) serverAccess = null;
    }
  }
  applyAccess();
  if (isAuthorized(access)) await refreshBalance();
  else {
    void syncThreads(null);
    snapshot = undefined;
    today = undefined;
    setBalance("0");
  }
  // A $0.01 CoDi payment still waiting for its webhook: look again every 5 s while the tab is open.
  if (serverAccess?.state === "pending") accessPoll = setTimeout(() => { if (!document.hidden) void refreshAccess(); }, 5_000);
}

/** Repaints everything that depends on the access state. */
function applyAccess() {
  const before = access;
  access = resolveAccess({ server: serverAccess, redeeming, modelAvailable: catalog.length ? displayModel().available : undefined });
  app.dataset.access = access.toLowerCase();
  const chip = $("explore-chip");
  chip.hidden = !(isExploring(access) || access === "EXPIRED");
  $("explore-label").textContent = access === "EXPIRED" ? "Acceso vencido" : access === "ACTIVATING" ? "Activando acceso" : "Modo exploración";
  renderHome();
  updateModelPill();
  if (before !== access) void pollGpu();
  // Never rebuild the wallet (and its email form) under an email-code submit in flight.
  if ((isOpen("wallet") || pinned("wallet")) && !emailRequestInFlight) renderWalletMain();
}

/** Home copy: a visitor gets "Explora Clabe402"; active users get "¿En qué trabajamos hoy?". */
function renderHome() {
  const exploring = !isAuthorized(access);
  const greetingEl = $("greeting");
  const nextText = exploring ? "Explora Clabe402" : "¿En qué trabajamos hoy?";
  const changed = greetingEl.textContent !== nextText;
  greetingEl.textContent = nextText;
  if (changed && !home.hidden) requestAnimationFrame(() => greetingParticles.replay());
  const round = $("home-round");
  round.hidden = !(exploring && roundOver);
}

function afterSpend() {
  return isOpen("wallet") ? refreshWallet() : refreshBalance();
}

async function refreshWallet() {
  await refreshBalance();
  today = account.key && isAuthorized(access) ? await usageToday().catch(() => undefined) : undefined;
  renderWalletMain();
}

function messagesLeft(balanceMxn: number) {
  const model = currentModel() ?? catalog[0];
  const avg = snapshot?.usage_stats && snapshot.usage_stats.samples >= 3 ? Number(snapshot.usage_stats.avg_cost_mxn) : 0;
  const typical = model ? (2000 * model.input + 500 * model.output) / 1_000_000 : 0;
  const perMessage = avg > 0 && model?.tier === "normal" ? avg : typical;
  return perMessage > 0 ? Math.floor(balanceMxn / perMessage) : undefined;
}

/**
 * True while an email-code request or verification is in flight. Automatic re-renders (the access
 * round loading, an access refresh) must not rebuild the email form underneath it: that erased the
 * typed email and left the in-flight submit updating detached nodes, so the 6-digit code field
 * never appeared ("le doy enviar un código, se borra y no sale el código").
 */
let emailRequestInFlight = false;

/** What a rebuilt email form must survive with: the typed email, the step and whatever was typed/shown. */
type EmailFormState = { email: string; code: string; step: "email" | "code"; status: string; error: string };

function captureEmailFormState(prefix: string): EmailFormState | undefined {
  const formEl = document.getElementById(prefix + "-email-form");
  if (!formEl) return undefined;
  const codeField = document.getElementById(prefix + "-email-code") as HTMLInputElement | null;
  return {
    email: (document.getElementById(prefix + "-email") as HTMLInputElement | null)?.value ?? "",
    code: codeField?.value ?? "",
    step: codeField && !codeField.hidden ? "code" : "email",
    status: formEl.querySelector<HTMLElement>(".status")?.textContent ?? "",
    error: formEl.querySelector<HTMLElement>(".error")?.textContent ?? "",
  };
}

/**
 * "Entra con tu correo": email -> 6-digit code -> this browser keeps the account's key. A new account starts at
 * $0.00 (it tops up with CoDi like any other); the key only opens the platform, never the admin panel.
 */
function emailActivationForm(prefix = "access", saved?: EmailFormState) {
  const emailId = prefix + "-email";
  const codeId = prefix + "-email-code";
  const formEl = document.createElement("form");
  formEl.id = prefix + "-email-form";
  formEl.className = "voucher-form stacked email-login";
  formEl.noValidate = true;
  formEl.innerHTML = `<label for="${emailId}">Entra con tu correo</label>
    <input id="${emailId}" type="email" autocomplete="email" maxlength="254" placeholder="tu@correo.com" spellcheck="false">
    <label for="${codeId}" hidden>Código de 6 dígitos</label>
    <input id="${codeId}" class="font-digits" type="text" inputmode="numeric" maxlength="6" autocomplete="one-time-code"
      placeholder="Código de 6 dígitos" hidden>
    <button class="btn-platinum md-ripple-dark" type="submit">Enviarme un código</button>
    <p class="status" role="status"></p><p class="error" role="alert"></p>`;
  const [emailField, codeField] = formEl.querySelectorAll<HTMLInputElement>("input");
  const codeLabel = formEl.querySelectorAll<HTMLLabelElement>("label")[1]!;
  const button = formEl.querySelector("button")!;
  const status = formEl.querySelector<HTMLElement>(".status")!;
  const error = formEl.querySelector<HTMLElement>(".error")!;
  // The step is read from the DOM, not a closure: a form rebuilt mid-flow (round load, access refresh)
  // restores its step into the new nodes, and its next submit must continue where the old one left off.
  const currentStep = (): "email" | "code" => (codeField!.hidden ? "email" : "code");
  // If this form was rebuilt while a submit was in flight, the live replacement is what the result
  // must land on (the closure nodes may already be detached).
  const live = () => {
    const liveForm = document.getElementById(prefix + "-email-form") as HTMLFormElement | null;
    const root = liveForm ?? formEl;
    return {
      email: root.querySelector<HTMLInputElement>("#" + emailId) ?? emailField!,
      code: root.querySelector<HTMLInputElement>("#" + codeId) ?? codeField!,
      buttonEl: root.querySelector<HTMLButtonElement>("button") ?? button,
      statusEl: root.querySelector<HTMLElement>(".status") ?? status,
      errorEl: root.querySelector<HTMLElement>(".error") ?? error,
    };
  };
  if (saved) {
    emailField!.value = saved.email;
    codeField!.value = saved.code;
    status.textContent = saved.status;
    error.textContent = saved.error;
    if (saved.step === "code") {
      emailField!.readOnly = true;
      codeField!.hidden = false;
      codeLabel.hidden = false;
      button.textContent = "Entrar";
    }
  }
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (button.disabled) return;
    error.textContent = "";
    const email = emailField!.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      error.textContent = "Escribe un correo válido.";
      return emailField!.focus();
    }
    emailRequestInFlight = true;
    button.disabled = true;
    try {
      if (currentStep() === "email") {
        const sent = await requestEmailCode(email);
        const target = live();
        target.email.readOnly = true;
        target.code.hidden = false;
        (target.code.closest("form")?.querySelectorAll<HTMLLabelElement>("label")[1] ?? codeLabel).hidden = false;
        target.buttonEl.textContent = "Entrar";
        target.statusEl.textContent = "Te mandamos un código a " + sent.email_masked + ". Vence en " + sent.expires_in_minutes + " minutos.";
        target.code.focus();
        return;
      }
      const code = codeField!.value.trim();
      if (!/^\d{6}$/.test(code)) {
        error.textContent = "Escribe el código de 6 dígitos que llegó a tu correo.";
        return codeField!.focus();
      }
      redeeming = true;
      applyAccess();
      const result = await verifyEmailCode(email, code);
      await refreshAccess();
      if (isAuthorized(access)) {
        await refreshWallet();
        void pollGpu();
      }
      closeModal();
      toast(Number(result.balance_mxn) > 0
        ? "Entraste con tu correo. Tienes " + peso(result.balance_mxn) + " MXN disponibles."
        : "Entraste con tu correo. Tu saldo es $0.00: recarga con CoDi para empezar a conversar.");
      input.focus({ preventScroll: true });
    } catch (err) {
      live().errorEl.textContent = err instanceof Error ? err.message : "No pudimos completar la entrada.";
    } finally {
      emailRequestInFlight = false;
      redeeming = false;
      applyAccess();
      live().buttonEl.disabled = false;
    }
  });
  return formEl;
}

/** A voucher form that activates the chat in place (wallet, activation modal, voucher modal). */
function voucherActivationForm(id: string, code = "") {
  const formEl = document.createElement("form");
  formEl.className = "voucher-form stacked";
  formEl.noValidate = true;
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = "Código de voucher";
  const field = document.createElement("input");
  field.id = id;
  field.className = "font-digits";
  field.autocomplete = "off";
  field.spellcheck = false;
  field.maxLength = 40;
  field.placeholder = "Introduce tu voucher";
  field.setAttribute("autocapitalize", "characters");
  field.value = code;
  const button = document.createElement("button");
  button.className = "btn-platinum md-ripple-dark";
  button.type = "submit";
  button.textContent = "Canjear voucher";
  const error = document.createElement("p");
  error.className = "error";
  error.setAttribute("role", "alert");
  formEl.append(label, field, button, error);
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (redeeming) return; // one redemption at a time: no duplicate requests
    error.textContent = "";
    if (!field.value.trim()) {
      error.textContent = "Escribe el código de tu voucher.";
      return field.focus();
    }
    button.disabled = true;
    button.textContent = "Canjeando…";
    try {
      await activateWithVoucher(field.value);
    } catch (err) {
      error.textContent = voucherError(err);
      if ((err as { code?: string }).code === "promo_slot_taken") void loadRound();
      field.focus();
    } finally {
      button.disabled = false;
      button.textContent = "Canjear voucher";
    }
  });
  return formEl;
}

/**
 * Redeems through the real voucher route, then asks the gateway for the new access and balance. Stays on the page:
 * the draft in the composer is kept and nothing is sent until the person sends it.
 */
async function activateWithVoucher(code: string) {
  redeeming = true;
  applyAccess();
  try {
    const result = await redeemVoucher(code);
    redeeming = false;
    await refreshAccess();
    if (modalView === "access" || modalView === "voucher") closeModal();
    toast("Acceso activado. Tienes " + peso(result.balance_mxn) + " MXN disponibles.");
    if (!pinned("wallet") && isOpen("wallet")) setPanel("wallet", false, false);
    input.focus({ preventScroll: true });
    return result;
  } finally {
    redeeming = false;
    applyAccess();
  }
}

/** The wallet for someone without access: the real panel, top-ups visible but off, voucher on. */
function renderExplorationWallet(body: HTMLElement, savedEmail?: EmailFormState) {
  const hero = document.createElement("div");
  hero.className = "balance-hero";
  const label = document.createElement("p");
  label.className = "label";
  const labelText = document.createElement("span");
  labelText.textContent = "Saldo disponible";
  const chip = document.createElement("span");
  chip.className = "explore-chip explore-chip-inline";
  chip.innerHTML = icons.eye + "<span></span>";
  chip.querySelector("span")!.textContent = access === "EXPIRED" ? "Acceso vencido" : access === "ACTIVATING" ? "Activando acceso" : "Modo exploración";
  label.append(labelText, chip);
  const amount = document.createElement("p");
  amount.className = "balance-amount";
  const amountText = document.createElement("span");
  amountText.className = "balance-amount-value";
  amountText.textContent = peso(0);
  const mxn = document.createElement("span");
  mxn.className = "mxn font-digits";
  mxn.textContent = "MXN";
  amount.append(amountText, mxn);
  const topup = document.createElement("div");
  topup.className = "wallet-topup";
  topup.setAttribute("role", "group");
  topup.setAttribute("aria-label", "Montos de recarga");
  for (const tier of TOPUP_TIERS) {
    const chipButton = document.createElement("button");
    chipButton.type = "button";
    chipButton.disabled = true;
    chipButton.textContent = "$" + tier;
    chipButton.setAttribute("aria-pressed", String(tier === walletTopup));
    topup.append(chipButton);
  }
  const methods = document.createElement("div");
  methods.className = "wallet-methods";
  methods.setAttribute("role", "group");
  methods.setAttribute("aria-label", "Formas de pago");
  for (const [icon, text] of [["qr", "QR CoDi"], ["phone", "Notificación"]] as const) {
    const method = document.createElement("button");
    method.type = "button";
    method.disabled = true;
    method.innerHTML = icons[icon] + "<span></span>";
    method.querySelector("span")!.textContent = text;
    methods.append(method);
  }
  const note = document.createElement("p");
  note.className = "wallet-note";
  note.textContent = serverAccess?.state === "pending"
    ? "Estamos esperando la confirmación de tu pago de $0.01. En cuanto llegue, se activa tu acceso aquí mismo."
    : serverAccess?.state === "not_granted"
      ? "Tu pago de $0.01 llegó, pero ese acceso ya lo había ganado alguien más. Las recargas están disponibles después de activar tu acceso."
      : "Las recargas están disponibles después de activar tu acceso.";
  hero.append(label, amount, topup, methods, note);
  body.append(hero);
  if (access !== "ACTIVATING" || redeeming) {
    if (emailLogin) {
      body.append(emailActivationForm("wallet-explore", savedEmail));
      const or = document.createElement("p");
      or.className = "muted access-or";
      or.textContent = "o con un voucher";
      body.append(or);
    }
    body.append(voucherActivationForm("wallet-explore-voucher"));
  }
  const more = document.createElement("div");
  more.className = "wallet-explore-more";
  if (roundOver) {
    const over = document.createElement("p");
    over.className = "muted";
    over.textContent = "Los accesos de esta ronda ya fueron redimidos. Puedes seguir explorando Clabe402.";
    more.append(over);
  } else {
    const link = document.createElement("a");
    link.className = "link-btn";
    link.href = "/acceso";
    link.textContent = "Ver oportunidades de acceso";
    more.append(link);
  }
  const apps = document.createElement("button");
  apps.type = "button";
  apps.className = "link-btn";
  apps.textContent = "Usar Clabe402 en otra app";
  apps.addEventListener("click", () => openModal("apps"));
  more.append(apps);
  body.append(more);
}

function renderWalletMain() {
  const body = $("wallet-body");
  // Rebuilding the wallet drops whatever was typed in its email form. Keep it across the rebuild.
  const savedEmail = captureEmailFormState("wallet-explore");
  body.replaceChildren();
  if (!isAuthorized(access) || access === "EXPIRED" && !serverAccess?.can_topup) {
    renderExplorationWallet(body, savedEmail);
    appendWalletFoot(body);
    return;
  }
  const value = Number(snapshot?.balance_mxn ?? 0);
  const left = messagesLeft(value);
  const model = currentModel();

  const hero = document.createElement("div");
  hero.className = "balance-hero";
  const label = document.createElement("p");
  label.className = "label";
  const labelText = document.createElement("span");
  labelText.textContent = "Saldo disponible";
  const fee = document.createElement("span");
  fee.className = "fee font-digits";
  fee.textContent = "0% fee CoDi";
  label.append(labelText, fee);
  const amount = document.createElement("p");
  amount.className = "balance-amount" + (Date.now() < balancePulseUntil ? " md-balance-pulse" : "");
  const amountText = document.createElement("span");
  amountText.className = "balance-amount-value";
  amountText.textContent = peso(displayedBalance ?? value);
  const mxn = document.createElement("span");
  mxn.className = "mxn font-digits";
  mxn.textContent = "MXN";
  amount.append(amountText, mxn);
  const equiv = document.createElement("p");
  equiv.className = "equiv";
  const equivLabel = document.createElement("span");
  equivLabel.textContent = "Alcance estimado";
  const equivValue = document.createElement("span");
  equivValue.className = "font-digits";
  equivValue.textContent = left === undefined ? "desde $10 con CoDi" :
    "~" + left.toLocaleString("es-MX") + " msg" + (model?.tier === "pro" ? " en " + model.name : "");
  equiv.append(equivLabel, equivValue);

  const walletChargeFor = (tier: number) =>
    serverAccess?.topup_pricing?.tiers.find((t) => t.credit_mxn === tier)?.charge_mxn;
  const rechargeButtonText = (tier: number) => {
    const real = walletChargeFor(tier);
    return real !== undefined && real !== tier
      ? `Recargar $${tier} · pagas ${peso(real)}`
      : `Recargar $${tier} con CoDi`;
  };
  const actions = document.createElement("div");
  actions.className = "wallet-actions";
  const rechargeBtn = document.createElement("button");
  rechargeBtn.type = "button";
  rechargeBtn.disabled = !rechargeEnabled();
  rechargeBtn.className = "btn-platinum md-ripple-dark";
  rechargeBtn.innerHTML = icons.qr + `<span>${rechargeButtonText(walletTopup)}</span>`;
  const rechargeLabel = rechargeBtn.querySelector("span")!;
  rechargeBtn.addEventListener("click", () => openModal("recharge"));
  const voucherBtn = document.createElement("button");
  voucherBtn.type = "button";
  voucherBtn.className = "btn-ghost md-ripple";
  voucherBtn.innerHTML = icons.ticket + "<span>Canjear voucher</span>";
  voucherBtn.addEventListener("click", () => openModal("voucher"));
  const giftBtn = document.createElement("button");
  giftBtn.type = "button";
  giftBtn.className = "btn-ghost md-ripple";
  giftBtn.disabled = !giftEnabled();
  giftBtn.innerHTML = icons.gift + "<span>Regalar</span>";
  giftBtn.addEventListener("click", () => openModal("gift"));
  actions.append(rechargeBtn, voucherBtn, giftBtn);

  const topup = document.createElement("div");
  topup.className = "wallet-topup";
  topup.setAttribute("role", "group");
  topup.setAttribute("aria-label", "Monto rápido de recarga");
  for (const tier of TOPUP_TIERS) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.disabled = !rechargeEnabled();
    chip.className = "md-ripple";
    chip.dataset.topup = String(tier);
    chip.setAttribute("aria-pressed", String(tier === walletTopup));
    chip.textContent = "$" + tier;
    chip.addEventListener("click", () => {
      walletTopup = tier;
      for (const b of topup.querySelectorAll("button")) {
        b.setAttribute("aria-pressed", String(Number(b.dataset.topup) === walletTopup));
      }
      rechargeLabel.textContent = rechargeButtonText(walletTopup);
    });
    topup.append(chip);
  }

  hero.append(label, amount, topup, equiv);
  if (access === "EXPIRED") {
    const expired = document.createElement("p");
    expired.className = "wallet-note";
    expired.textContent = "Tu acceso anticipado terminó. Recarga $10 MXN o más con CoDi para seguir conversando.";
    hero.append(expired);
  }
  body.append(hero, actions);

  const telemetry = document.createElement("div");
  telemetry.className = "telemetry";
  const heading = document.createElement("h3");
  heading.textContent = "HOY LLEVAS";
  const grid = document.createElement("div");
  grid.className = "telemetry-grid";
  const totalTokens = today?.models.reduce((s, r) => s + r.prompt_tokens + r.completion_tokens, 0) ?? 0;
  const totalMsgs = today?.models.reduce((s, r) => s + r.requests, 0) ?? 0;
  const card = (tLabel: string, tValue: string) => {
    const c = document.createElement("div");
    c.className = "telemetry-card";
    const l = document.createElement("p");
    l.className = "t-label";
    l.textContent = tLabel;
    const v = document.createElement("p");
    v.className = "t-value font-digits";
    v.textContent = tValue;
    c.append(l, v);
    return c;
  };
  grid.append(
    card("Gasto", today ? small(today.total_mxn) : "$0.00"),
    card("Tokens", totalTokens.toLocaleString("es-MX")),
    card("Mensajes", totalMsgs.toLocaleString("es-MX")),
  );
  telemetry.append(heading, grid);
  body.append(telemetry);

  /* Recent movements straight from the ledger snapshot (balance endpoint). */
  if (snapshot?.recent.length) {
    const movements = document.createElement("div");
    movements.className = "movements";
    const mHeading = document.createElement("h3");
    mHeading.textContent = "Movimientos";
    const mList = document.createElement("div");
    mList.className = "movement-list";
    const movementLabels: Record<string, string> = {
      TOPUP_CODI: "Recarga CoDi",
      USAGE_LLM: "Uso de chat",
      ADJUSTMENT: "Ajuste",
      ADMIN_ADJUST: "Ajuste",
    };
    for (const entry of snapshot.recent) {
      const raw = Number(entry.amount_mxn);
      const abs = Math.abs(raw);
      const row = document.createElement("div");
      row.className = "movement-row";
      const idCol = document.createElement("div");
      idCol.className = "movement-id";
      const mLabel = document.createElement("p");
      mLabel.className = "movement-label";
      mLabel.textContent = movementLabels[entry.type] ?? "Movimiento";
      const mTime = document.createElement("p");
      mTime.className = "movement-time font-digits";
      const at = Date.parse(entry.created_at);
      mTime.textContent = Number.isFinite(at) ? when(at) : "";
      idCol.append(mLabel, mTime);
      const mAmount = document.createElement("span");
      mAmount.className = "movement-amount font-digits";
      mAmount.dataset.positive = String(raw > 0);
      mAmount.textContent = (raw > 0 ? "+$" : raw < 0 ? "-$" : "$") + (abs >= 1 || raw === 0 ? abs.toFixed(2) : abs.toFixed(4));
      row.append(idCol, mAmount);
      mList.append(row);
    }
    movements.append(mHeading, mList);
    body.append(movements);
  }

  appendWalletFoot(body);
}

/** Drops the saved API key in this browser (threads stay local). The server does not revoke the key. */
function logoutInBrowser() {
  account.forget();
  localStorage.removeItem(EMAIL_STORE);
  snapshot = undefined;
  today = undefined;
  void refreshAccess();
  toast("Sesión cerrada en este navegador");
}

function appendWalletFoot(body: HTMLElement) {
  const foot = document.createElement("p");
  foot.className = "wallet-foot";
  foot.append(document.createTextNode("No guardamos lo que escribes. Solo medimos tokens para cobrarte exacto en pesos. "));
  const privacyLink = document.createElement("button");
  privacyLink.type = "button";
  privacyLink.className = "link-btn";
  privacyLink.textContent = "Privacidad";
  privacyLink.addEventListener("click", () => openModal("privacy"));
  foot.append(privacyLink);
  body.append(foot);
  if (account.key) {
    const logout = document.createElement("button");
    logout.type = "button";
    logout.className = "link-btn wallet-logout";
    logout.textContent = "Cerrar sesión en este navegador";
    logout.addEventListener("click", logoutInBrowser);
    body.append(logout);
  }
}

/* ─── Modal views wired to the real gateway ───────────────────────────────── */
let walletPayment: { stop(): void } | undefined;

$("open-wallet").addEventListener("click", () => {
  // Without access the $0.00 pill is the visible door in: it opens the activation popup that asks for
  // the email code or the voucher code. (The "Saldo" button still opens the wallet panel with its
  // inline forms.) With a valid access the pill keeps opening the CoDi recharge, as before.
  if (!isAuthorized(access)) return openModal("access");
  openModal("recharge");
});

async function openRecharge() {
  walletPayment?.stop();
  const s = $("view-recharge");
  s.replaceChildren();
  let resumed = false;
  const card = paymentCard({
    charge: null, allowCent, peso, initialAmount: walletTopup, allowCodi: rechargeEnabled(), waitGpu: onOwnGpu(),
    topupPricing: serverAccess?.topup_pricing,
    title: "Elige cuánto recargar",
    text: "Te mandamos el cobro CoDi a tu celular o escaneas el código. El saldo llega en segundos.",
    onPaid: (balanceMxn) => {
      setBalance(balanceMxn);
      toast("Saldo acreditado · " + peso(balanceMxn) + " MXN");
      void refreshAccess().then(refreshWallet);
    },
    onReady: () => {
      if (resumed) return;
      resumed = true;
      if (pendingPayment) {
        pendingPayment.stop();
        pendingPayment = undefined;
        list.querySelectorAll(".msg.pay").forEach((node) => node.remove());
        closeModal();
        void respond();
      }
    },
  });
  walletPayment = card;
  s.append(card.el);
}

function renderVoucherView(code = "") {
  const s = $("view-voucher");
  s.replaceChildren();
  if (!isAuthorized(access)) {
    const intro = document.createElement("p");
    intro.className = "muted";
    intro.textContent = "Escribe el código que recibiste. Al canjearlo se activa tu acceso en este navegador y conservas lo que estabas escribiendo.";
    s.append(intro, voucherActivationForm("wallet-voucher", code));
    return;
  }
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.textContent = "Si alguien te dio un código, escríbelo aquí. Al canjearlo, el saldo se acredita a tu cuenta actual en este navegador.";
  const formEl = document.createElement("form");
  formEl.className = "voucher-form stacked";
  formEl.innerHTML = `<label for="wallet-voucher">Código</label><input id="wallet-voucher" class="font-digits" autocomplete="off" spellcheck="false"
    maxlength="40" autocapitalize="characters" placeholder="RFL-XXXX-XXXX-XXXX"><button class="btn-platinum md-ripple-dark" type="submit">Canjear</button>
    <p class="error" role="alert"></p>`;
  const error = formEl.querySelector<HTMLElement>(".error")!;
  const field = formEl.querySelector<HTMLInputElement>("input")!;
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    if (!field.value.trim()) return void (error.textContent = "Escribe el código de tu voucher.");
    const button = formEl.querySelector("button")!;
    button.disabled = true;
    try {
      const result = await redeemVoucher(field.value);
      setBalance(result.balance_mxn);
      await refreshAccess();
      await refreshWallet();
      closeModal();
      toast("Voucher canjeado · " + peso(result.balance_mxn) + " MXN");
      if (pendingPayment) {
        pendingPayment.stop();
        pendingPayment = undefined;
        list.querySelectorAll(".msg.pay").forEach((node) => node.remove());
        void respond();
      }
    } catch (err) {
      error.textContent = voucherError(err);
    } finally {
      button.disabled = false;
    }
  });
  s.append(intro, formEl);
  field.focus();
}

/** "Activa tu acceso anticipado": what a send attempt opens without access. Never sends or charges anything. */
function renderAccessView(code = "") {
  const s = $("view-access");
  // Rebuilding the modal drops whatever was typed. Keep the email form's state across the rebuild.
  const savedEmail = captureEmailFormState("access");
  s.replaceChildren();
  const expired = access === "EXPIRED";
  const pending = serverAccess?.state === "pending";
  $("modal-title").textContent = expired ? "Tu acceso anticipado terminó" : modalTitles.access;
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.textContent = expired
    ? "Puedes seguir explorando Clabe402." + (serverAccess?.can_topup ? " Para volver a conversar, recarga $10 MXN o más con CoDi." : "")
    : pending
      ? "Estamos esperando la confirmación de tu pago de $0.01. En cuanto llegue, tu acceso se activa aquí mismo y conservas tu mensaje."
      : "Puedes explorar Clabe402 libremente. Para enviar mensajes necesitas activar tu acceso.";
  s.append(intro);
  if (roundOver && !expired) {
    const over = document.createElement("p");
    over.className = "access-round";
    over.textContent = "Los accesos de esta ronda ya fueron redimidos. Puedes seguir explorando Clabe402.";
    s.append(over);
  }
  if (serverAccess?.state === "not_granted") {
    const lost = document.createElement("p");
    lost.className = "access-round";
    lost.textContent = "Tu pago de $0.01 llegó, pero ese acceso ya lo había ganado alguien más.";
    s.append(lost);
  }
  if (!pending && emailLogin && !code) {
    s.append(emailActivationForm("access", savedEmail));
    const or = document.createElement("p");
    or.className = "muted access-or";
    or.textContent = "o con un voucher";
    s.append(or);
  }
  if (!pending) s.append(voucherActivationForm("access-voucher", code));
  const actions = document.createElement("div");
  actions.className = "modal-actions access-actions";
  if (expired && serverAccess?.can_topup) {
    const topup = document.createElement("button");
    topup.type = "button";
    topup.className = "btn-ghost md-ripple";
    topup.textContent = "Recargar con CoDi";
    topup.addEventListener("click", () => openModal("recharge"));
    actions.append(topup);
  } else if (!roundOver) {
    const chances = document.createElement("a");
    chances.className = "btn-ghost md-ripple";
    chances.href = "/acceso";
    chances.textContent = "Ver oportunidades de acceso";
    actions.append(chances);
  }
  const keep = document.createElement("button");
  keep.type = "button";
  keep.className = "btn-ghost md-ripple";
  keep.textContent = "Seguir explorando";
  keep.addEventListener("click", () => {
    closeModal();
    input.focus({ preventScroll: true });
  });
  actions.append(keep);
  s.append(actions);
}

/** The universal launcher: anyone can read and copy the commands; linking an app still needs a valid account. */
function renderAppsView() {
  const s = $("view-apps");
  s.replaceChildren();
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.textContent = cliNpx
    ? "Abre Codex, Claude Code, OpenCode o Grok Build con tu saldo de Clabe402. La primera vez podrás vincular tu cuenta o canjear un voucher."
    : "Configura Codex, Claude Code, OpenCode o Grok Build con tu saldo de Clabe402 desde la página de acceso (/acceso).";
  s.append(intro);
  if (cliNpx) {
    const listEl = document.createElement("ul");
    listEl.className = "npx-list";
    for (const [app, label] of [["", "Elige tu app"], ["codex", "Codex"], ["claude", "Claude Code"], ["opencode", "OpenCode"], ["grok", "Grok Build"]] as const) {
      const command = "npx clabe402" + (app ? " " + app : "");
      const li = document.createElement("li");
      const text = document.createElement("span");
      text.className = "npx-text";
      const code = document.createElement("code");
      code.className = "font-digits";
      code.textContent = command;
      const small = document.createElement("small");
      small.textContent = label;
      text.append(code, small);
      const copy = document.createElement("button");
      copy.type = "button";
      copy.className = "api-copy md-ripple";
      copy.setAttribute("aria-label", "Copiar " + command);
      copy.innerHTML = icons.copy + "<span>Copiar</span>";
      copy.addEventListener("click", async () => {
        const ok = await copyText(command);
        toast(ok ? "Comando copiado" : "No pudimos copiar. Copia el texto manualmente.", ok ? "ok" : "error");
      });
      li.append(text, copy);
      listEl.append(li);
    }
    s.append(listEl);
  }
  const more = document.createElement("p");
  more.className = "muted";
  const link = document.createElement("a");
  link.href = "/acceso";
  link.textContent = "Ver la configuración manual en la página de acceso";
  more.append(link);
  s.append(more);
}

/** Cards of this round still open: only read when there is no access, from the public status route. */
async function loadRound() {
  try {
    roundOver = roundExhausted(await earlyAccessRound());
  } catch { /* the chat works without it */ }
  renderHome();
  if (!isAuthorized(access) && !emailRequestInFlight) renderWalletMain();
  // Rebuilding the modal drops whatever was typed. Keep it, and don't rebuild while a redeem or an
  // email-code submit is in flight (those land on the live nodes, not on rebuilt ones).
  if (modalView === "access" && !redeeming && !emailRequestInFlight) {
    const typed = document.querySelector<HTMLInputElement>("#access-voucher")?.value ?? "";
    renderAccessView(typed);
  }
}

function renderEmailView() {
  const s = $("view-email");
  s.replaceChildren();
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.textContent = "Te mandaremos un enlace para entrar desde cualquier equipo, sin contraseña. Tu correo solo sirve para eso.";
  const formEl = document.createElement("form");
  formEl.className = "voucher-form stacked";
  formEl.innerHTML = `<label for="save-email">Tu correo</label><input id="save-email" type="email" autocomplete="email"
    maxlength="254" placeholder="tu@correo.com"><button class="btn-platinum md-ripple-dark" type="submit">Enviar enlace</button><p class="status" role="status"></p>`;
  const status = formEl.querySelector<HTMLElement>(".status")!;
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = formEl.querySelector<HTMLInputElement>("input")!.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return void (status.textContent = "Revisa tu correo.");
    try {
      await saveWithEmail(email);
      localStorage.setItem(EMAIL_STORE, email);
      status.textContent = "Listo. Revisa tu correo.";
      toast("Correo vinculado · " + email);
      renderWalletMain();
      setTimeout(closeModal, 600);
    } catch (error) {
      status.textContent = (error as { status?: number }).status === 501 ?
        "Muy pronto podrás guardar tu saldo con tu correo. Mientras, no borres los datos de este navegador." :
        error instanceof Error ? error.message : "No pudimos enviarlo.";
    }
  });
  s.append(intro, formEl);
}

function mountGift() {
  const s = $("view-gift");
  s.innerHTML = renderGiftCheckout(false, true, true);
  gift = createGiftCheckout({
    native: false,
    codiOnly: true,
    endpoint,
    reply,
    hasBase: () => true,
    requireBase: () => undefined,
    senderHandle: () => snapshot?.handle,
    availableBalance: () => Number(snapshot?.balance_mxn ?? 0),
    authenticatedHeaders: () => authHeaders(true),
    onBalanceChange: (value) => setBalance(value),
    peso,
    humanError: (error) => error instanceof Error ? error.message : "El servicio no pudo responder.",
    addActivity: () => undefined,
    notify: async () => undefined,
    onPendingChange: () => undefined,
    onGoCompanion: () => closeModal(),
  });
}

/* ─── Boot ────────────────────────────────────────────────────────────────── */
function applyLandingEntrance() {
  if (prefersReducedMotion()) return;
  try {
    const stamp = Number(sessionStorage.getItem("clabe402.fromLanding") ?? 0);
    sessionStorage.removeItem("clabe402.fromLanding");
    if (stamp && Date.now() - stamp < 6000) {
      document.body.classList.add("from-landing");
      window.setTimeout(() => document.body.classList.remove("from-landing"), 700);
    }
  } catch {
    /* private mode */
  }
}

/** A voucher code carried in the URL fragment (`/chat/#RFL-…`); the fragment never leaves the browser. */
function hashVoucherCode(): string {
  let fromHash = "";
  try { fromHash = decodeURIComponent(location.hash.slice(1)).trim(); } catch { return ""; }
  return /^[\w-]{8,40}$/.test(fromHash) ? fromHash : "";
}

/** Opens the code popup for a voucher that arrives in the fragment, prefilled, and drops it from the URL. */
function openHashCode(code: string) {
  history.replaceState(null, "", location.pathname + location.search);
  openModal(isAuthorized(access) ? "voucher" : "access", code);
}

async function boot() {
  applyLandingEntrance();
  if (import.meta.env.VITE_MOCK === "1") (await import("./mock")).install();
  applyBreakpoints();
  renderThreadList();
  renderConversation();
  mountGift();
  applyAccess();
  updateEstimate();
  try { if (!input.value) input.value = localStorage.getItem(DRAFT_STORE) ?? ""; } catch { /* private mode */ }
  autosize();
  const hashCode = hashVoucherCode();
  if (hashCode) history.replaceState(null, "", location.pathname + location.search);
  // Public catalog and settings for everyone; the key (if any) is checked by the gateway, never trusted as is.
  const [loaded, settings] = await Promise.all([models().catch(() => [] as Model[]), config().catch(() => ({ allow_test_cent: false, cli_npx: false, email_login: false })),
    refreshAccess()]);
  catalog = loaded;
  // A model kept from an older catalog (e.g. Qwen) no longer counts; only that one setting is cleared.
  if (staleModelChoice(selectedId, catalog)) {
    selectedId = "";
    try { localStorage.removeItem(PRO_STORE); } catch { /* private mode */ }
  }
  allowCent = settings.allow_test_cent;
  cliNpx = settings.cli_npx === true;
  emailLogin = settings.email_login === true;
  modelButton.dataset.ready = "true";
  applyAccess();
  void pollGpu();
  updateEstimate();
  renderWalletMain();
  if (!isAuthorized(access)) void loadRound();
  if (!busy && !pendingPayment) renderConversation();
  if (hashCode) openHashCode(hashCode);
  else if (location.hash === "#gift") openModal("gift");
  else input.focus({ preventScroll: true });
}

// A voucher link opened (or pasted) while the chat is already on screen only changes the fragment:
// the page does not reload, so boot never runs again and, without this, the code popup never appears
// and there is no way in through that link.
window.addEventListener("hashchange", () => {
  const code = hashVoucherCode();
  if (code && !redeeming) openHashCode(code);
});

void boot();

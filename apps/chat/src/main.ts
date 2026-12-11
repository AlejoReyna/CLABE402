import "./storage-guard";
import { createGiftCheckout, renderGiftCheckout } from "../../ui/src/gift";
import type { GiftCheckoutController } from "../../ui/src/gift";
import type { Account, UsageToday } from "@refillmx/shared";
import {
  account, authHeaders, balance, config, endpoint, ensureAccount, modelName, models, redeemVoucher, reply, saveWithEmail,
  streamChat, usageToday,
} from "./api";
import type { ChatMessage, Model } from "./api";
import { icons } from "./icons";
import type { IconName } from "./icons";
import { gpuCard, paymentCard } from "./payment";
import { renderReply } from "./render";
import { clearThreads, loadThreads, saveThreads, titleFrom, uid, when } from "./threads";
import type { Message, Thread } from "./threads";

const SYSTEM_PROMPT = "Eres un asistente útil y amable. Respondes en español de México, salvo que te escriban en otro " +
  "idioma. Eres claro y breve; usas listas cortas y bloques de código solo cuando ayudan. Si no sabes algo, lo dices.";
const HISTORY_TURNS = 12;
const PRO_STORE = "rfl.chat.pro";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const app = $("app");
const conversation = $("conversation");
const home = $("home");
const list = $("messages");
const form = $<HTMLFormElement>("composer");
const input = $<HTMLTextAreaElement>("input");
const sendButton = $<HTMLButtonElement>("send");
const proButton = $<HTMLButtonElement>("model-pro");
const threadsPanel = $("threads");
const walletPanel = $("wallet");
const scrim = $("scrim");

let threads = loadThreads();
let activeId: string | null = null;
let busy: AbortController | undefined;
let snapshot: Account | undefined;
let today: UsageToday | undefined;
let catalog: Model[] = [];
let allowCent = false;
let gift: GiftCheckoutController | undefined;
let pendingPayment: { stop(): void } | undefined;

const peso = (value: string | number) => "$" + Number(value).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Usage can be fractions of a cent; say so instead of showing $0.00. */
const small = (value: string) => Number(value) > 0 && Number(value) < 0.005 ? "< $0.01" : peso(value);
const active = () => threads.find((t) => t.id === activeId);
const setIcon = (el: Element, name: IconName) => { el.innerHTML = icons[name]; };

/* ─── Icons in static markup ──────────────────────────────────────────────── */
for (const el of document.querySelectorAll<HTMLElement>("[data-icon]")) setIcon(el, el.dataset.icon as IconName);
for (const el of document.querySelectorAll(".panel-close")) setIcon(el, "x");
setIcon($("wallet-back"), "back");
setIcon(sendButton, "send");
$("new-thread").innerHTML = icons.plus + "<span>Hilo nuevo</span>";

/* ─── Panels: drawers on phones, columns on wide screens ──────────────────── */
type PanelName = "threads" | "wallet";
const wide = matchMedia("(min-width: 1180px)");
const medium = matchMedia("(min-width: 900px)");
const pinned = (name: PanelName) => name === "threads" ? medium.matches : wide.matches;
const panels: Record<PanelName, { el: HTMLElement; trigger: HTMLElement }> = {
  threads: { el: threadsPanel, trigger: $("open-threads") },
  wallet: { el: walletPanel, trigger: $("open-wallet") },
};
const closedPinned = new Set<PanelName>(JSON.parse(localStorage.getItem("rfl.chat.closed") ?? "[]"));

function isOpen(name: PanelName) {
  return panels[name].el.dataset.open === "true";
}

function setPanel(name: PanelName, open: boolean, focus = true) {
  const { el, trigger } = panels[name];
  el.dataset.open = String(open);
  trigger.setAttribute("aria-expanded", String(open));
  if (pinned(name)) {
    if (open) closedPinned.delete(name);
    else closedPinned.add(name);
    localStorage.setItem("rfl.chat.closed", JSON.stringify([...closedPinned]));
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
  scrim.hidden = !overlay;
  for (const name of Object.keys(panels) as PanelName[]) {
    app.dataset[name] = isOpen(name) ? (pinned(name) ? "pinned" : "drawer") : "closed";
    panels[name].el.inert = !isOpen(name);
  }
}

function applyBreakpoints() {
  for (const name of Object.keys(panels) as PanelName[]) {
    panels[name].el.dataset.open = String(pinned(name) && !closedPinned.has(name));
    panels[name].trigger.setAttribute("aria-expanded", panels[name].el.dataset.open!);
  }
  layout();
}
wide.addEventListener("change", applyBreakpoints);
medium.addEventListener("change", applyBreakpoints);

$("open-threads").addEventListener("click", () => setPanel("threads", !isOpen("threads")));
$("open-wallet").addEventListener("click", () => {
  if (isOpen("wallet") && walletView !== "main") return showWallet("main");
  setPanel("wallet", !isOpen("wallet"));
});
for (const button of document.querySelectorAll<HTMLElement>("[data-close]")) {
  button.addEventListener("click", () => setPanel(button.dataset.close as PanelName, false));
}
scrim.addEventListener("click", () => {
  for (const name of Object.keys(panels) as PanelName[]) if (!pinned(name) && isOpen(name)) setPanel(name, false, false);
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (busy) return busy.abort();
  for (const name of Object.keys(panels) as PanelName[]) if (!pinned(name) && isOpen(name)) setPanel(name, false);
});

/* ─── Threads list ────────────────────────────────────────────────────────── */
function renderThreadList() {
  const ul = $("thread-list");
  ul.replaceChildren();
  const sorted = [...threads].filter((t) => t.messages.length).sort((a, b) => b.updatedAt - a.updatedAt);
  $("thread-empty").hidden = sorted.length > 0;
  for (const thread of sorted) {
    const li = document.createElement("li");
    li.className = "thread-item";
    if (thread.id === activeId) li.dataset.active = "true";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "thread-open";
    const title = document.createElement("span");
    title.className = "thread-title";
    title.textContent = thread.title;
    const time = document.createElement("span");
    time.className = "thread-time";
    time.textContent = when(thread.updatedAt);
    open.append(title, time);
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
$("clear-threads").addEventListener("click", () => {
  if (!threads.length) return;
  const button = $("clear-threads");
  if (button.dataset.confirm !== "true") {
    button.dataset.confirm = "true";
    button.textContent = "¿Seguro? Toca otra vez";
    setTimeout(() => { button.dataset.confirm = ""; button.textContent = "Borrar todos"; }, 4000);
    return;
  }
  threads = [];
  clearThreads();
  button.dataset.confirm = "";
  button.textContent = "Borrar todos";
  newThread();
});

function newThread() {
  busy?.abort();
  pendingPayment?.stop();
  activeId = null;
  renderConversation();
  renderThreadList();
}

function openThread(id: string) {
  busy?.abort();
  pendingPayment?.stop();
  activeId = id;
  renderConversation();
  renderThreadList();
}

/* ─── Conversation ────────────────────────────────────────────────────────── */
function renderConversation() {
  list.replaceChildren();
  const thread = active();
  home.hidden = Boolean(thread?.messages.length);
  conversation.dataset.empty = String(home.hidden === false);
  for (const message of thread?.messages ?? []) list.append(messageNode(message));
  const last = thread?.messages.at(-1);
  if (last?.role === "user") list.append(retryNode());
  scrollDown(false);
}

function messageNode(message: Message) {
  const li = document.createElement("li");
  li.className = "msg " + message.role;
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (message.role === "assistant") renderReply(bubble, message.text);
  else bubble.textContent = message.text;
  li.append(bubble);
  if (message.role === "assistant" && message.model) {
    const meta = document.createElement("p");
    meta.className = "msg-meta";
    const model = catalog.find((m) => m.id === message.model);
    meta.textContent = model?.tier === "pro" ? "Pro · " + model.name : modelName(message.model);
    li.append(meta);
  }
  return li;
}

function retryNode() {
  const li = document.createElement("li");
  li.className = "msg notice";
  const text = document.createElement("span");
  text.textContent = "Este mensaje no recibió respuesta.";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "ghost-btn";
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
  requestAnimationFrame(() => conversation.scrollTo({ top: conversation.scrollHeight, behavior: smooth ? "smooth" : "auto" }));
}

function currentModel(): Model | undefined {
  const pro = proButton.getAttribute("aria-pressed") === "true";
  return (pro ? catalog.find((m) => m.tier === "pro") : undefined) ?? catalog[0];
}

async function submit(text: string) {
  const clean = text.trim();
  if (!clean || busy) return;
  let thread = active();
  if (!thread) {
    thread = { id: uid(), title: titleFrom(clean), updatedAt: Date.now(), messages: [] };
    threads.unshift(thread);
    activeId = thread.id;
  }
  pendingPayment?.stop();
  list.querySelectorAll(".msg.notice, .msg.pay").forEach((node) => node.remove());
  const message: Message = { id: uid(), role: "user", text: clean, at: Date.now() };
  thread.messages.push(message);
  thread.updatedAt = Date.now();
  saveThreads(threads);
  home.hidden = true;
  conversation.dataset.empty = "false";
  list.append(messageNode(message));
  renderThreadList();
  scrollDown();
  await respond();
}

/** Answers the last user message of the open thread. Also used to retry after a payment. */
async function respond() {
  const thread = active();
  if (!thread || busy) return;
  const controller = new AbortController();
  busy = controller;
  setBusy(true);
  const li = document.createElement("li");
  li.className = "msg assistant";
  const bubble = document.createElement("div");
  bubble.className = "bubble typing";
  bubble.setAttribute("aria-label", "Escribiendo…");
  bubble.innerHTML = "<i></i><i></i><i></i>";
  li.append(bubble);
  list.append(li);
  scrollDown();
  let text = "";
  try {
    await ensureAccount();
    if (!catalog.length) catalog = await models();
    const model = currentModel();
    if (!model) throw new Error("El servicio no tiene modelos disponibles ahora.");
    const history: ChatMessage[] = thread.messages.slice(-HISTORY_TURNS).map((m) => ({ role: m.role, content: m.text }));
    const result = await streamChat(model, [{ role: "system", content: SYSTEM_PROMPT }, ...history], (partial) => {
      text = partial;
      bubble.classList.remove("typing");
      renderReply(bubble, partial);
      if (nearBottom()) scrollDown(false);
    }, controller.signal);
    if (result.kind === "payment") {
      li.remove();
      showPayment(result.charge);
      return;
    }
    const answer: Message = { id: uid(), role: "assistant", text: result.text || "…", model: model.id, at: Date.now() };
    thread.messages.push(answer);
    thread.updatedAt = Date.now();
    saveThreads(threads);
    li.replaceWith(messageNode(answer));
    renderThreadList();
    void afterSpend();
  } catch (error) {
    if (controller.signal.aborted && text) {
      const answer: Message = { id: uid(), role: "assistant", text: text + " …", at: Date.now() };
      thread.messages.push(answer);
      saveThreads(threads);
      li.replaceWith(messageNode(answer));
    } else if ((error as { code?: string }).code === "gpu_warming_up" && activeId === thread.id) {
      // Same as the terminal: "GPU arrancando… → GPU lista", then the message goes again by itself.
      li.remove();
      showGpuWait();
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
    setBusy(false);
    scrollDown();
  }
}

function nearBottom() {
  return conversation.scrollHeight - conversation.scrollTop - conversation.clientHeight < 120;
}

function setBusy(on: boolean) {
  setIcon(sendButton, on ? "stop" : "send");
  sendButton.setAttribute("aria-label", on ? "Detener respuesta" : "Enviar");
  sendButton.dataset.busy = String(on);
}

function showPayment(charge: import("@refillmx/shared").Charge | null) {
  const li = document.createElement("li");
  li.className = "msg pay";
  const threadId = activeId;
  const card = paymentCard({
    charge, allowCent, peso,
    title: Number(snapshot?.balance_mxn ?? 0) > 0 ? "Tu saldo no alcanza para este mensaje" : "Se te acabó el saldo",
    text: "Recarga con CoDi desde la app de tu banco. En cuanto llegue tu pago y la GPU esté lista, sigo con tu mensaje solito.",
    voucherBlocked,
    readyText: "Sigo con tu mensaje.",
    onPaid: (balanceMxn) => {
      setBalance(balanceMxn);
      void afterSpend();
    },
    onReady: () => {
      if (pendingPayment === card) pendingPayment = undefined;
      if (activeId === threadId) setTimeout(() => void respond(), 500);
    },
  });
  pendingPayment = card;
  li.append(card.el);
  list.append(li);
  scrollDown();
  void refreshBalance();
}

function showGpuWait() {
  const li = document.createElement("li");
  li.className = "msg pay";
  const threadId = activeId;
  const card = gpuCard(() => {
    if (pendingPayment === card) pendingPayment = undefined;
    if (activeId === threadId) setTimeout(() => void respond(), 500);
  });
  pendingPayment = card;
  li.append(card.el);
  list.append(li);
  scrollDown();
}

function voucherBlocked() {
  if (account.usedVoucher) return "Esta cuenta ya usó un voucher. Para seguir, recarga con CoDi.";
  if (Number(snapshot?.balance_mxn ?? 0) >= 0.01) return "Los vouchers son para empezar. Tu cuenta ya tiene saldo.";
  return null;
}

/* ─── Composer ────────────────────────────────────────────────────────────── */
const shortcuts: Record<string, string> = {
  study: "Explícame de forma sencilla, con un ejemplo, qué es ",
  write: "Ayúdame a escribir un mensaje amable para ",
  code: "Revisa este código, dime qué falla y cómo arreglarlo:\n\n",
  translate: "Traduce al inglés, con tono natural:\n\n",
};
for (const button of document.querySelectorAll<HTMLButtonElement>("[data-shortcut]")) {
  button.addEventListener("click", () => {
    input.value = shortcuts[button.dataset.shortcut!] ?? "";
    autosize();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  });
}

function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 200) + "px";
}
input.addEventListener("input", autosize);
input.addEventListener("keydown", (event) => {
  const touch = matchMedia("(pointer: coarse)").matches;
  if (event.key === "Enter" && !event.shiftKey && !touch && !event.isComposing) {
    event.preventDefault();
    form.requestSubmit();
  }
});
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return busy.abort();
  const text = input.value;
  if (!text.trim()) return input.focus();
  input.value = "";
  autosize();
  void submit(text);
});
proButton.addEventListener("click", () => {
  const next = proButton.getAttribute("aria-pressed") !== "true";
  proButton.setAttribute("aria-pressed", String(next));
  localStorage.setItem(PRO_STORE, next ? "1" : "");
  renderWalletMain();
});

/* ─── Balance and the "Tu saldo" panel ────────────────────────────────────── */
function setBalance(value: string) {
  $("balance-pill").textContent = peso(value);
  $("open-wallet").dataset.empty = String(Number(value) < 0.01);
  if (snapshot) snapshot = { ...snapshot, balance_mxn: value };
  gift?.refreshBalance();
}

async function refreshBalance() {
  if (!account.key) {
    snapshot = undefined;
    setBalance("0");
    return;
  }
  try {
    snapshot = await balance();
    setBalance(snapshot.balance_mxn);
    if (isOpen("wallet") && walletView === "main") renderWalletMain();
  } catch (error) {
    if ((error as { status?: number }).status === 401) {
      account.forget();
      snapshot = undefined;
      setBalance("0");
    }
  }
}

/** After a reply: the pill always, and today's usage too when the wallet is visible. */
function afterSpend() {
  return isOpen("wallet") ? refreshWallet() : refreshBalance();
}

async function refreshWallet() {
  await refreshBalance();
  today = account.key ? await usageToday().catch(() => undefined) : undefined;
  renderWalletMain();
}

type WalletView = "main" | "recharge" | "voucher" | "gift" | "email";
let walletView: WalletView = "main";
const walletTitles: Record<WalletView, string> = {
  main: "Tu saldo", recharge: "Recargar", voucher: "Canjear voucher", gift: "Regalar saldo", email: "Guarda tu saldo",
};
const walletBody = $("wallet-body");
const sections = {} as Record<WalletView, HTMLElement>;
for (const view of Object.keys(walletTitles) as WalletView[]) {
  const section = document.createElement("section");
  section.className = "wallet-view wallet-" + view;
  section.hidden = view !== "main";
  sections[view] = section;
  walletBody.append(section);
}
let walletPayment: { stop(): void } | undefined;

function showWallet(view: WalletView) {
  walletView = view;
  for (const [name, section] of Object.entries(sections)) section.hidden = name !== view;
  $("wallet-title").textContent = walletTitles[view];
  $("wallet-back").hidden = view === "main";
  if (view !== "recharge") walletPayment?.stop();
  if (view === "recharge") void openRecharge();
  if (view === "voucher") renderVoucherView();
  if (view === "gift") {
    sections.gift.querySelector<HTMLElement>("#gift-checkout")!.hidden = false;
    gift?.refreshBalance();
  }
  if (view === "email") renderEmailView();
  if (view === "main") renderWalletMain();
  if (!isOpen("wallet")) setPanel("wallet", true, false);
  walletBody.scrollTop = 0;
}
$("wallet-back").addEventListener("click", () => showWallet("main"));

function messagesLeft(balanceMxn: number) {
  const model = currentModel() ?? catalog[0];
  const avg = snapshot?.usage_stats && snapshot.usage_stats.samples >= 3 ? Number(snapshot.usage_stats.avg_cost_mxn) : 0;
  // Without history, assume a typical chat turn: ~1,500 words in context and ~350 words out.
  const typical = model ? (2000 * model.input + 500 * model.output) / 1_000_000 : 0;
  const perMessage = avg > 0 && model?.tier === "normal" ? avg : typical;
  return perMessage > 0 ? Math.floor(balanceMxn / perMessage) : undefined;
}

function renderWalletMain() {
  const s = sections.main;
  const value = Number(snapshot?.balance_mxn ?? 0);
  const left = messagesLeft(value);
  const model = currentModel();
  s.replaceChildren();
  const hero = document.createElement("div");
  hero.className = "balance-hero";
  hero.innerHTML = `<p class="label">Saldo disponible</p><p class="amount"></p><p class="equiv"></p>`;
  hero.querySelector(".amount")!.textContent = peso(value);
  hero.querySelector(".equiv")!.textContent = left === undefined ? "Recarga desde $10 con CoDi." :
    left === 0 ? "No te alcanza para un mensaje más." :
    "Te alcanza para unos " + left.toLocaleString("es-MX") + " mensajes" + (model?.tier === "pro" ? " en Pro" : "") + ".";
  s.append(hero);

  const actions = document.createElement("div");
  actions.className = "wallet-actions";
  const action = (label: string, iconName: IconName, view: WalletView, primary = false) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = primary ? "primary" : "secondary";
    button.innerHTML = icons[iconName];
    button.append(document.createTextNode(label));
    button.addEventListener("click", () => showWallet(view));
    actions.append(button);
  };
  action("Recargar", "qr", "recharge", true);
  action("Canjear voucher", "ticket", "voucher");
  action("Regalar", "gift", "gift");
  s.append(actions);

  const usage = document.createElement("div");
  usage.className = "usage";
  const heading = document.createElement("h3");
  heading.textContent = "Hoy llevas";
  usage.append(heading);
  const rows = today?.models.filter((row) => catalog.length === 0 || catalog.some((m) => m.id === row.model)) ?? [];
  if (!rows.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "Nada todavía. Tu consumo del día aparecerá aquí.";
    usage.append(empty);
  } else {
    const table = document.createElement("ul");
    table.className = "usage-rows";
    for (const row of rows) {
      const m = catalog.find((c) => c.id === row.model);
      const li = document.createElement("li");
      li.innerHTML = `<span class="usage-model"></span><span class="usage-count"></span><strong></strong>`;
      li.querySelector(".usage-model")!.textContent = m?.tier === "pro" ? "Pro · " + m.name : "Normal · " + modelName(row.model);
      li.querySelector(".usage-count")!.textContent = row.requests + (row.requests === 1 ? " mensaje" : " mensajes");
      li.querySelector("strong")!.textContent = small(row.cost_mxn);
      table.append(li);
    }
    usage.append(table);
    const total = document.createElement("p");
    total.className = "usage-total";
    total.innerHTML = "<span>Total de hoy</span><strong></strong>";
    total.querySelector("strong")!.textContent = small(today!.total_mxn);
    usage.append(total);
  }
  s.append(usage);

  const save = document.createElement("div");
  save.className = "save-callout";
  save.innerHTML = `<p class="save-title"></p><p class="muted"></p>`;
  save.querySelector(".save-title")!.innerHTML = icons.mail + "<span>Guarda tu saldo con tu correo</span>";
  save.querySelector(".muted")!.textContent = "Hoy tu cuenta vive solo en este navegador. Si borras sus datos o cambias de " +
    "equipo, pierdes el saldo.";
  const saveButton = document.createElement("button");
  saveButton.type = "button";
  saveButton.className = "secondary";
  saveButton.textContent = "Guardar con mi correo";
  saveButton.addEventListener("click", () => showWallet("email"));
  save.append(saveButton);
  if (account.key) s.append(save);

  const privacy = document.createElement("p");
  privacy.className = "panel-note";
  privacy.innerHTML = icons.lock + "<span>No guardamos lo que escribes. Solo contamos cuánto usas para cobrarte bien. <a href=\"./privacidad.html\">Privacidad</a></span>";
  s.append(privacy);
}

async function openRecharge() {
  walletPayment?.stop();
  const s = sections.recharge;
  s.replaceChildren();
  try {
    await ensureAccount();
  } catch (error) {
    const p = document.createElement("p");
    p.className = "error";
    p.textContent = error instanceof Error ? error.message : "No pudimos preparar tu cuenta.";
    return void s.append(p);
  }
  const card = paymentCard({
    charge: null, allowCent, peso,
    title: "Elige cuánto recargar",
    text: "Te mandamos el cobro CoDi a tu celular o escaneas el código. El saldo llega en segundos.",
    voucherBlocked,
    onPaid: (balanceMxn) => {
      setBalance(balanceMxn);
      void refreshWallet();
    },
    onReady: () => {
      if (pendingPayment) {
        // A thread was waiting on this top-up: let it continue.
        pendingPayment.stop();
        pendingPayment = undefined;
        list.querySelectorAll(".msg.pay").forEach((node) => node.remove());
        void respond();
      }
    },
  });
  walletPayment = card;
  s.append(card.el);
}

function renderVoucherView() {
  const s = sections.voucher;
  s.replaceChildren();
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.textContent = "Si alguien te dio un código, escríbelo aquí. Se abre una cuenta nueva con ese saldo, guardada en este navegador.";
  const formEl = document.createElement("form");
  formEl.className = "voucher-form stacked";
  formEl.innerHTML = `<label for="wallet-voucher">Código</label><input id="wallet-voucher" autocomplete="off" spellcheck="false"
    maxlength="40" autocapitalize="characters" placeholder="RFL-XXXX-XXXX-XXXX"><button class="primary" type="submit">Canjear</button>
    <p class="error" role="alert"></p>`;
  const error = formEl.querySelector<HTMLElement>(".error")!;
  const field = formEl.querySelector<HTMLInputElement>("input")!;
  const blocked = voucherBlocked();
  if (blocked && account.key) error.textContent = blocked;
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    const reason = voucherBlocked();
    if (reason && account.key) return void (error.textContent = reason);
    if (!field.value.trim()) return void (error.textContent = "Escribe el código de tu voucher.");
    const button = formEl.querySelector("button")!;
    button.disabled = true;
    try {
      const result = await redeemVoucher(field.value);
      setBalance(result.balance_mxn);
      await refreshWallet();
      showWallet("main");
      if (pendingPayment) {
        pendingPayment.stop();
        pendingPayment = undefined;
        list.querySelectorAll(".msg.pay").forEach((node) => node.remove());
        void respond();
      }
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : "No pudimos canjear ese código.";
    } finally {
      button.disabled = false;
    }
  });
  s.append(intro, formEl);
  field.focus();
}

function renderEmailView() {
  const s = sections.email;
  s.replaceChildren();
  const intro = document.createElement("p");
  intro.className = "muted";
  intro.textContent = "Te mandaremos un enlace para entrar desde cualquier equipo, sin contraseña. Tu correo solo sirve para eso.";
  const formEl = document.createElement("form");
  formEl.className = "voucher-form stacked";
  formEl.innerHTML = `<label for="save-email">Tu correo</label><input id="save-email" type="email" autocomplete="email"
    maxlength="254" placeholder="tu@correo.com"><button class="primary" type="submit">Enviar enlace</button><p class="status" role="status"></p>`;
  const status = formEl.querySelector<HTMLElement>(".status")!;
  formEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = formEl.querySelector<HTMLInputElement>("input")!.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return void (status.textContent = "Revisa tu correo.");
    try {
      await saveWithEmail(email);
      status.textContent = "Listo. Revisa tu correo.";
    } catch (error) {
      status.textContent = (error as { status?: number }).status === 501 ?
        "Muy pronto podrás guardar tu saldo con tu correo. Mientras, no borres los datos de este navegador." :
        error instanceof Error ? error.message : "No pudimos enviarlo.";
    }
  });
  s.append(intro, formEl);
}

function mountGift() {
  sections.gift.innerHTML = renderGiftCheckout(false);
  gift = createGiftCheckout({
    native: false,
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
    onGoCompanion: () => showWallet("main"),
  });
}

/* ─── Boot ────────────────────────────────────────────────────────────────── */
async function boot() {
  if (import.meta.env.VITE_MOCK === "1") (await import("./mock")).install();
  applyBreakpoints();
  renderThreadList();
  renderConversation();
  mountGift();
  renderWalletMain();
  const hour = new Date().getHours();
  $("greeting").textContent = (hour < 12 ? "Buenos días" : hour < 19 ? "Buenas tardes" : "Buenas noches") + ". ¿En qué te ayudo?";
  // A voucher can arrive in the URL fragment (never sent to a server): …/#RFL-XXXX-XXXX-XXXX
  const fromHash = decodeURIComponent(location.hash.slice(1)).trim();
  if (/^[\w-]{8,40}$/.test(fromHash)) {
    history.replaceState(null, "", location.pathname + location.search);
    showWallet("voucher");
    $<HTMLInputElement>("wallet-voucher").value = fromHash;
  }
  const [loaded, settings] = await Promise.all([models().catch(() => []), config().catch(() => ({ allow_test_cent: false })),
    refreshBalance()]);
  catalog = loaded;
  allowCent = settings.allow_test_cent;
  proButton.hidden = !catalog.some((m) => m.tier === "pro");
  if (!proButton.hidden && localStorage.getItem(PRO_STORE)) proButton.setAttribute("aria-pressed", "true");
  renderWalletMain();
  // Re-render only to label models now that the catalog is known, never over a reply or payment in progress.
  if (!busy && !pendingPayment) renderConversation();
  input.focus({ preventScroll: true });
}

void boot();

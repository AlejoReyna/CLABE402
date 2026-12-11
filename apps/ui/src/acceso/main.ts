import "./acceso.css";
import QRCode from "qrcode";
import ticket from "lucide/icons/ticket.svg?raw";
import bellRing from "lucide/icons/bell-ring.svg?raw";
import qrCode from "lucide/icons/qr-code.svg?raw";
import arrowRight from "lucide/icons/arrow-right.svg?raw";
import check from "lucide/icons/check.svg?raw";
import x from "lucide/icons/x.svg?raw";
import loader from "lucide/icons/loader-circle.svg?raw";
import alert from "lucide/icons/circle-alert.svg?raw";
import { startLogoDots } from "./logo-dots";

/**
 * Acceso anticipado (portada /). Tres caminos reales al gateway:
 *  - voucher: POST /v1/vouchers/redeem (cuenta nueva con saldo, vence 24 h después del canje)
 *  - QR CoDi y push CoDi: POST /v1/early-access/codi (cuenta nueva + cobro de $0.01); el webhook del pago da el bono
 * El estado "Redimido" sale de GET /v1/early-access/status con la llave guardada en este navegador.
 */

type Method = "voucher" | "qr" | "push";
type Charge = { id: string; method: "qr" | "push" | "link"; amount_mxn: string; status: string; qr_payload: string | null; expires_at: string | null };
type AccountState = {
  method: Method | null; expires_at: string | null; expired: boolean; balance_mxn: string; bonus_mxn: string | null;
  charge: Charge | null;
};
type Status = { codi_open: boolean; bonus_mxn: string; price_mxn: string; access_hours: number; account: AccountState | null };

const icons: Record<string, string> = {
  ticket, "bell-ring": bellRing, "qr-code": qrCode, "arrow-right": arrowRight, check, x, loader, alert,
};
const KEY = "rfl.k";
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const $ = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) => root.querySelector<T>(selector)!;

function svg(name: string, size = 14, stroke?: string) {
  const raw = icons[name] ?? "";
  return raw.replace(/<!--.*?-->/s, "").replace(/width="24"/, `width="${size}"`).replace(/height="24"/, `height="${size}"`)
    .replace(/stroke-width="2"/, `stroke-width="${stroke ?? "2"}"`).replace("<svg", '<svg aria-hidden="true" focusable="false"');
}
function hydrateIcons(root: ParentNode = document) {
  root.querySelectorAll<HTMLElement>("[data-icon]").forEach((el) => {
    if (el.dataset.hydrated) return;
    el.dataset.hydrated = "1";
    el.insertAdjacentHTML("afterbegin", svg(el.dataset.icon!, Number(el.dataset.size ?? 14), el.dataset.stroke));
  });
}
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const pesos = (value: string | number) => "$" + Number(value).toFixed(2);

// ---------- llave del navegador ----------
function storedKey() {
  try { return localStorage.getItem(KEY) ?? localStorage.getItem("refillmx-key") ?? undefined; } catch { return undefined; }
}
function saveKey(key: string, fromVoucher: boolean) {
  try {
    localStorage.setItem(KEY, key);
    localStorage.setItem("refillmx-key", key);
    if (fromVoucher) localStorage.setItem("rfl.voucher", key.slice(-12));
  } catch { /* modo privado: la sesión sigue en la cookie si el sitio la usa */ }
}

async function api<T>(path: string, init: RequestInit & { key?: string } = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.body ? { "Content-Type": "application/json" } : {}) };
  if (init.key) headers.Authorization = "Bearer " + init.key;
  const response = await fetch(path, { ...init, headers });
  const body = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string } };
  if (!response.ok) {
    const error = new Error(body.error?.message ?? "No se pudo completar. Intenta nuevamente.") as Error & { code?: string };
    error.code = body.error?.code;
    throw error;
  }
  return body as T;
}

// ---------- logo: scramble del texto ----------
const GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/\\-*$#@%&_";
let scrambleRaf = 0;
function runLogoScramble() {
  const el = $("#scramble-logo");
  const final = 'CLABE<span class="font-digits text-[#c9c9cf]">402</span>';
  if (reduceMotion) { el.innerHTML = final; return; }
  cancelAnimationFrame(scrambleRaf);
  const target = "CLABE402";
  const start = performance.now();
  const frame = (now: number) => {
    const progress = Math.min(1, (now - start) / 780);
    const locked = Math.floor(progress * target.length);
    let html = "";
    for (let i = 0; i < target.length; i++) {
      const digit = i >= 5;
      if (i < locked || progress >= 1) {
        html += digit ? `<span class="font-digits text-[#c9c9cf]">${target[i]}</span>` : `<span class="text-white">${target[i]}</span>`;
      } else {
        const ch = escapeHtml(GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!);
        html += `<span class="${digit ? "font-digits text-[#c9c9cf]/55" : "font-digits text-white/45"}">${ch}</span>`;
      }
    }
    el.innerHTML = progress >= 1 ? final : html;
    if (progress < 1) scrambleRaf = requestAnimationFrame(frame);
  };
  scrambleRaf = requestAnimationFrame(frame);
}

// ---------- ripple Material ----------
document.addEventListener("pointerdown", (event) => {
  const target = (event.target as HTMLElement).closest<HTMLElement>(".md-ripple");
  if (!target || target.classList.contains("is-redeemed") || reduceMotion) return;
  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  const wave = document.createElement("span");
  wave.className = "md-ripple-wave";
  Object.assign(wave.style, {
    width: size + "px", height: size + "px",
    left: event.clientX - rect.left - size / 2 + "px", top: event.clientY - rect.top - size / 2 + "px",
    background: target.classList.contains("md-ripple-dark") ? "rgba(0, 0, 0, 0.18)" : "rgba(201, 201, 207, 0.24)",
  });
  target.appendChild(wave);
  setTimeout(() => wave.remove(), 580);
});

// ---------- estado ----------
type Codi = "qr" | "push";
let status: Status | null = null;
let pollTimer = 0;
let activeCharge: Charge | null = null;
const stageState: Record<Codi, string> = { qr: "", push: "" };
const cards = () => Array.from(document.querySelectorAll<HTMLElement>("[data-card]"));

function hoursLeft(iso: string) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "venció";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h > 0 ? `vence en ${h} h ${m} min` : `vence en ${m} min`;
}
const bonusText = () => pesos(status?.bonus_mxn ?? 20);

/** Pinta "Redimido" (del backend). La tarjeta usada lleva el vencimiento y el atajo al chat. */
function renderRedeemed() {
  const account = status?.account;
  const used = account?.method ?? null;
  cards().forEach((card, index) => {
    const method = card.dataset.card as Method;
    const redeemed = Boolean(used);
    const label = $(".redeemed-label", card);
    if (redeemed) {
      const mine = method === used;
      const sub = !mine ? "Ya tienes acceso anticipado"
        : account!.expired ? "Tu acceso de 24 h terminó"
        : `Saldo ${pesos(account!.balance_mxn)} · ${account!.expires_at ? hoursLeft(account!.expires_at) : "sin vencimiento"}`;
      label.innerHTML = `<span class="text-[22px] sm:text-[24px] font-medium tracking-[-0.02em] text-white">Redimido</span>
        <span class="font-digits text-[12px] text-[#9a9aa2]">${escapeHtml(sub)}</span>
        ${mine && !account!.expired ? `<a href="/chat/" class="md-ripple md-ripple-dark mt-2 h-8 px-3.5 rounded-full bg-[#c9c9cf] hover:bg-[#e4e4e7] text-[12px] font-semibold text-[#0a0a0b] inline-flex items-center gap-1.5 transition-colors">Abrir chat <span class="arrow-nudge" data-icon="arrow-right" data-size="14"></span></a>` : ""}`;
      hydrateIcons(label);
    }
    const apply = () => {
      card.classList.toggle("is-redeemed", redeemed);
      card.setAttribute("aria-disabled", String(redeemed));
      card.querySelectorAll<HTMLElement>("input, button").forEach((el) => { if (redeemed) el.tabIndex = -1; });
    };
    if (reduceMotion) apply(); else setTimeout(apply, index * 75);
  });
  if (used) { clearTimeout(pollTimer); selectTab(used, false); }
  if (status) {
    document.querySelectorAll("[data-bonus]").forEach((el) => { el.textContent = pesos(status!.bonus_mxn) + " MXN"; });
    // Cupo del bono por CoDi: si se acabó, las dos tarjetas CoDi lo dicen en su propio espacio.
    (["qr", "push"] as const).forEach((m) => {
      if (!status!.codi_open && ["idle", ""].includes(stageState[m])) soldOutStep(m);
      else if (status!.codi_open && stageState[m] === "soldout") idleStep(m);
    });
  }
}

async function refreshStatus() {
  try {
    status = await api<Status>("/v1/early-access/status", { key: storedKey() });
    renderRedeemed();
  } catch { /* sin red: la portada sigue funcionando y cada acción muestra su error */ }
  return status;
}

// ---------- zona CoDi dentro de cada tarjeta (sin ventanas emergentes) ----------
const stage = (method: Codi) => $(`#stage-${method}`);
function setStage(method: Codi, state: string, html: string) {
  stageState[method] = state;
  const el = stage(method);
  el.dataset.state = state;
  el.innerHTML = `<div class="stage-step">${html}</div>`;
  hydrateIcons(el);
}
const primaryButton = (attrs: string, label: string) =>
  `<button ${attrs} class="md-ripple md-ripple-dark w-full h-11 rounded-[10px] bg-[#c9c9cf] hover:bg-[#e4e4e7] text-[13px] font-semibold text-[#0a0a0b] inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 disabled:cursor-wait">${label} <span class="arrow-nudge" data-icon="arrow-right" data-size="14"></span></button>`;
const ghostButton = (attrs: string, label: string) =>
  `<button type="button" ${attrs} class="md-ripple w-full h-11 rounded-[10px] bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.08] text-[13px] font-medium text-white transition-colors">${label}</button>`;
const amountLine = `<div class="font-digits text-[26px] leading-none text-white">$0.01 <span class="text-[13px] text-[#71717a]">MXN</span></div>`;
const iconBubble = (name: string) => `<span class="stage-icon text-[#d4d4d8] bg-white/[0.06]" data-icon="${name}" data-size="20"></span>`;

const PREVIEW = [0, 1, 2, 4, 5, 7, 8, 10, 11, 12, 14, 16, 18, 19, 20, 21, 23, 24];
function idleStep(method: Codi) {
  if (method === "qr") {
    const grid = Array.from({ length: 25 }, (_, i) => `<div class="${PREVIEW.includes(i) ? "bg-[#0a0a0b]" : ""}"></div>`).join("");
    setStage("qr", "idle", `
      <div class="qr-ghost w-[120px] h-[120px] rounded-[10px] bg-[#f4f4f5] p-2.5 grid grid-cols-5 grid-rows-5 gap-1" aria-hidden="true">${grid}</div>
      ${amountLine}
      ${primaryButton('type="button" data-action="qr-start" id="qr-start"', "Generar QR")}`);
    return;
  }
  let saved = "";
  try { saved = localStorage.getItem("rfl.phone") ?? ""; } catch { /* sin almacenamiento */ }
  setStage("push", "idle", `
    ${iconBubble("bell-ring")}
    <form id="push-form" class="w-full space-y-2.5" novalidate>
      <label for="push-phone" class="block text-[13px] font-medium text-[#e4e4e7]">Tu celular (10 dígitos)</label>
      <input id="push-phone" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="81 0000 0000" value="${escapeHtml(saved)}"
        class="w-full h-11 px-3.5 rounded-[10px] bg-[#101012] border border-white/[0.08] focus:border-[#c9c9cf]/50 font-digits text-[14px] text-center tracking-wider text-white placeholder:text-[#52525b] focus:outline-none transition-colors">
      ${primaryButton('type="submit" id="push-go"', "Enviar cobro de $0.01")}
    </form>
    <p id="push-error" class="hidden text-[12px] text-[#f87171] leading-relaxed" role="alert"></p>`);
}
function soldOutStep(method: Codi) {
  setStage(method, "soldout", `
    ${iconBubble("alert")}
    <div class="text-[15px] font-medium text-white">Cupo de hoy agotado</div>
    <p class="text-[12.5px] text-[#9a9aa2] leading-relaxed">Ya se entregaron los vouchers de ${bonusText()} de hoy. Vuelve mañana o redime un voucher.</p>`);
}
function loadingStep(method: Codi) {
  setStage(method, "loading", `<span class="spin text-[#b4b4bc]" data-icon="loader" data-size="22"></span>
    <span class="text-[12.5px] text-[#9a9aa2]">${method === "qr" ? "Generando tu QR CoDi…" : "Enviando el cobro a tu banco…"}</span>`);
}
function errorStep(method: Codi, message: string) {
  setStage(method, "error", `
    ${iconBubble("alert")}
    <p class="text-[12.5px] text-[#f87171] leading-relaxed" role="alert">${escapeHtml(message)}</p>
    ${ghostButton(`data-action="${method}-reset"`, "Intentar de nuevo")}`);
}

function countdown(expires: string | null) {
  if (!expires) return "";
  const s = Math.max(0, Math.round((Date.parse(expires) - Date.now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
const waitLine = (charge: Charge) => `
  <div class="flex items-center justify-center gap-2 text-[12px] text-[#9a9aa2]">
    <span class="w-2 h-2 rounded-full bg-[#c9c9cf] dot-pulse"></span><span>Esperando tu pago</span>
    <span class="font-digits text-[#71717a]" data-clock="${escapeHtml(charge.expires_at ?? "")}">${countdown(charge.expires_at)}</span>
  </div>`;

/** Espera el pago dentro de la tarjeta: el QR real en su lugar, o el aviso del push; consulta el estado cada 2.5 s. */
function waitStep(charge: Charge, phone?: string) {
  const method: Codi = charge.method === "push" ? "push" : "qr";
  activeCharge = charge;
  selectTab(method, false);
  if (method === "qr") {
    setStage("qr", "waiting", `
      <img id="qr-img" alt="Código QR CoDi por $0.01 MXN" class="qr-pulse w-[236px] h-[236px] max-w-full aspect-square rounded-[12px] bg-white p-2">
      ${waitLine(charge)}`);
    if (charge.qr_payload) {
      void QRCode.toDataURL(charge.qr_payload, { margin: 1, width: 560, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
        .then((url) => { const img = document.getElementById("qr-img") as HTMLImageElement | null; if (img) img.src = url; });
    }
  } else {
    const last4 = phone?.slice(-4);
    setStage("push", "waiting", `
      ${iconBubble("bell-ring")}
      <div class="text-[15px] font-medium text-white">Revisa tu celular</div>
      <p class="text-[12.5px] text-[#9a9aa2] leading-relaxed">Enviamos un cobro de <span class="font-digits text-white">$0.01 MXN</span>${last4 ? ` a <span class="font-digits text-white whitespace-nowrap">••• ${last4}</span>` : ""}. Apruébalo en la app de tu banco.</p>
      ${waitLine(charge)}
      <button type="button" data-action="push-reset" class="text-[12px] text-[#8a8a95] hover:text-white underline underline-offset-4 transition-colors">Usar otro número</button>`);
  }
  const poll = async () => {
    if (activeCharge?.id !== charge.id) return;
    const current = await refreshStatus();
    const account = current?.account;
    const latest = account?.charge;
    if (account?.method) { activeCharge = null; return; } // renderRedeemed ya pintó "Redimido"
    if (latest?.id === charge.id && latest.status === "PAID") { noBonusStep(method); return; }
    if (latest?.id === charge.id && ["EXPIRED", "FAILED"].includes(latest.status)) { expiredStep(method); return; }
    if (charge.expires_at && Date.parse(charge.expires_at) < Date.now() - 5_000) { expiredStep(method); return; }
    pollTimer = window.setTimeout(poll, 2_500);
  };
  clearTimeout(pollTimer);
  pollTimer = window.setTimeout(poll, 2_500);
}
function expiredStep(method: Codi) {
  activeCharge = null;
  setStage(method, "expired", `
    ${iconBubble("alert")}
    <div class="text-[15px] font-medium text-white">El cobro venció</div>
    <p class="text-[12.5px] text-[#9a9aa2] leading-relaxed">No recibimos el pago a tiempo y no se te cobró nada.</p>
    ${primaryButton(`type="button" data-action="${method === "qr" ? "qr-start" : "push-reset"}"`, method === "qr" ? "Generar otro QR" : "Enviar otro cobro")}`);
}
function noBonusStep(method: Codi) {
  activeCharge = null;
  setStage(method, "nobonus", `
    ${iconBubble("check")}
    <div class="text-[15px] font-medium text-white">Pago recibido</div>
    <p class="text-[12.5px] text-[#9a9aa2] leading-relaxed">El cupo de vouchers de hoy se terminó o ese celular ya tenía uno. El centavo queda en tu saldo.</p>`);
}

async function startCodi(method: Codi, phone?: string) {
  if (status?.account?.method) return;
  if (status && !status.codi_open) { soldOutStep(method); return; }
  const other: Codi = method === "qr" ? "push" : "qr";
  if (activeCharge && stageState[other] === "waiting") idleStep(other); // un solo cobro activo a la vez
  activeCharge = null;
  clearTimeout(pollTimer);
  loadingStep(method);
  try {
    const result = await api<{ api_key: string; charge: Charge }>("/v1/early-access/codi", {
      method: "POST", key: storedKey(), body: JSON.stringify({ method, ...(phone ? { phone_mx: phone } : {}) }),
    });
    saveKey(result.api_key, false);
    if (status) status.account = { method: null, expires_at: null, expired: false, balance_mxn: "0", bonus_mxn: null, charge: result.charge };
    waitStep(result.charge, phone);
  } catch (error) {
    errorStep(method, (error as Error).message);
  }
}

document.querySelectorAll<HTMLElement>(".codi-stage[id^='stage-']").forEach((el) => {
  el.addEventListener("click", (event) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>("[data-action]")?.dataset.action;
    if (action === "qr-start") void startCodi("qr");
    else if (action === "qr-reset") idleStep("qr");
    else if (action === "push-reset") {
      if (activeCharge?.method === "push") { activeCharge = null; clearTimeout(pollTimer); }
      idleStep("push");
      setTimeout(() => document.getElementById("push-phone")?.focus(), 60);
    }
  });
  el.addEventListener("submit", (event) => {
    if ((event.target as HTMLElement).id !== "push-form") return;
    event.preventDefault();
    const input = $<HTMLInputElement>("#push-phone");
    const phone = input.value.replace(/\D/g, "");
    if (phone.length !== 10) {
      const err = $("#push-error");
      err.textContent = "Escribe un celular de 10 dígitos.";
      err.classList.remove("hidden");
      input.focus();
      return;
    }
    try { localStorage.setItem("rfl.phone", phone); } catch { /* sin almacenamiento */ }
    void startCodi("push", phone);
  });
});
setInterval(() => {
  document.querySelectorAll<HTMLElement>("[data-clock]").forEach((el) => { el.textContent = countdown(el.dataset.clock || null); });
}, 1_000);

// Celular: pills separadoras (Voucher · QR · Push) que muestran una tarjeta a la vez, con la píldora deslizante M3.
const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-tab]"));
const tabPill = $("#tab-pill");
let activeTab: Method = "voucher";
function placeTabPill() {
  const button = tabs.find((tab) => tab.dataset.tab === activeTab);
  if (!button || !button.offsetWidth) return;
  tabPill.style.width = button.offsetWidth + "px";
  tabPill.style.transform = `translateX(${button.offsetLeft}px)`;
}
function selectTab(method: Method, animate = true) {
  const changed = method !== activeTab;
  activeTab = method;
  tabs.forEach((tab) => {
    const on = tab.dataset.tab === method;
    tab.setAttribute("aria-selected", String(on));
    tab.classList.toggle("text-white", on);
    tab.classList.toggle("text-[#8a8a95]", !on);
  });
  cards().forEach((card) => {
    const on = card.dataset.card === method;
    card.classList.toggle("is-off", !on);
    if (on && animate && changed && !reduceMotion) {
      card.classList.remove("tab-in");
      void card.offsetWidth;
      card.classList.add("tab-in");
    }
  });
  placeTabPill();
}
tabs.forEach((tab) => tab.addEventListener("click", () => selectTab(tab.dataset.tab as Method)));
addEventListener("resize", placeTabPill);
selectTab("voucher", false);
requestAnimationFrame(placeTabPill);

// Voucher dentro de la tarjeta 1.
async function redeemVoucher(code: string) {
  const result = await api<{ api_key: string; balance_mxn: string; expires_at: string | null }>("/v1/vouchers/redeem", {
    method: "POST", body: JSON.stringify({ code }),
  });
  saveKey(result.api_key, true);
  return result;
}
const inlineBox = $<HTMLFormElement>("#inline-voucher-box");
const inlineInput = $<HTMLInputElement>("#inline-voucher-input");
const inlineHint = $("#inline-voucher-hint");
const inlineSubmit = $<HTMLButtonElement>("#inline-voucher-submit");
const hintClass = "text-[12px] leading-relaxed text-center ";
inlineBox.addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = inlineInput.value.trim();
  if (!code) {
    inlineInput.focus();
    inlineHint.textContent = "Escribe tu código de voucher para continuar.";
    inlineHint.className = hintClass + "text-[#b4b4bc]";
    return;
  }
  inlineSubmit.disabled = true;
  inlineHint.textContent = "Canjeando…";
  inlineHint.className = hintClass + "text-[#9a9aa2]";
  try {
    const result = await redeemVoucher(code);
    inlineHint.textContent = `Listo: ${pesos(result.balance_mxn)} MXN en tu saldo.`;
    inlineHint.className = hintClass + "text-[#4ade80] font-digits";
    await refreshStatus();
  } catch (error) {
    inlineHint.textContent = (error as Error).message;
    inlineHint.className = hintClass + "text-[#f87171]";
    inlineSubmit.disabled = false;
  }
});

// Código en el enlace (clabe402.xyz/#CL402-XXXX desde LinkedIn): se llena el campo.
const hashCode = decodeURIComponent(location.hash.slice(1));
if (/^[A-Za-z0-9-]{8,40}$/.test(hashCode)) inlineInput.value = hashCode.toUpperCase();

idleStep("qr");
idleStep("push");
hydrateIcons();
const brand = $("#brand-logo");
brand.addEventListener("mouseenter", runLogoScramble);
runLogoScramble();
startLogoDots($<HTMLCanvasElement>("#logo-dots"), reduceMotion);
void refreshStatus().then(() => {
  // Volver a la página con un cobro pendiente (p. ej. tras aprobar el push en el banco) retoma la espera en su tarjeta.
  const charge = status?.account?.charge;
  if (!status?.account?.method && charge?.status === "PENDING" && charge.method !== "link") waitStep(charge);
});
setInterval(() => { if (status?.account?.method) renderRedeemed(); }, 60_000);

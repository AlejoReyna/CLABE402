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
  const final = 'CLABE<span class="font-digits text-[#e6007e]">402</span>';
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
        html += digit ? `<span class="font-digits text-[#e6007e]">${target[i]}</span>` : `<span class="text-white">${target[i]}</span>`;
      } else {
        const ch = escapeHtml(GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!);
        html += `<span class="${digit ? "font-digits text-[#e6007e]/55" : "font-digits text-white/45"}">${ch}</span>`;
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
    background: target.classList.contains("md-ripple-dark") ? "rgba(255, 255, 255, 0.28)" : "rgba(230, 0, 126, 0.24)",
  });
  target.appendChild(wave);
  setTimeout(() => wave.remove(), 580);
});

// ---------- QR de vista previa de la tarjeta ----------
const PREVIEW = [0, 1, 2, 4, 5, 7, 8, 10, 11, 12, 14, 16, 18, 19, 20, 21, 23, 24];
$("#qr-preview-grid").innerHTML = Array.from({ length: 25 },
  (_, i) => `<div class="${PREVIEW.includes(i) ? "bg-[#0a0a0b]" : "bg-transparent"}"></div>`).join("");

// ---------- estado ----------
let status: Status | null = null;
let pollTimer = 0;
const cards = () => Array.from(document.querySelectorAll<HTMLElement>("[data-card]"));

function hoursLeft(iso: string) {
  const ms = Date.parse(iso) - Date.now();
  if (ms <= 0) return "venció";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return h > 0 ? `vence en ${h} h ${m} min` : `vence en ${m} min`;
}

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
        ${mine && !account!.expired ? `<a href="/chat/" class="md-ripple md-ripple-dark mt-2 h-8 px-3.5 rounded-full bg-[#e6007e] hover:bg-[#ff2e97] text-[12px] font-semibold text-white inline-flex items-center gap-1.5 transition-colors">Abrir chat <span class="arrow-nudge" data-icon="arrow-right" data-size="14"></span></a>` : ""}`;
      hydrateIcons(label);
    }
    const apply = () => {
      card.classList.toggle("is-redeemed", redeemed);
      card.setAttribute("aria-disabled", String(redeemed));
      card.tabIndex = redeemed ? -1 : 0;
    };
    if (reduceMotion) apply(); else setTimeout(apply, index * 75);
  });
  if (used) selectTab(used, false);
  // Cupo del bono por CoDi
  const closed = status && !status.codi_open;
  $("[data-codi-foot]").textContent = closed ? "Cupo de hoy agotado" : "Desde $0.01 MXN";
  $("[data-codi-foot-push]").textContent = closed ? "Cupo de hoy agotado" : "Sin escanear QR";
  if (status) {
    document.querySelectorAll("[data-bonus]").forEach((el) => { el.textContent = pesos(status!.bonus_mxn) + " MXN"; });
    document.querySelectorAll("[data-bonus-plus]").forEach((el) => { el.textContent = "+" + pesos(status!.bonus_mxn) + " MXN"; });
    document.querySelectorAll("[data-bonus-short]").forEach((el) => { el.textContent = pesos(status!.bonus_mxn); });
    document.querySelectorAll("[data-bonus-plus-short]").forEach((el) => {
      el.textContent = "+$" + Number(status!.bonus_mxn).toFixed(0) + " MXN";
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

// ---------- hoja de acción ----------
const modal = $("#method-modal");
const content = $("#modal-content");
let openMethod: Method | null = null;

function setModal(badge: string, title: string, html: string) {
  $("#modal-badge").textContent = badge;
  $("#modal-title").textContent = title;
  content.innerHTML = `<div class="modal-step space-y-4">${html}</div>`;
  hydrateIcons(content);
}
function openModal(method: Method) {
  if (status?.account?.method) return;
  openMethod = method;
  cards().forEach((card) => card.classList.toggle("is-selected", card.dataset.card === method));
  modal.classList.add("is-open");
  modal.setAttribute("aria-hidden", "false");
  if (method === "voucher") voucherStep();
  else if (status && !status.codi_open) soldOutStep(method);
  else if (status?.account?.charge?.status === "PENDING" && status.account.charge.method === method) waitStep(status.account.charge);
  else if (method === "qr") void startCodi("qr");
  else pushStep();
}
function closeModal() {
  openMethod = null;
  clearTimeout(pollTimer);
  modal.classList.remove("is-open");
  modal.setAttribute("aria-hidden", "true");
  cards().forEach((card) => card.classList.remove("is-selected"));
}

const primaryButton = (id: string, label: string) =>
  `<button type="submit" id="${id}" class="md-ripple md-ripple-dark w-full h-10 rounded-full bg-[#e6007e] hover:bg-[#ff2e97] text-[13px] font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-60 disabled:cursor-wait">${label}</button>`;
const errorLine = `<p id="modal-error" class="hidden text-[12px] text-[#f87171] leading-relaxed" role="alert"></p>`;
function showError(message: string) {
  const el = document.getElementById("modal-error");
  if (!el) return;
  el.textContent = message;
  el.classList.remove("hidden");
}

// --- voucher ---
async function redeemVoucher(code: string) {
  const result = await api<{ api_key: string; balance_mxn: string; expires_at: string | null }>("/v1/vouchers/redeem", {
    method: "POST", body: JSON.stringify({ code }),
  });
  saveKey(result.api_key, true);
  return result;
}
function voucherStep() {
  const prefill = ($<HTMLInputElement>("#inline-voucher-input").value || "").trim().toUpperCase();
  setModal("Voucher", "Redimir código", `
    <p class="text-[13px] text-[#9a9aa2] leading-relaxed">Escribe tu código para acreditar saldo y pasar directo al chat. El acceso dura 24 h desde que lo canjeas.</p>
    <form id="modal-voucher" class="space-y-4" novalidate>
      <div>
        <label for="modal-code" class="block text-[12px] text-[#8a8a95] mb-1.5">Código de voucher</label>
        <input id="modal-code" type="text" autocomplete="off" spellcheck="false" maxlength="40" placeholder="CL402-XXXX" value="${escapeHtml(prefill)}"
          class="w-full h-10 px-3.5 rounded-[10px] bg-[#18181b] border border-white/[0.09] font-digits text-[14px] uppercase tracking-wider text-white focus:outline-none focus:border-[#e6007e]/50">
      </div>
      ${errorLine}
      ${primaryButton("modal-voucher-go", "Activar acceso con voucher")}
    </form>`);
  const input = $<HTMLInputElement>("#modal-code");
  setTimeout(() => input.focus(), 60);
  $("#modal-voucher").addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = input.value.trim();
    if (!code) { showError("Escribe tu código de voucher para continuar."); input.focus(); return; }
    const go = $<HTMLButtonElement>("#modal-voucher-go");
    go.disabled = true;
    try {
      const result = await redeemVoucher(code);
      successStep("voucher", result.balance_mxn, result.expires_at);
      await refreshStatus();
    } catch (error) {
      showError((error as Error).message);
      go.disabled = false;
    }
  });
}

// --- QR y push ---
function soldOutStep(method: Method) {
  setModal(method === "qr" ? "CoDi QR" : "CoDi Push", "Cupo de hoy agotado", `
    <p class="text-[13px] text-[#9a9aa2] leading-relaxed">Ya se entregaron los vouchers de ${pesos(status?.bonus_mxn ?? 20)} de hoy. Vuelve mañana o redime un voucher si tienes uno.</p>
    <button type="button" data-close class="w-full h-10 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.08] text-[13px] font-medium text-white transition-colors">Entendido</button>`);
}
function pushStep() {
  let saved = "";
  try { saved = localStorage.getItem("rfl.phone") ?? ""; } catch { /* sin almacenamiento */ }
  setModal("CoDi Push", "Enviar notificación al celular", `
    <p class="text-[13px] text-[#9a9aa2] leading-relaxed">Tu banco recibe una solicitud de cobro por <span class="font-digits text-white">$0.01 MXN</span>. Apruébala y recibes tu voucher de <span class="font-digits text-[#4ade80]">${pesos(status?.bonus_mxn ?? 20)} MXN</span>. Uno por celular.</p>
    <form id="modal-push" class="space-y-4" novalidate>
      <div class="grid grid-cols-3 gap-2">
        <div class="col-span-2">
          <label for="modal-phone" class="block text-[12px] text-[#8a8a95] mb-1.5">Celular (10 dígitos)</label>
          <input id="modal-phone" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="81 0000 0000" value="${escapeHtml(saved)}"
            class="w-full h-10 px-3.5 rounded-[10px] bg-[#18181b] border border-white/[0.09] font-digits text-[14px] text-white focus:outline-none focus:border-[#e6007e]/50">
        </div>
        <div>
          <span class="block text-[12px] text-[#8a8a95] mb-1.5">Monto</span>
          <div class="w-full h-10 px-3 rounded-[10px] bg-[#18181b] border border-white/[0.09] font-digits text-[14px] text-[#ff5cad] flex items-center">$0.01</div>
        </div>
      </div>
      ${errorLine}
      ${primaryButton("modal-push-go", "Enviar notificación CoDi")}
    </form>`);
  const input = $<HTMLInputElement>("#modal-phone");
  setTimeout(() => input.focus(), 60);
  $("#modal-push").addEventListener("submit", (event) => {
    event.preventDefault();
    const phone = input.value.replace(/\D/g, "");
    if (phone.length !== 10) { showError("Escribe un celular de 10 dígitos."); input.focus(); return; }
    try { localStorage.setItem("rfl.phone", phone); } catch { /* sin almacenamiento */ }
    $("#push-masked").textContent = "••• ••• " + phone.slice(-4);
    void startCodi("push", phone);
  });
}

async function startCodi(method: "qr" | "push", phone?: string) {
  if (method === "qr") {
    setModal("CoDi QR", "Recarga desde $0.01 MXN", `
      <div class="flex items-center gap-3 text-[13px] text-[#9a9aa2]"><span class="spin text-[#ff5cad]" data-icon="loader" data-size="16"></span>Generando tu QR CoDi…</div>`);
  } else {
    const go = document.getElementById("modal-push-go") as HTMLButtonElement | null;
    if (go) go.disabled = true;
  }
  try {
    const result = await api<{ api_key: string; charge: Charge }>("/v1/early-access/codi", {
      method: "POST", key: storedKey(), body: JSON.stringify({ method, ...(phone ? { phone_mx: phone } : {}) }),
    });
    saveKey(result.api_key, false);
    if (status) status.account = { method: null, expires_at: null, expired: false, balance_mxn: "0", bonus_mxn: null, charge: result.charge };
    waitStep(result.charge, phone);
  } catch (error) {
    const err = error as Error & { code?: string };
    if (method === "push") {
      showError(err.message);
      const go = document.getElementById("modal-push-go") as HTMLButtonElement | null;
      if (go) go.disabled = false;
      return;
    }
    setModal("CoDi QR", "No se pudo generar el QR", `
      <p class="text-[13px] text-[#f87171] leading-relaxed" role="alert">${escapeHtml(err.message)}</p>
      <button type="button" data-retry="qr" class="w-full h-10 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.08] text-[13px] font-medium text-white transition-colors">Intentar de nuevo</button>`);
  }
}

function countdown(expires: string | null) {
  if (!expires) return "";
  const s = Math.max(0, Math.round((Date.parse(expires) - Date.now()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Espera el pago: muestra el QR real o el aviso del push y consulta el estado cada 2.5 s. */
function waitStep(charge: Charge, phone?: string) {
  const push = charge.method === "push";
  const bonus = pesos(status?.bonus_mxn ?? 20);
  setModal(push ? "CoDi Push" : "CoDi QR", push ? "Aprueba el cobro en tu banco" : "Escanea con tu app bancaria", `
    ${push ? `
    <div class="p-4 rounded-[14px] bg-[#18181b] border border-white/[0.07] space-y-2">
      <div class="flex items-center gap-2"><span class="w-5 h-5 rounded-full bg-[#e6007e]/15 text-[#ff5cad] flex items-center justify-center" data-icon="bell-ring" data-size="12"></span>
        <span class="text-[13px] font-medium text-[#e4e4e7]">Solicitud enviada</span></div>
      <p class="text-[12.5px] text-[#c4c4cc] leading-relaxed">Enviamos un cobro de <span class="font-digits text-[#ff5cad]">$0.01 MXN</span>${phone ? ` a <span class="font-digits text-white">••• ••• ${phone.slice(-4)}</span>` : ""}. Abre la notificación de tu banco y apruébala con Face ID o NIP.</p>
    </div>` : `
    <div class="p-4 rounded-[14px] bg-[#18181b] border border-white/[0.07] flex flex-col items-center gap-3 text-center">
      <img id="qr-img" alt="Código QR CoDi por $0.01 MXN" class="qr-pulse w-[248px] h-[248px] max-w-full aspect-square rounded-[12px] bg-white p-2">
      <div class="space-y-1 text-[12px]">
        <div class="text-white font-medium">Escanea desde tu banco</div>
        <div class="font-digits text-[#ff5cad]">$0.01 MXN · CoDi</div>
        <div class="text-[#71717a]">Recibes un voucher de <span class="font-digits text-[#4ade80]">${bonus}</span> al confirmarse.</div>
      </div>
    </div>`}
    <div class="flex items-center justify-between text-[12px]">
      <span class="flex items-center gap-2 text-[#9a9aa2]"><span class="w-2 h-2 rounded-full bg-[#e6007e] dot-pulse"></span><span id="wait-text">Esperando tu pago…</span></span>
      <span class="font-digits text-[#71717a]" id="wait-clock">${countdown(charge.expires_at)}</span>
    </div>
    <p class="text-[11.5px] text-[#6e6e77] leading-relaxed">Un voucher por persona y celular. El acceso dura 24 h desde que se acredita.</p>`);
  if (!push && charge.qr_payload) {
    void QRCode.toDataURL(charge.qr_payload, { margin: 1, width: 560, errorCorrectionLevel: "M", color: { dark: "#000000", light: "#ffffff" } })
      .then((url) => { const img = document.getElementById("qr-img") as HTMLImageElement | null; if (img) img.src = url; });
  }
  const poll = async () => {
    if (!openMethod) return;
    const clock = document.getElementById("wait-clock");
    if (clock) clock.textContent = countdown(charge.expires_at);
    const current = await refreshStatus();
    const account = current?.account;
    const latest = account?.charge;
    if (account?.method) { successStep(account.method, account.balance_mxn, account.expires_at); return; }
    if (latest?.id === charge.id && latest.status === "PAID") { noBonusStep(); return; }
    if (latest?.id === charge.id && ["EXPIRED", "FAILED"].includes(latest.status)) { expiredStep(push ? "push" : "qr"); return; }
    if (charge.expires_at && Date.parse(charge.expires_at) < Date.now() - 5_000) { expiredStep(push ? "push" : "qr"); return; }
    pollTimer = window.setTimeout(poll, 2_500);
  };
  clearTimeout(pollTimer);
  pollTimer = window.setTimeout(poll, 2_500);
}

function expiredStep(method: "qr" | "push") {
  setModal(method === "qr" ? "CoDi QR" : "CoDi Push", "El cobro venció", `
    <p class="text-[13px] text-[#9a9aa2] leading-relaxed">No recibimos el pago a tiempo. Puedes generar otro; no se te cobró nada.</p>
    <button type="button" data-retry="${method}" class="md-ripple md-ripple-dark w-full h-10 rounded-full bg-[#e6007e] hover:bg-[#ff2e97] text-[13px] font-semibold text-white transition-colors">${method === "qr" ? "Generar otro QR" : "Enviar otra notificación"}</button>`);
}
function noBonusStep() {
  setModal("CoDi", "Pago recibido", `
    <p class="text-[13px] text-[#9a9aa2] leading-relaxed">Tu pago de <span class="font-digits text-white">$0.01</span> llegó, pero el cupo de vouchers de hoy se terminó o ese celular ya tenía uno. El centavo queda en tu saldo.</p>
    <button type="button" data-close class="w-full h-10 rounded-full bg-white/[0.07] hover:bg-white/[0.13] border border-white/[0.08] text-[13px] font-medium text-white transition-colors">Entendido</button>`);
}
function successStep(method: Method, balance: string, expires: string | null) {
  clearTimeout(pollTimer);
  $("#modal-badge").className = "pill-emerald rounded-full px-2.5 py-0.5 text-[11px] font-medium";
  setModal(method === "voucher" ? "Voucher" : "CoDi", "Acceso activado", `
    <div class="flex items-start gap-3">
      <span class="step-check mt-0.5" data-icon="check" data-size="12" data-stroke="3"></span>
      <p class="text-[13px] text-[#d4d4d8] leading-relaxed">Tienes <span class="font-digits text-[#4ade80]">${pesos(balance)} MXN</span> de saldo${expires ? ` hasta el <span class="font-digits text-white">${new Date(expires).toLocaleString("es-MX", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>` : ""}. Úsalo en el chat o conecta tus apps de código.</p>
    </div>
    <a href="/chat/" class="md-ripple md-ripple-dark w-full h-10 rounded-full bg-[#e6007e] hover:bg-[#ff2e97] text-[13px] font-semibold text-white inline-flex items-center justify-center gap-1.5 transition-colors">Abrir chat <span class="arrow-nudge" data-icon="arrow-right" data-size="14"></span></a>`);
}

content.addEventListener("click", (event) => {
  const target = event.target as HTMLElement;
  if (target.closest("[data-close]")) closeModal();
  const retry = target.closest<HTMLElement>("[data-retry]")?.dataset.retry;
  if (retry === "qr") void startCodi("qr");
  else if (retry === "push") pushStep();
});
modal.addEventListener("transitionend", () => {
  if (!modal.classList.contains("is-open")) $("#modal-badge").className = "pill-amber rounded-full px-2.5 py-0.5 text-[11px] font-medium";
});

// ---------- eventos de la página ----------
document.querySelectorAll<HTMLElement>("[data-card]").forEach((card) => {
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.addEventListener("click", (event) => {
    if (card.classList.contains("is-redeemed") || (event.target as HTMLElement).closest("a")) return;
    openModal(card.dataset.card as Method);
  });
  card.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && event.target === card) {
      event.preventDefault();
      card.click();
    }
  });
});
document.querySelectorAll<HTMLElement>("[data-open-modal]").forEach((button) => {
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    openModal(button.dataset.openModal as Method);
  });
});
$("#close-modal-btn").addEventListener("click", closeModal);
modal.addEventListener("click", (event) => { if (event.target === modal) closeModal(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && openMethod) closeModal(); });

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
    if (on && animate && !reduceMotion) {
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

// Voucher dentro de la tarjeta 1: canje directo, sin abrir la hoja.
const inlineBox = $<HTMLFormElement>("#inline-voucher-box");
const inlineInput = $<HTMLInputElement>("#inline-voucher-input");
const inlineHint = $("#inline-voucher-hint");
const inlineSubmit = $<HTMLButtonElement>("#inline-voucher-submit");
inlineBox.addEventListener("click", (event) => event.stopPropagation());
inlineBox.addEventListener("submit", async (event) => {
  event.preventDefault();
  const code = inlineInput.value.trim();
  if (!code) {
    inlineInput.focus();
    inlineHint.textContent = "Escribe tu código de voucher para continuar.";
    inlineHint.className = "text-[12px] text-[#ff5cad] leading-relaxed";
    return;
  }
  inlineSubmit.disabled = true;
  inlineHint.textContent = "Canjeando…";
  inlineHint.className = "text-[12px] text-[#9a9aa2] leading-relaxed";
  try {
    const result = await redeemVoucher(code);
    inlineHint.textContent = `Listo: ${pesos(result.balance_mxn)} MXN en tu saldo.`;
    inlineHint.className = "text-[12px] text-[#4ade80] leading-relaxed font-digits";
    await refreshStatus();
  } catch (error) {
    inlineHint.textContent = (error as Error).message;
    inlineHint.className = "text-[12px] text-[#f87171] leading-relaxed";
    inlineSubmit.disabled = false;
  }
});

// Código en el enlace (clabe402.xyz/#CL402-XXXX desde LinkedIn): se llena el campo.
const hashCode = decodeURIComponent(location.hash.slice(1));
if (/^[A-Za-z0-9-]{8,40}$/.test(hashCode)) inlineInput.value = hashCode.toUpperCase();

hydrateIcons();
const brand = $("#brand-logo");
brand.addEventListener("mouseenter", runLogoScramble);
runLogoScramble();
startLogoDots($<HTMLCanvasElement>("#logo-dots"), reduceMotion);
void refreshStatus().then(() => {
  // Volver a la página con un cobro pendiente (p. ej. tras aprobar el push en el banco) retoma la espera.
  const charge = status?.account?.charge;
  if (!status?.account?.method && charge?.status === "PENDING" && charge.method !== "link") openModal(charge.method);
});
setInterval(() => { if (status?.account?.method) renderRedeemed(); }, 60_000);

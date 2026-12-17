import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/space-grotesk/latin-600.css";
import "./style.css";
import { ic } from "./icons";

// Vista del jurado: solo lee /v1/audit/*. No importa api.ts del panel, así no hay ninguna llamada que escriba.

const GATEWAY = (import.meta.env.VITE_GATEWAY_URL as string | undefined)?.replace(/\/$/, "") ?? "";
const TOKEN = "clabe402.audit_session";

type Tab = "summary" | "payments" | "events" | "ledger" | "status";
type Json = Record<string, unknown>;
type Page<T> = { items: T[]; limit: number; offset: number };
type Payment = {
  ref: string; account: string; kind: string; method: string; amount_mxn: string; status: string;
  created_at: string | null; paid_at: string | null; pey_charge_id: string | null;
  pey_create: { result: string; http_status: number | null; latency_ms: number | null } | null;
  webhooks: number; duplicate_webhooks: number; first_webhook_id: string | null; first_webhook_at: string | null;
  pey_transaction_id: string | null; credit: { amount_mxn: string; at: string | null } | null; logged: boolean; verdict: string;
};
type PeyEvent = {
  id: number; at: string; direction: string; result: string; payment: string | null; account: string | null;
  method: string | null; event_type: string | null; amount_mxn: string | null; http_status: number | null;
  latency_ms: number | null; pey_charge_id: string | null; pey_transaction_id: string | null; webhook_id: string | null;
  webhook_timestamp: string | null; signature_valid: boolean | null; body_sha256: string | null; paid_at: string | null;
};
type LedgerEntry = {
  id: number; at: string; account: string; type: string; kind: string | null; source: string; amount_mxn: string;
  balance_after_mxn: string; payment: string | null; pey_transaction_id: string | null; has_reason: boolean;
};
type Check = { id: string; label: string; ok: boolean; detail: string };

const state = {
  tab: "summary" as Tab,
  label: "",
  expires: "",
  filters: { status: "", method: "", result: "", direction: "", type: "" },
  offset: 0,
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (v: unknown) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const fmtDate = (iso: string | null) => iso
  ? new Date(iso).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" })
  : "—";
const fmtMxn = (d: string | null) => {
  if (d === null) return "—";
  const n = Number(d);
  return "$" + n.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: n !== 0 && Math.abs(n) < 0.01 ? 6 : 2 });
};
const badge = (kind: "green" | "amber" | "rose" | "zinc", label: string) => `<span class="badge badge-${kind}">${esc(label)}</span>`;
const mono = (v: string | null, title = "") => v
  ? `<span class="font-digits text-[12px] text-[#e4e4e7] break-all" ${title ? `title="${esc(title)}"` : ""}>${esc(v)}</span>`
  : `<span class="text-[#52525b]">—</span>`;

function toast(message: string) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => el.remove(), 4200);
}

class AuditError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(GATEWAY + "/v1/audit" + path, { headers: { Authorization: "Bearer " + (sessionStorage.getItem(TOKEN) ?? "") } });
  const body = await res.json().catch(() => null) as { error?: { message?: string } } | null;
  if (!res.ok) throw new AuditError(res.status, body?.error?.message ?? `HTTP ${res.status}`);
  return body as T;
}

const qs = (params: Record<string, string | number>) => {
  const url = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== "" && v !== undefined) url.set(k, String(v));
  const s = url.toString();
  return s ? "?" + s : "";
};

// ---------- Acceso ----------
async function start() {
  const secret = new URLSearchParams(location.hash.slice(1)).get("g");
  if (secret) {
    // El secreto vive solo en el fragmento (#): se quita de la barra de direcciones antes de usarlo.
    history.replaceState(null, "", location.pathname);
    const res = await fetch(GATEWAY + "/v1/audit/auth/exchange", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }),
    });
    const body = await res.json().catch(() => null) as { token?: string; error?: { message?: string } } | null;
    if (!res.ok || !body?.token) return renderLocked(body?.error?.message ?? "El enlace no es válido.");
    sessionStorage.setItem(TOKEN, body.token);
  }
  if (!sessionStorage.getItem(TOKEN)) return renderLocked("Abre el enlace personal que te dio el equipo de Clabe402.");
  try {
    const me = await get<{ label: string; expires_at: string }>("/me");
    state.label = me.label; state.expires = me.expires_at;
    renderShell();
    await load();
  } catch (error) {
    if (error instanceof AuditError && error.status === 401) {
      sessionStorage.removeItem(TOKEN);
      return renderLocked(error.message);
    }
    renderLocked(error instanceof Error ? error.message : "No se pudo abrir la auditoría.");
  }
}

function renderLocked(message: string) {
  $("#app").innerHTML = `<main class="min-h-dvh flex items-center justify-center p-6">
    <section class="bento-surface max-w-md w-full p-6 space-y-3">
      <p class="flex items-center gap-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]">${ic("lock")} Auditoría del jurado</p>
      <h1 class="text-lg text-white font-medium">CLABE<span class="font-digits text-[#9a9aa2]">402</span> · solo lectura</h1>
      <p class="text-sm text-[#9a9aa2]">${esc(message)}</p>
    </section></main>`;
}

// ---------- Shell ----------
const TABS: [Tab, string][] = [
  ["summary", "Resumen"], ["payments", "Cadena de pagos"], ["events", "Registros de pey"], ["ledger", "Ledger e integridad"],
  ["status", "Estado"],
];

function renderShell() {
  $("#app").innerHTML = `<div class="min-h-dvh">
    <header class="border-b border-white/[0.06] px-4 sm:px-8 py-4 flex flex-wrap items-center gap-3">
      <div class="flex-1 min-w-[14rem]">
        <p class="text-[15px] font-medium text-white">CLABE<span class="font-digits text-[#9a9aa2]">402</span> · Auditoría del jurado</p>
        <p class="text-xs text-[#71717a]">${esc(state.label)} · solo lectura · la sesión vence ${fmtDate(state.expires)}</p>
      </div>
      ${badge("green", "Datos en vivo de producción")}
      <button type="button" data-action="logout" class="md-ripple btn-ghost h-8 px-3 text-[12px] inline-flex items-center gap-1.5">${ic("logout")} Salir</button>
    </header>
    <nav class="px-4 sm:px-8 pt-4 flex flex-wrap gap-2" role="tablist">
      ${TABS.map(([id, label]) => `<button type="button" role="tab" data-tab="${id}" aria-selected="${state.tab === id}"
        class="nav-item h-9 px-3.5 text-[13px] rounded-[10px] ${state.tab === id ? "is-active" : ""}">${label}</button>`).join("")}
    </nav>
    <main id="view" class="px-4 sm:px-8 py-5 space-y-4"><p class="text-sm text-[#71717a]">Cargando…</p></main>
    <footer class="px-4 sm:px-8 pb-8 text-xs text-[#52525b] max-w-4xl">Las cuentas aparecen como alias anónimos. No se muestran correos,
      teléfonos, notas, códigos de voucher ni datos bancarios. Cada consulta queda registrada.</footer>
  </div>`;
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach((b) => b.addEventListener("click", () => {
    state.tab = b.dataset.tab as Tab; state.offset = 0; renderShell(); void load();
  }));
  document.querySelector("[data-action=logout]")?.addEventListener("click", async () => {
    await fetch(GATEWAY + "/v1/audit/auth/logout", {
      method: "POST", headers: { Authorization: "Bearer " + (sessionStorage.getItem(TOKEN) ?? "") } }).catch(() => undefined);
    sessionStorage.removeItem(TOKEN);
    renderLocked("Sesión cerrada. Abre tu enlace otra vez para volver.");
  });
}

async function load() {
  const view = $("#view");
  try {
    if (state.tab === "summary") view.innerHTML = renderSummary(await get<Json>("/summary"));
    if (state.tab === "payments") view.innerHTML = renderPayments(await get<Page<Payment>>("/payments" + qs({
      status: state.filters.status, method: state.filters.method, result: state.filters.result, offset: state.offset, limit: 50 })));
    if (state.tab === "events") view.innerHTML = renderEvents(await get<Page<PeyEvent>>("/pey-events" + qs({
      direction: state.filters.direction, result: state.filters.result, offset: state.offset, limit: 50 })));
    if (state.tab === "ledger") {
      const [ledger, integrity] = await Promise.all([
        get<Page<LedgerEntry>>("/ledger" + qs({ type: state.filters.type, offset: state.offset, limit: 50 })),
        get<{ checks: Check[]; generated_at: string }>("/integrity")]);
      view.innerHTML = renderIntegrity(integrity) + renderLedger(ledger);
    }
    if (state.tab === "status") view.innerHTML = renderStatus(await get<Json>("/status"));
    bindView();
  } catch (error) {
    if (error instanceof AuditError && error.status === 401) {
      sessionStorage.removeItem(TOKEN);
      return renderLocked(error.message);
    }
    view.innerHTML = `<p class="text-sm text-[#f87171]">${esc(error instanceof Error ? error.message : "No se pudo cargar.")}</p>`;
  }
}

function bindView() {
  document.querySelectorAll<HTMLSelectElement>("[data-filter]").forEach((select) => select.addEventListener("change", () => {
    state.filters[select.dataset.filter as keyof typeof state.filters] = select.value;
    state.offset = 0; void load();
  }));
  document.querySelectorAll<HTMLElement>("[data-page]").forEach((b) => b.addEventListener("click", () => {
    state.offset = Math.max(0, state.offset + Number(b.dataset.page)); void load();
  }));
  document.querySelectorAll<HTMLElement>("[data-export]").forEach((b) => b.addEventListener("click", () => { void exportView(b.dataset.export!, b.dataset.format!); }));
  document.querySelectorAll<HTMLElement>("[data-ref]").forEach((row) => row.addEventListener("click", () => { void openPayment(row.dataset.ref!); }));
}

async function exportView(view: string, format: string) {
  try {
    const res = await fetch(GATEWAY + "/v1/audit/export" + qs({ view, format, ...(view === "payments"
      ? { status: state.filters.status, method: state.filters.method, result: state.filters.result }
      : view === "pey-events" ? { direction: state.filters.direction, result: state.filters.result } : { type: state.filters.type }) }),
    { headers: { Authorization: "Bearer " + (sessionStorage.getItem(TOKEN) ?? "") } });
    if (!res.ok) throw new Error("No se pudo exportar.");
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; a.download = `clabe402-${view}.${format}`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { toast(error instanceof Error ? error.message : "No se pudo exportar."); }
}

// ---------- Vistas ----------
const card = (label: string, body: string, extra = "") => `<article class="bento-surface p-5 space-y-2 ${extra}">
  <p class="text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]">${label}</p>${body}</article>`;
const big = (value: string, sub = "") => `<p class="font-digits text-2xl text-white tnum">${value}</p>${sub ? `<p class="text-xs text-[#71717a]">${sub}</p>` : ""}`;
const select = (key: keyof typeof state.filters, label: string, options: [string, string][]) => `
  <label class="text-xs text-[#71717a] inline-flex items-center gap-2">${label}
    <select data-filter="${key}" class="input !h-8 !py-0 !w-auto text-[13px]">
      <option value="">Todos</option>${options.map(([v, l]) => `<option value="${v}" ${state.filters[key] === v ? "selected" : ""}>${l}</option>`).join("")}
    </select></label>`;
const exportButtons = (view: string) => `<span class="flex gap-2 ml-auto">
  <button type="button" data-export="${view}" data-format="csv" class="md-ripple btn-ghost h-8 px-3 text-[12px] inline-flex items-center gap-1.5">${ic("download")} CSV</button>
  <button type="button" data-export="${view}" data-format="json" class="md-ripple btn-ghost h-8 px-3 text-[12px] inline-flex items-center gap-1.5">${ic("download")} JSON</button></span>`;
const pager = (page: Page<unknown>) => `<div class="flex items-center gap-2 justify-end text-xs text-[#71717a] p-3">
  <span>Filas ${page.offset + (page.items.length ? 1 : 0)}–${page.offset + page.items.length}</span>
  <button type="button" data-page="-${page.limit}" class="btn-ghost h-7 px-2.5" ${page.offset ? "" : "disabled"}>Anterior</button>
  <button type="button" data-page="${page.limit}" class="btn-ghost h-7 px-2.5" ${page.items.length < page.limit ? "disabled" : ""}>Siguiente</button></div>`;
const table = (head: string[], rows: string[], empty: string) => `<div class="table-wrap scroll-thin"><table class="row-normal">
  <thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead>
  <tbody>${rows.length ? rows.join("") : `<tr><td colspan="${head.length}" class="!py-6 text-center text-[#71717a]">${empty}</td></tr>`}</tbody></table></div>`;

const RESULT_LABEL: Record<string, string> = {
  created: "cobro creado", rejected: "pey rechazó", timeout: "sin respuesta", error: "error",
  credited: "acreditado", duplicate: "duplicado", unauthorized: "firma inválida", invalid: "inválido",
  mismatch: "monto distinto", unmatched: "sin cobro", ignored: "ignorado",
};
const resultBadge = (r: string) => badge(r === "credited" || r === "created" ? "green"
  : r === "duplicate" || r === "ignored" ? "zinc" : r === "timeout" ? "amber" : "rose", RESULT_LABEL[r] ?? r);
const verdictBadge = (v: string) => badge(v === "completo" || v.startsWith("pagado, financia") ? "green"
  : v === "sin pagar" || v === "creando" ? "zinc" : "rose", v);
const KIND_LABEL: Record<string, string> = {
  SELF_TOPUP: "Recarga", FUND_MY_TOKENS: "Regalo", VOUCHER_FUND: "Lote de vouchers", EARLY_ACCESS: "Acceso anticipado",
};

function renderSummary(s: Json) {
  const charges = s.charges as { status: string; kind: string; method: string; count: number; amount_mxn: string }[];
  const events = s.pey_events as { direction: string; result: string; count: number }[];
  const usage = s.usage as { requests: number; prompt_tokens: number; completion_tokens: number; billed_mxn: string };
  const by = (status: string) => charges.filter((c) => c.status === status).reduce((n, c) => n + c.count, 0);
  const sumEvents = (direction: string) => events.filter((e) => e.direction === direction).reduce((n, e) => n + e.count, 0);
  const methods = ["qr", "push", "link"].map((m) => {
    const rows = charges.filter((c) => c.status === "PAID" && c.method === m);
    return `<li class="flex justify-between"><span>${m === "qr" ? "QR CoDi" : m === "push" ? "Cobro al celular" : "Enlace"}</span>
      <span class="font-digits">${rows.reduce((n, c) => n + c.count, 0)} · ${fmtMxn(String(rows.reduce((n, c) => n + Number(c.amount_mxn), 0)))}</span></li>`;
  }).join("");
  return `<div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
    ${card("Pagado por CoDi", big(fmtMxn(s.paid_total_mxn as string), `${s.paid_count as number} cobros pagados`))}
    ${card("Cobros creados en pey", big(String(by("PAID") + by("PENDING") + by("EXPIRED")), `${by("FAILED")} rechazados · ${by("PENDING")} esperando pago`))}
    ${card("Webhooks recibidos", big(String(sumEvents("inbound_webhook")), s.log_since ? "registro desde " + fmtDate(s.log_since as string) : "el registro empieza con el primer pago"))}
    ${card("Uso del modelo", big(usage.requests.toLocaleString("es-MX"), `${(usage.prompt_tokens + usage.completion_tokens).toLocaleString("es-MX")} tokens · ${fmtMxn(usage.billed_mxn)} cobrados`))}
  </div>
  <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
    ${card("Pagos por método", `<ul class="text-sm text-[#d4d4d8] space-y-1.5">${methods}</ul>`)}
    ${card("Resultado de cada llamada a pey", `<ul class="text-sm text-[#d4d4d8] space-y-1.5">${events.length ? events
    .sort((a, b) => b.count - a.count).map((e) => `<li class="flex justify-between gap-3"><span>${e.direction === "outbound_create" ? "Cobro pedido" : "Webhook"} · ${resultBadge(e.result)}</span>
      <span class="font-digits">${e.count}</span></li>`).join("") : `<li class="text-[#71717a]">Aún no hay llamadas registradas.</li>`}</ul>`)}
  </div>
  <p class="text-xs text-[#71717a]">${s.accounts as number} cuentas · generado ${fmtDate(s.generated_at as string)}. Cobros pagados antes de que empezara el registro aparecen en la cadena con los ids que guardó el ledger.</p>`;
}

function renderPayments(page: Page<Payment>) {
  const rows = page.items.map((p) => `<tr class="data-row" data-row-clickable data-ref="${esc(p.ref)}">
    <td>${fmtDate(p.created_at)}</td>
    <td>${esc(KIND_LABEL[p.kind] ?? p.kind)}<br><span class="text-xs text-[#71717a]">${esc(p.method)} · ${mono(p.account)}</span></td>
    <td class="font-digits tnum">${fmtMxn(p.amount_mxn)}</td>
    <td>${mono(p.pey_charge_id)}</td>
    <td>${p.pey_create ? resultBadge(p.pey_create.result) : `<span class="text-xs text-[#71717a]">antes del registro</span>`}</td>
    <td>${p.webhooks ? `${p.webhooks} ${p.duplicate_webhooks ? `<span class="text-xs text-[#71717a]">(${p.duplicate_webhooks} dup.)</span>` : ""}` : p.first_webhook_id ? "1" : "—"}</td>
    <td>${p.credit ? `<span class="font-digits">${fmtMxn(p.credit.amount_mxn)}</span>` : "—"}</td>
    <td>${verdictBadge(p.verdict)}</td></tr>`);
  return `<section class="bento-surface overflow-hidden">
    <div class="flex flex-wrap items-center gap-3 p-4">
      ${select("status", "Estado", [["PAID", "Pagado"], ["PENDING", "Esperando"], ["EXPIRED", "Expirado"], ["FAILED", "Rechazado"]])}
      ${select("method", "Método", [["qr", "QR"], ["push", "Celular"], ["link", "Enlace"]])}
      ${select("result", "Resultado pey", Object.entries(RESULT_LABEL))}
      ${exportButtons("payments")}
    </div>
    <p class="px-4 pb-3 text-xs text-[#71717a]">Cada fila une el cobro que pedimos a pey, los webhooks firmados que llegaron y el abono en el ledger. Toca una fila para ver su línea de tiempo.</p>
    ${table(["Creado", "Tipo", "Monto", "Id de cobro en pey", "Respuesta de pey", "Webhooks", "Abono", "Cadena"], rows, "Sin cobros con estos filtros.")}
    ${pager(page)}</section>`;
}

async function openPayment(ref: string) {
  try {
    const d = await get<{ payment: Payment; events: PeyEvent[]; ledger: LedgerEntry[];
      first_usage_after: { at: string; model: string; tokens: number; billed_mxn: string } | null }>("/payments/" + encodeURIComponent(ref));
    const p = d.payment;
    const step = (when: string | null, title: string, body: string, ok = true) => `<li class="relative pl-6 pb-4 border-l border-white/[0.08] last:border-transparent">
      <span class="absolute -left-[5px] top-1 w-2.5 h-2.5 rounded-full ${ok ? "bg-[#22c55e]" : "bg-[#f87171]"}"></span>
      <p class="text-xs text-[#71717a]">${fmtDate(when)}</p><p class="text-sm text-white">${title}</p><div class="text-xs text-[#9a9aa2] space-y-0.5">${body}</div></li>`;
    const steps = [
      step(p.created_at, "Clabe402 pidió el cobro a pey", `${esc(KIND_LABEL[p.kind] ?? p.kind)} · ${esc(p.method)} · ${fmtMxn(p.amount_mxn)}`),
      ...d.events.map((e) => e.direction === "outbound_create"
        ? step(e.at, "pey respondió: " + (RESULT_LABEL[e.result] ?? e.result),
          `HTTP ${e.http_status ?? "—"} · ${e.latency_ms ?? "—"} ms · id ${mono(e.pey_charge_id)}`, e.result === "created")
        : step(e.at, "Webhook de pey: " + (RESULT_LABEL[e.result] ?? e.result), `
          <p>webhook-id ${mono(e.webhook_id)} · firma ${e.signature_valid ? "válida" : "inválida"}</p>
          <p>transactionId ${mono(e.pey_transaction_id)} · pagado ${fmtDate(e.paid_at)}</p>
          <p>SHA-256 del cuerpo ${mono(e.body_sha256)}</p>`, e.result === "credited" || e.result === "duplicate")),
      ...(!p.logged && p.first_webhook_id ? [step(p.paid_at, "Webhook de pey (registrado en el ledger)",
        `webhook-id ${mono(p.first_webhook_id)} · transactionId ${mono(p.pey_transaction_id)}`)] : []),
      ...d.ledger.map((l) => step(l.at, l.type === "TOPUP_CODI" ? "Abono en el ledger" : "Bono en el ledger",
        `${fmtMxn(l.amount_mxn)} · saldo después ${fmtMxn(l.balance_after_mxn)} · movimiento #${l.id}`)),
      ...(d.first_usage_after ? [step(d.first_usage_after.at, "Primer uso del modelo después del abono",
        `${esc(d.first_usage_after.model)} · ${d.first_usage_after.tokens} tokens · ${fmtMxn(d.first_usage_after.billed_mxn)}`)] : []),
    ];
    const root = document.createElement("div");
    root.className = "modal-backdrop is-open";
    root.innerHTML = `<section role="dialog" aria-modal="true" class="modal-panel w-full max-w-xl rounded-[20px] bg-[#121214] border border-white/[0.1] shadow-2xl max-h-[92dvh] overflow-y-auto scroll-thin p-5 space-y-4">
      <header class="flex items-start gap-3"><div class="flex-1"><h2 class="text-[15px] text-white font-medium">${esc(p.ref)}</h2>
        <p class="text-xs text-[#71717a]">${mono(p.account)} · ${verdictBadge(p.verdict)}</p></div>
        <button type="button" data-close class="btn-ghost w-8 h-8 inline-flex items-center justify-center" aria-label="Cerrar">${ic("x")}</button></header>
      <ol>${steps.join("")}</ol>
      <p class="text-xs text-[#71717a]">Con el id de cobro y el transactionId, pey puede confirmar este pago en su propio panel.</p></section>`;
    document.body.append(root);
    const close = () => root.remove();
    root.addEventListener("mousedown", (e) => { if (e.target === root) close(); });
    root.querySelector("[data-close]")?.addEventListener("click", close);
  } catch (error) { toast(error instanceof Error ? error.message : "No se pudo abrir el cobro."); }
}

function renderEvents(page: Page<PeyEvent>) {
  const rows = page.items.map((e) => `<tr class="data-row">
    <td>${fmtDate(e.at)}</td>
    <td>${e.direction === "outbound_create" ? "Cobro pedido" : "Webhook"}<br><span class="text-xs text-[#71717a]">${esc(e.event_type ?? e.method ?? "")}</span></td>
    <td>${resultBadge(e.result)}</td>
    <td class="font-digits tnum">${fmtMxn(e.amount_mxn)}</td>
    <td>${e.direction === "outbound_create" ? `HTTP ${e.http_status ?? "—"} · ${e.latency_ms ?? "—"} ms` : e.signature_valid ? badge("green", "firma válida") : badge("rose", "firma inválida")}</td>
    <td>${mono(e.pey_charge_id)}<br>${mono(e.pey_transaction_id)}</td>
    <td>${mono(e.webhook_id)}</td>
    <td>${e.payment ? `<button type="button" class="underline text-[12px] text-[#e4e4e7]" data-ref="${esc(e.payment)}">${esc(e.payment)}</button>` : "—"}</td></tr>`);
  return `<section class="bento-surface overflow-hidden">
    <div class="flex flex-wrap items-center gap-3 p-4">
      ${select("direction", "Tipo", [["outbound_create", "Cobros pedidos"], ["inbound_webhook", "Webhooks"]])}
      ${select("result", "Resultado", Object.entries(RESULT_LABEL))}
      ${exportButtons("pey-events")}
    </div>
    <p class="px-4 pb-3 text-xs text-[#71717a]">Cada llamada a pey, aunque no haya abonado nada: firmas inválidas, duplicados y rechazos incluidos. No se guarda el cuerpo del webhook, solo su huella SHA-256.</p>
    ${table(["Hora", "Llamada", "Resultado", "Monto", "Detalle", "Id de cobro / transactionId", "webhook-id", "Cobro"], rows, "Aún no hay registros.")}
    ${pager(page)}</section>`;
}

function renderIntegrity(r: { checks: Check[]; generated_at: string }) {
  return `<section class="bento-surface p-5 space-y-3">
    <p class="text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]">Pruebas de integridad · ${fmtDate(r.generated_at)}</p>
    <ul class="grid grid-cols-1 md:grid-cols-2 gap-2">${r.checks.map((c) => `<li class="flex items-start gap-2 text-sm">
      <span class="mt-0.5 ${c.ok ? "text-[#4ade80]" : "text-[#f87171]"}">${ic(c.ok ? "check" : "x")}</span>
      <span><span class="text-white">${esc(c.label)}</span><br><span class="text-xs text-[#71717a]">${esc(c.detail)}</span></span></li>`).join("")}</ul>
    <p class="text-xs text-[#71717a]">Se calculan en este momento sobre la base de datos de producción, dentro de una transacción de solo lectura.</p></section>`;
}

function renderLedger(page: Page<LedgerEntry>) {
  const rows = page.items.map((l) => `<tr class="data-row">
    <td class="font-digits">#${l.id}</td><td>${fmtDate(l.at)}</td><td>${mono(l.account)}</td>
    <td>${esc(l.type)}${l.kind ? `<br><span class="text-xs text-[#71717a]">${esc(l.kind)}</span>` : ""}${l.has_reason ? `<br><span class="text-xs text-[#71717a]">con motivo interno</span>` : ""}</td>
    <td class="font-digits tnum ${l.amount_mxn.startsWith("-") ? "text-[#f87171]" : "text-[#4ade80]"}">${fmtMxn(l.amount_mxn)}</td>
    <td class="font-digits tnum">${fmtMxn(l.balance_after_mxn)}</td>
    <td>${l.payment ? `<button type="button" class="underline text-[12px] text-[#e4e4e7]" data-ref="${esc(l.payment)}">${esc(l.payment)}</button>` : esc(l.source)}</td>
    <td>${mono(l.pey_transaction_id)}</td></tr>`);
  return `<section class="bento-surface overflow-hidden">
    <div class="flex flex-wrap items-center gap-3 p-4">
      ${select("type", "Tipo", [["TOPUP_CODI", "Recarga CoDi"], ["USAGE_LLM", "Uso del modelo"], ["ADJUSTMENT", "Ajuste"], ["ADMIN_ADJUST", "Ajuste del admin"]])}
      ${exportButtons("ledger")}
    </div>
    ${table(["#", "Hora", "Cuenta", "Tipo", "Monto", "Saldo después", "Origen", "transactionId de pey"], rows, "Sin movimientos.")}
    ${pager(page)}</section>`;
}

function renderStatus(s: Json) {
  const gpu = s.gpu as {
    state: string; checked_at: string; reason?: string; provider?: string; gpu?: string | null; region?: string | null;
    service?: string | null; model?: string; instances?: number | null; min_instances?: number | null;
    read_error?: string | null;
  } | null;
  // Where the GPU runs (Google Cloud Run in production since 15 dic) and what it serves, then when it was read.
  const where = gpu ? [gpu.provider, gpu.gpu, gpu.region].filter(Boolean).map((v) => esc(String(v))).join(" · ") : "";
  const detail = gpu ? [
    gpu.service ? "servicio " + esc(gpu.service) : "",
    gpu.model ? "modelo " + esc(gpu.model) : "",
    typeof gpu.instances === "number" ? gpu.instances + (gpu.instances === 1 ? " instancia" : " instancias")
      + (typeof gpu.min_instances === "number" ? " (mínimo " + gpu.min_instances + ")" : "") : "",
    gpu.reason === "cloud_permission" ? "sin acceso de lectura a Google Cloud"
      : gpu.read_error ? "lectura parcial de Google (" + esc(gpu.read_error) + ")" : "",
  ].filter(Boolean).join(" · ") : "";
  const gpuSub = [where, detail,
    gpu ? "consultada " + fmtDate(gpu.checked_at) + ", esta vista no la enciende" : "esta vista no la enciende"]
    .filter(Boolean).join("<br>");
  const errors = s.errors_24h as { total: number; rows: { route: string; status: number; code: string | null; count: number; last_at: string }[] };
  return `<div class="grid grid-cols-1 md:grid-cols-3 gap-4">
    ${card("Servicio", big(s.health === "ok" ? "En línea" : "Sin respuesta", "/health"))}
    ${card("Modelo", big(esc(s.model), ""))}
    ${card("GPU", big(esc(gpu?.state ?? "sin dato"), gpuSub))}
  </div>
  ${card("Errores de la API · últimas 24 h", `<p class="text-sm text-[#d4d4d8]">${errors.total} respuestas con error</p>
    ${table(["Ruta", "HTTP", "Código", "Veces", "Última"], errors.rows.map((r) => `<tr class="data-row"><td class="font-digits">${esc(r.route)}</td>
      <td>${r.status}</td><td>${esc(r.code ?? "—")}</td><td>${r.count}</td><td>${fmtDate(r.last_at)}</td></tr>`), "Sin errores.")}`)}`;
}

void start();

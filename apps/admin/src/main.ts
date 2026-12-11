import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./style.css";
import { ic } from "./icons";
import type { IconName } from "./icons";
import {
  api, ApiError, clearKey, getKey, hasKey, setKey,
} from "./api";
import type {
  AdminAccount, AdminCharge, AdminConfig, AdminErrors, AdminLedger, AdminVoucher,
} from "./api";

type View = "accounts" | "vouchers" | "charges" | "ledger" | "config";
type Row = AdminAccount | AdminVoucher | AdminCharge | AdminLedger;

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) =>
  root.querySelector(sel) as T;
const esc = (v: unknown) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const fmtDate = (iso: string | null) => iso
  ? new Date(iso).toLocaleString("es-MX", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })
  : "—";
const fmtMxn = (decimal: string) => {
  const n = Number(decimal);
  return Number.isFinite(n) ? "$" + n.toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "$" + decimal;
};
const monogram = (label: string) => {
  const clean = label.replace(/[^A-Za-z0-9]/g, "");
  return (clean.slice(0, 2) || "?").toUpperCase().padEnd(2, "·").slice(0, 2);
};
const AVATAR_GRADIENTS = [
  "from-violet-500 to-indigo-500", "from-emerald-400 to-teal-500", "from-amber-400 to-orange-500",
  "from-sky-400 to-blue-500", "from-rose-400 to-pink-500", "from-cyan-400 to-sky-500",
];
const avatarCls = (label: string) =>
  "bg-gradient-to-br " + AVATAR_GRADIENTS[Math.abs([...label].reduce((a, ch) => a + ch.charCodeAt(0), 0)) % AVATAR_GRADIENTS.length];

function badge(kind: "violet" | "green" | "amber" | "rose" | "zinc" | "sky", label: string) {
  return `<span class="badge badge-${kind}">${esc(label)}</span>`;
}
function accountStatusBadge(a: AdminAccount) {
  if (a.status === "paused") return badge("amber", "Pausado");
  if (BigInt(a.balance_micros) < BigInt(Math.round(Number(a.low_balance_threshold_mxn) * 1e6))) return badge("amber", "Saldo bajo");
  return badge("green", "Activo");
}
function accountState(a: AdminAccount): "emerald" | "amber" | "rose" {
  if (a.status === "paused") return "rose";
  if (BigInt(a.balance_micros) < BigInt(Math.round(Number(a.low_balance_threshold_mxn) * 1e6))) return "amber";
  return "emerald";
}
function voucherStatusBadge(v: AdminVoucher) {
  if (new Date(v.expires_at).getTime() < Date.now() && v.redemptions < v.max_redemptions) return badge("rose", "Expirado");
  if (v.status === "paused") return badge("amber", "Pausado");
  if (v.redemptions >= v.max_redemptions) return badge("zinc", "Agotado");
  return badge("violet", "Activa");
}
function chargeStatusBadge(c: AdminCharge) {
  const map: Record<string, ["violet" | "green" | "amber" | "rose" | "zinc" | "sky", string]> = {
    PAID: ["green", "PAID"], PENDING: ["amber", "PENDING"], CREATING: ["amber", "PENDING"],
    EXPIRED: ["zinc", "EXPIRED"], FAILED: ["rose", "FAILED"],
  };
  const [kind, label] = map[c.status] ?? ["zinc", c.status];
  return badge(kind, label);
}
function typeBadge(type: string) {
  const map: Record<string, ["violet" | "green" | "amber" | "rose" | "zinc" | "sky", string]> = {
    FUND_MY_TOKENS: ["violet", "Fund My Tokens"],
    SELF_TOPUP: ["green", "CREDIT_CODI"],
    VOUCHER_FUND: ["sky", "VOUCHER_REDEEM"],
    TOPUP_CODI: ["green", "TOPUP_CODI"],
    USAGE_LLM: ["amber", "DEBIT_USAGE"],
    ADMIN_ADJUST: ["zinc", "ADMIN_ADJUST"],
    ADJUSTMENT: ["zinc", "ADJUSTMENT"],
    GIFT_RECEIVED: ["violet", "GIFT_RECEIVED"],
  };
  const [kind, label] = map[type] ?? ["zinc", type];
  return badge(kind, label);
}

type Column = { key: string; label: string; render: (row: Row) => string; plain: (row: Row) => string };
const openRowBtn = (label: string, sub?: string) =>
  `<button type="button" class="text-left min-w-0 group" data-open-row title="Ver detalle">
     <span class="block truncate font-medium text-zinc-900 group-hover:text-violet-700">${label}</span>
     ${sub ? `<span class="block truncate text-xs text-zinc-400">${sub}</span>` : ""}
   </button>`;

const VIEWS: Record<Exclude<View, "config">, {
  title: string; icon: IconName; cta: string;
  columns: Column[];
  filters: { value: string; label: string; test: (row: Row) => boolean }[];
  sorts: { value: string; label: string }[];
}> = {
  accounts: {
    title: "Cuentas", icon: "users", cta: "+ Nueva cuenta",
    columns: [
      { key: "cuenta", label: "Cuenta", plain: (r) => `@${(r as AdminAccount).handle}`,
        render: (r) => { const a = r as AdminAccount; return openRowBtn(`<span class="font-mono">@${esc(a.handle)}</span>`, esc(a.name ?? a.email ?? "")); } },
      { key: "correo", label: "Correo", plain: (r) => (r as AdminAccount).email ?? "",
        render: (r) => `<span class="text-zinc-600">${esc((r as AdminAccount).email ?? "—")}</span>` },
      { key: "saldo", label: "Saldo MXN", plain: (r) => (r as AdminAccount).balance_mxn,
        render: (r) => `<span class="font-mono tnum font-medium text-zinc-900">${fmtMxn((r as AdminAccount).balance_mxn)}</span>` },
      { key: "micros", label: "Micropesos", plain: (r) => (r as AdminAccount).balance_micros,
        render: (r) => `<span class="font-mono tnum text-xs text-zinc-500">${esc((r as AdminAccount).balance_micros)}</span>` },
      { key: "routing", label: "Routing", plain: (r) => (r as AdminAccount).routing_mode,
        render: (r) => (r as AdminAccount).routing_mode === "auto_saver" ? badge("violet", "auto_saver") : badge("zinc", "manual") },
      { key: "estado", label: "Estado", plain: (r) => (r as AdminAccount).status,
        render: (r) => accountStatusBadge(r as AdminAccount) },
      { key: "creada", label: "Creada", plain: (r) => (r as AdminAccount).created_at,
        render: (r) => `<span class="text-zinc-500 whitespace-nowrap">${fmtDate((r as AdminAccount).created_at)}</span>` },
    ],
    filters: [
      { value: "all", label: "Todas", test: () => true },
      { value: "active", label: "Activas", test: (r) => (r as AdminAccount).status === "active" },
      { value: "paused", label: "Pausadas", test: (r) => (r as AdminAccount).status === "paused" },
      { value: "low", label: "Saldo bajo", test: (r) => accountState(r as AdminAccount) === "amber" },
      { value: "auto_saver", label: "auto_saver", test: (r) => (r as AdminAccount).routing_mode === "auto_saver" },
      { value: "manual", label: "manual", test: (r) => (r as AdminAccount).routing_mode === "manual" },
    ],
    sorts: [
      { value: "recent", label: "Más recientes" }, { value: "az", label: "Handle A–Z" },
      { value: "balance-desc", label: "Saldo: mayor primero" }, { value: "balance-asc", label: "Saldo: menor primero" },
    ],
  },
  vouchers: {
    title: "Vouchers", icon: "ticket", cta: "+ Crear voucher",
    columns: [
      { key: "codigo", label: "Hash SHA-256 (no redimible)", plain: (r) => (r as AdminVoucher).code_hash,
        render: (r) => { const v = r as AdminVoucher; return openRowBtn(`<span class="font-mono">sha256:${esc(v.code_hash.slice(0, 8))}…</span>`, esc(v.campaign) + " · el código solo se ve al crear"); } },
      { key: "campana", label: "Campaña", plain: (r) => (r as AdminVoucher).campaign,
        render: (r) => `<span class="meta-chip">${esc((r as AdminVoucher).campaign)}</span>` },
      { key: "monto", label: "Monto", plain: (r) => (r as AdminVoucher).amount_mxn,
        render: (r) => `<span class="font-mono tnum">${fmtMxn((r as AdminVoucher).amount_mxn)}</span>` },
      { key: "usos", label: "Usos", plain: (r) => `${(r as AdminVoucher).redemptions}/${(r as AdminVoucher).max_redemptions}`,
        render: (r) => { const v = r as AdminVoucher; return `<span class="font-mono tnum text-zinc-600">${v.redemptions}/${v.max_redemptions}</span>`; } },
      { key: "estado", label: "Estado", plain: (r) => (r as AdminVoucher).status,
        render: (r) => voucherStatusBadge(r as AdminVoucher) },
      { key: "expira", label: "Expira", plain: (r) => (r as AdminVoucher).expires_at,
        render: (r) => `<span class="text-zinc-500 whitespace-nowrap">${fmtDate((r as AdminVoucher).expires_at)}</span>` },
      { key: "creado", label: "Creado", plain: (r) => (r as AdminVoucher).created_at,
        render: (r) => `<span class="text-zinc-500 whitespace-nowrap">${fmtDate((r as AdminVoucher).created_at)}</span>` },
    ],
    filters: [
      { value: "all", label: "Todos", test: () => true },
      { value: "active", label: "Activos", test: (r) => (r as AdminVoucher).status === "active" },
      { value: "paused", label: "Pausados", test: (r) => (r as AdminVoucher).status === "paused" },
      { value: "expired", label: "Expirados", test: (r) => new Date((r as AdminVoucher).expires_at).getTime() < Date.now() },
      { value: "exhausted", label: "Agotados", test: (r) => (r as AdminVoucher).redemptions >= (r as AdminVoucher).max_redemptions },
    ],
    sorts: [
      { value: "recent", label: "Más recientes" }, { value: "amount-desc", label: "Monto: mayor primero" },
      { value: "expires", label: "Expiración próxima" },
    ],
  },
  charges: {
    title: "Cobros CoDi", icon: "receipt", cta: "Cobros",
    columns: [
      { key: "cobro", label: "Cobro", plain: (r) => (r as AdminCharge).id,
        render: (r) => { const c = r as AdminCharge; return openRowBtn(`<span class="font-mono">${esc(c.id.slice(0, 8))}…</span>`, esc(c.handle ? "@" + c.handle : c.supporter_name ?? "")); } },
      { key: "tipo", label: "Tipo", plain: (r) => (r as AdminCharge).kind,
        render: (r) => typeBadge((r as AdminCharge).kind) },
      { key: "metodo", label: "Método", plain: (r) => (r as AdminCharge).method,
        render: (r) => `<span class="meta-chip">${esc((r as AdminCharge).method)}</span>` },
      { key: "monto", label: "Monto", plain: (r) => (r as AdminCharge).amount_mxn,
        render: (r) => `<span class="font-mono tnum font-medium">${fmtMxn((r as AdminCharge).amount_mxn)}</span>` },
      { key: "estado", label: "Estado", plain: (r) => (r as AdminCharge).status,
        render: (r) => chargeStatusBadge(r as AdminCharge) },
      { key: "patrocinador", label: "Patrocinador / nota", plain: (r) => (r as AdminCharge).supporter_name ?? "",
        render: (r) => { const c = r as AdminCharge; return `<span class="text-zinc-600">${esc(c.supporter_name ?? c.supporter_note ?? "—")}</span>`; } },
      { key: "fecha", label: "Fecha", plain: (r) => (r as AdminCharge).created_at ?? "",
        render: (r) => `<span class="text-zinc-500 whitespace-nowrap">${fmtDate((r as AdminCharge).created_at)}</span>` },
    ],
    filters: [
      { value: "all", label: "Todos", test: () => true },
      { value: "PENDING", label: "PENDING", test: (r) => (r as AdminCharge).status === "PENDING" || (r as AdminCharge).status === "CREATING" },
      { value: "PAID", label: "PAID", test: (r) => (r as AdminCharge).status === "PAID" },
      { value: "EXPIRED", label: "EXPIRED", test: (r) => (r as AdminCharge).status === "EXPIRED" },
      { value: "FUND_MY_TOKENS", label: "Fund My Tokens", test: (r) => (r as AdminCharge).kind === "FUND_MY_TOKENS" },
    ],
    sorts: [
      { value: "recent", label: "Más recientes" }, { value: "amount-desc", label: "Monto: mayor primero" },
      { value: "amount-asc", label: "Monto: menor primero" },
    ],
  },
  ledger: {
    title: "Ledger", icon: "book", cta: "+ Ajuste append",
    columns: [
      { key: "asiento", label: "Asiento", plain: (r) => (r as AdminLedger).id,
        render: (r) => openRowBtn(`<span class="font-mono">#${esc((r as AdminLedger).id)}</span>`, esc((r as AdminLedger).handle ? "@" + (r as AdminLedger).handle : "")) },
      { key: "cuenta", label: "Cuenta", plain: (r) => (r as AdminLedger).handle ?? (r as AdminLedger).account_id,
        render: (r) => `<span class="font-mono text-zinc-700">@${esc((r as AdminLedger).handle ?? "—")}</span>` },
      { key: "tipo", label: "Tipo", plain: (r) => (r as AdminLedger).type,
        render: (r) => typeBadge((r as AdminLedger).type) },
      { key: "monto", label: "Monto MXN", plain: (r) => (r as AdminLedger).amount_mxn,
        render: (r) => { const l = r as AdminLedger; return `<span class="font-mono tnum font-medium ${l.amount_micros.startsWith("-") ? "text-rose-700" : "text-emerald-700"}">${fmtMxn(l.amount_mxn)}</span>`; } },
      { key: "micros", label: "Micropesos", plain: (r) => (r as AdminLedger).amount_micros,
        render: (r) => `<span class="font-mono tnum text-xs text-zinc-500">${esc((r as AdminLedger).amount_micros)}</span>` },
      { key: "saldo", label: "Saldo después", plain: (r) => (r as AdminLedger).balance_after_mxn,
        render: (r) => `<span class="font-mono tnum text-zinc-600">${fmtMxn((r as AdminLedger).balance_after_mxn)}</span>` },
      { key: "fecha", label: "Fecha", plain: (r) => (r as AdminLedger).created_at,
        render: (r) => `<span class="text-zinc-500 whitespace-nowrap">${fmtDate((r as AdminLedger).created_at)}</span>` },
    ],
    filters: [
      { value: "all", label: "Todos", test: () => true },
      { value: "ADMIN_ADJUST", label: "ADMIN_ADJUST", test: (r) => (r as AdminLedger).type === "ADMIN_ADJUST" },
      { value: "TOPUP_CODI", label: "TOPUP_CODI", test: (r) => (r as AdminLedger).type === "TOPUP_CODI" },
      { value: "USAGE_LLM", label: "USAGE_LLM", test: (r) => (r as AdminLedger).type === "USAGE_LLM" },
      { value: "ADJUSTMENT", label: "ADJUSTMENT", test: (r) => (r as AdminLedger).type === "ADJUSTMENT" },
    ],
    sorts: [
      { value: "recent", label: "Más recientes" }, { value: "amount-desc", label: "Monto: mayor primero" },
      { value: "amount-asc", label: "Monto: menor primero" },
    ],
  },
};
const NAV: { view: View; label: string; icon: IconName }[] = [
  { view: "accounts", label: "Cuentas", icon: "users" },
  { view: "vouchers", label: "Vouchers", icon: "ticket" },
  { view: "charges", label: "Cobros CoDi", icon: "receipt" },
  { view: "ledger", label: "Ledger", icon: "book" },
  { view: "config", label: "Configuración", icon: "settings" },
];

const state = {
  view: "accounts" as View,
  search: "",
  density: "normal" as "normal" | "compact",
  filter: "all",
  sort: "recent",
  rows: [] as Row[],
  total: 0,
  counts: { accounts: 0, vouchers: 0, charges: 0, ledger: 0 } as Record<string, number>,
  pinned: [] as AdminAccount[],
  config: null as AdminConfig | null,
  errors: null as AdminErrors | null,
  selected: new Set<string>(),
  hidden: new Map<View, Set<string>>(),
  menuOpen: false,
  columnsOpen: false,
  drawerOpen: false,
  refreshSeq: 0,
};
const hiddenFor = (view: View) => {
  let set = state.hidden.get(view);
  if (!set) { set = new Set(); state.hidden.set(view, set); }
  return set;
};
const rowId = (r: Row) => ("id" in r ? r.id : "");
const isConfig = () => state.view === "config";

function toast(message: string) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), 4200);
}
function toastError(error: unknown) {
  if (error instanceof ApiError && error.status === 401) {
    clearKey();
    renderLogin("Tu clave de administración ya no es válida. Ingresa de nuevo.");
    return;
  }
  if (error instanceof ApiError && error.status === 404) {
    toast("El servidor no tiene ADMIN_API_KEY configurada (/v1/admin/* responde 404).");
    return;
  }
  toast(error instanceof Error ? error.message : "Algo salió mal.");
}
async function copyText(text: string, label = "Copiado") {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.append(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  toast(label);
}
function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const csvCell = (v: string) => `"${v.replaceAll('"', '""')}"`;
function exportCsv() {
  const cols = visibleColumns();
  const lines = [cols.map((c) => csvCell(c.label)).join(","),
    ...state.rows.map((r) => cols.map((c) => csvCell(c.plain(r))).join(","))];
  download(`refillmx-${state.view}.csv`, lines.join("\n"), "text/csv;charset=utf-8");
  toast("CSV exportado con las filas filtradas.");
}
function exportJson() {
  download(`refillmx-${state.view}.json`, JSON.stringify(state.rows, null, 2), "application/json");
  toast("JSON exportado.");
}

function visibleColumns(): Column[] {
  if (isConfig()) return [];
  const hidden = hiddenFor(state.view);
  return VIEWS[state.view as Exclude<View, "config">].columns.filter((c) => !hidden.has(c.key));
}

function applyClientFilters(rows: Row[]): Row[] {
  if (isConfig()) return rows;
  const view = VIEWS[state.view as Exclude<View, "config">];
  const test = view.filters.find((f) => f.value === state.filter)?.test ?? (() => true);
  const q = state.search.trim().toLowerCase();
  let out = rows.filter((r) => test(r) && (!q || JSON.stringify(r).toLowerCase().includes(q)));
  const amount = (r: Row) => Number(("amount_mxn" in r ? r.amount_mxn : (r as AdminAccount).balance_mxn) ?? 0);
  if (state.sort === "az") out = [...out].sort((a, b) => String((a as AdminAccount).handle ?? "").localeCompare(String((b as AdminAccount).handle ?? "")));
  if (state.sort === "balance-desc" || state.sort === "amount-desc") out = [...out].sort((a, b) => amount(b) - amount(a));
  if (state.sort === "balance-asc" || state.sort === "amount-asc") out = [...out].sort((a, b) => amount(a) - amount(b));
  if (state.sort === "expires") out = [...out].sort((a, b) => String((a as AdminVoucher).expires_at).localeCompare(String((b as AdminVoucher).expires_at)));
  return out;
}

async function loadData() {
  const seq = ++state.refreshSeq;
  try {
    if (state.view === "config") {
      const [cfg, errors] = await Promise.all([api.config(), api.errors().catch(() => null)]);
      state.config = cfg; state.errors = errors;
    } else if (state.view === "accounts") {
      const res = await api.accounts(state.search);
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total;
      state.pinned = res.data.slice(0, 5);
      state.counts.accounts = res.total;
    } else if (state.view === "vouchers") {
      const res = await api.vouchers(state.search);
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total; state.counts.vouchers = res.total;
    } else if (state.view === "charges") {
      const res = await api.charges();
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total; state.counts.charges = res.total;
    } else {
      const res = await api.ledger();
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total; state.counts.ledger = res.total;
    }
    if (seq === state.refreshSeq) render();
  } catch (error) {
    if (seq === state.refreshSeq) { toastError(error); render(); }
  }
}

async function loadCounts() {
  try {
    const [a, v, c, l, cfg] = await Promise.all([
      api.accounts("", 1), api.vouchers("", undefined, 1), api.charges(undefined, undefined, 1),
      api.ledger(undefined, 1), api.config().catch(() => null),
    ]);
    state.counts = { accounts: a.total, vouchers: v.total, charges: c.total, ledger: l.total };
    if (cfg) state.config = cfg;
    if (!state.pinned.length) state.pinned = (await api.accounts("", 5)).data;
    if (document.querySelector("[data-nav]")) renderShell();
  } catch { /* counts are decorative; the active view surfaces real errors */ }
}

function navItem(item: { view: View; label: string; icon: IconName }) {
  const active = state.view === item.view;
  const count = item.view === "config" ? undefined : state.counts[item.view];
  return `<button type="button" data-nav="${item.view}" aria-current="${active ? "page" : "false"}"
    class="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm ${active ? "iridescent-pill font-medium text-zinc-900" : "text-zinc-600 hover:bg-zinc-100"}">
    <span class="text-zinc-500">${ic(item.icon)}</span>
    <span class="flex-1 text-left">${item.label}</span>
    ${count !== undefined ? `<span class="rounded-md bg-white/70 border border-zinc-200/70 px-1.5 py-0.5 text-[11px] font-mono text-zinc-500">${count}</span>` : ""}
  </button>`;
}

function dotColor(kind: string) {
  return kind === "emerald" ? "bg-emerald-500" : kind === "amber" ? "bg-amber-500" : "bg-rose-500";
}

function renderShell() {
  const viewTitle = isConfig() ? "Configuración" : VIEWS[state.view as Exclude<View, "config">].title;
  const filtered = applyClientFilters(state.rows);
  const displayRows = filtered;
  const selectedCount = state.selected.size;
  const cols = visibleColumns();

  $("#app").innerHTML = `
  <div class="min-h-dvh p-3">
    <div class="flex rounded-2xl border border-zinc-200/80 bg-white shadow-[0_12px_40px_-16px_rgba(24,24,27,0.12)] overflow-hidden min-h-[calc(100dvh-24px)]">
      <!-- Sidebar -->
      <aside id="sidebar" class="fixed lg:static inset-y-0 left-0 z-40 w-64 shrink-0 bg-[#fbfbfd] border-r border-[rgba(228,228,231,0.8)] flex flex-col transition-transform duration-200 ${state.drawerOpen ? "translate-x-0" : "-translate-x-full lg:translate-x-0"} max-lg:shadow-[0_24px_60px_-15px_rgba(24,24,27,0.3)]">
        <div class="flex items-center gap-2.5 px-4 pt-4 pb-3">
          <span class="grid place-items-center w-8 h-8 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white">${ic("zap")}</span>
          <span class="leading-tight">
            <span class="block text-sm font-semibold text-zinc-900">RefillMX</span>
            <span class="block text-xs text-zinc-400">Admin Console</span>
          </span>
          <button type="button" class="ml-auto lg:hidden text-zinc-400" data-action="close-drawer" aria-label="Cerrar menú">${ic("x")}</button>
        </div>
        <div class="px-4 pb-2">
          <label class="relative block">
            <span class="sr-only">Buscar en la tabla activa</span>
            <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400">${ic("search")}</span>
            <input id="global-search" type="search" value="${esc(state.search)}" placeholder="Buscar…"
              class="input pl-8 pr-8 !py-2" autocomplete="off">
            <kbd class="absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-zinc-200 bg-zinc-50 px-1 font-mono text-[10px] text-zinc-400">/</kbd>
          </label>
        </div>
        <nav class="flex-1 overflow-y-auto scroll-thin px-3 pb-3" aria-label="Principal">
          <p class="px-2 pt-2 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Principal</p>
          <div class="space-y-0.5">${NAV.map(navItem).join("")}</div>
          <p class="px-2 pt-4 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Accesos rápidos</p>
          <div class="space-y-0.5">
            <button type="button" data-quick="pending" class="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-100">
              <span class="grid place-items-center w-6 h-6 rounded-full bg-gradient-to-br from-amber-400 to-orange-500 text-white">${ic("clock")}</span>
              <span class="flex-1 text-left">Cobros pendientes</span>${badge("amber", String(state.counts.charges ?? ""))}
            </button>
            <button type="button" data-quick="fund" class="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-100">
              <span class="grid place-items-center w-6 h-6 rounded-full bg-gradient-to-br from-violet-500 to-fuchsia-500 text-white">${ic("gift")}</span>
              <span class="flex-1 text-left">Fund My Tokens</span>
            </button>
            <button type="button" data-quick="gpu" class="w-full flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm text-zinc-600 hover:bg-zinc-100">
              <span class="grid place-items-center w-6 h-6 rounded-full bg-gradient-to-br from-sky-400 to-blue-600 text-white">${ic("gpu")}</span>
              <span class="flex-1 text-left">GPU vLLM (L40S)</span>
              <span class="w-2 h-2 rounded-full ${state.config?.warmup_status === "ready" ? "bg-emerald-500" : "bg-amber-500"}" title="${state.config?.warmup_status === "ready" ? "Caliente" : "Fría / calentando"}"></span>
            </button>
          </div>
          <p class="px-2 pt-4 pb-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Cuentas fijadas</p>
          <div class="space-y-0.5">
            ${state.pinned.length ? state.pinned.map((a) => `
              <button type="button" data-pinned="${esc(a.id)}" class="w-full flex items-center gap-2.5 rounded-xl px-2 py-1.5 text-sm text-zinc-700 hover:bg-zinc-100">
                <span class="relative grid place-items-center w-8 h-8 rounded-full text-white text-[11px] font-semibold ${avatarCls(a.handle)}">
                  ${monogram(a.name ?? a.handle)}
                  <span class="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full ring-2 ring-[#fbfbfd] ${dotColor(accountState(a))}"></span>
                </span>
                <span class="flex-1 text-left min-w-0">
                  <span class="block truncate font-mono text-[13px]">@${esc(a.handle)}</span>
                  <span class="block truncate text-xs text-zinc-400">${fmtMxn(a.balance_mxn)}</span>
                </span>
              </button>`).join("") : `<p class="px-2 text-xs text-zinc-400">Sin cuentas todavía.</p>`}
          </div>
        </nav>
        <div class="border-t border-zinc-200/70 px-4 py-3 flex items-center gap-2 text-xs text-zinc-500">
          <span class="text-zinc-400">${ic("gpu")}</span><span>Lightsail · us-east-2</span>
          <span class="ml-auto w-2 h-2 rounded-full ${state.config?.health === "ok" ? "bg-emerald-500" : "bg-zinc-300"}"></span>
        </div>
      </aside>
      ${state.drawerOpen ? `<button type="button" aria-label="Cerrar menú" data-action="close-drawer" class="fixed inset-0 z-30 bg-zinc-900/30 lg:hidden"></button>` : ""}

      <!-- Main -->
      <main class="flex-1 min-w-0 flex flex-col">
        <header class="flex flex-wrap items-center gap-2 px-4 sm:px-6 pt-4 pb-3">
          <button type="button" class="lg:hidden grid place-items-center w-9 h-9 rounded-xl border border-zinc-200 text-zinc-600" data-action="open-drawer" aria-label="Abrir menú">${ic("menu")}</button>
          <h1 class="text-lg font-semibold text-zinc-900">${viewTitle}</h1>
          ${!isConfig() ? `<span class="badge badge-zinc !rounded-full font-mono">${displayRows.length} de ${state.total}</span>` : ""}
          <span class="meta-chip font-mono hidden sm:inline-flex">${ic("gpu")} qwen3.6-35b-a3b</span>
          <div class="ml-auto flex items-center gap-2">
            ${!isConfig() ? `<button type="button" data-action="export-csv" class="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50">${ic("download")} Exportar</button>` : ""}
            ${isConfig()
              ? `<button type="button" data-action="warmup" class="btn-cta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-medium">${ic("flame")} Warmup GPU</button>`
              : state.view === "charges"
                ? `<button type="button" data-action="refresh" class="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-50">${ic("activity")} Actualizar</button>`
                : `<button type="button" data-action="cta" class="btn-cta inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-sm font-medium">${ic("plus")} ${esc(VIEWS[state.view as Exclude<View, "config">].cta.replace("+ ", ""))}</button>`}
            <span class="relative">
              <button type="button" data-action="menu" aria-label="Más acciones" aria-haspopup="menu" aria-expanded="${state.menuOpen}" class="grid place-items-center w-9 h-9 rounded-xl border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50">${ic("dots")}</button>
              ${state.menuOpen ? `<span role="menu" class="absolute right-0 top-11 z-30 w-52 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-[0_16px_40px_-12px_rgba(24,24,27,0.25)]">
                ${!isConfig() ? `<button type="button" role="menuitem" data-action="export-json" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50">${ic("download")} Exportar JSON</button>` : ""}
                <button type="button" role="menuitem" data-action="refresh" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50">${ic("activity")} Actualizar datos</button>
                <button type="button" role="menuitem" data-action="logout" class="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-rose-700 hover:bg-rose-50">${ic("logout")} Cerrar sesión</button>
              </span>` : ""}
            </span>
          </div>
        </header>

        ${isConfig() ? renderConfig() : `
        <div class="flex flex-wrap items-center gap-2 px-4 sm:px-6 pb-3">
          <span role="group" aria-label="Densidad" class="inline-flex rounded-xl border border-zinc-200 p-0.5 bg-white">
            <button type="button" data-density="normal" class="rounded-lg px-2.5 py-1.5 text-xs ${state.density === "normal" ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-50"}">Vista tabla</button>
            <button type="button" data-density="compact" class="rounded-lg px-2.5 py-1.5 text-xs ${state.density === "compact" ? "bg-zinc-900 text-white" : "text-zinc-600 hover:bg-zinc-50"}">Vista compacta</button>
          </span>
          <label class="inline-flex items-center gap-1.5 text-xs text-zinc-400">Filtrar
            <select id="filter-select" class="rounded-xl border border-zinc-200 bg-white px-2 py-1.5 text-sm text-zinc-700">
              ${VIEWS[state.view as Exclude<View, "config">].filters.map((f) => `<option value="${f.value}" ${state.filter === f.value ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
            </select>
          </label>
          <label class="inline-flex items-center gap-1.5 text-xs text-zinc-400">Ordenar
            <select id="sort-select" class="rounded-xl border border-zinc-200 bg-white px-2 py-1.5 text-sm text-zinc-700">
              ${VIEWS[state.view as Exclude<View, "config">].sorts.map((f) => `<option value="${f.value}" ${state.sort === f.value ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
            </select>
          </label>
          <span class="relative ml-auto">
            <button type="button" data-action="columns" aria-expanded="${state.columnsOpen}" class="inline-flex items-center gap-1.5 rounded-xl border border-zinc-200 bg-white px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50">${ic("columns")} Columnas ${ic("chevron")}</button>
            ${state.columnsOpen ? `<span id="columns-pop" class="absolute right-0 top-10 z-30 w-52 rounded-xl border border-zinc-200 bg-white p-2 shadow-[0_16px_40px_-12px_rgba(24,24,27,0.25)]">
              <span class="block px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Mostrar columnas</span>
              ${VIEWS[state.view as Exclude<View, "config">].columns.map((c) => `
                <label class="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 cursor-pointer">
                  <input type="checkbox" data-col-toggle="${c.key}" ${hiddenFor(state.view).has(c.key) ? "" : "checked"} class="accent-violet-600 w-4 h-4"> ${esc(c.label)}
                </label>`).join("")}
            </span>` : ""}
          </span>
        </div>
        ${selectedCount ? `
        <div class="mx-4 sm:mx-6 mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-zinc-900 text-white px-3.5 py-2.5 text-sm">
          <span>${selectedCount} seleccionada${selectedCount === 1 ? "" : "s"}</span>
          <button type="button" data-action="bulk-export" class="rounded-lg bg-white/10 px-2.5 py-1 text-xs hover:bg-white/20">Exportar selección</button>
          ${state.view === "accounts" || state.view === "vouchers" ? `
            <button type="button" data-action="bulk-pause" class="rounded-lg bg-white/10 px-2.5 py-1 text-xs hover:bg-white/20">Pausar</button>
            <button type="button" data-action="bulk-resume" class="rounded-lg bg-white/10 px-2.5 py-1 text-xs hover:bg-white/20">Activar</button>` : ""}
          <button type="button" data-action="clear-selection" class="ml-auto rounded-lg bg-white/10 px-2.5 py-1 text-xs hover:bg-white/20">Limpiar</button>
        </div>` : ""}
        <section class="px-4 sm:px-6 pb-6 flex-1 min-w-0">
          <div class="table-wrap scroll-thin rounded-2xl border border-zinc-200/80 bg-white ${state.density === "compact" ? "row-compact" : "row-normal"}">
            <table aria-label="${esc(viewTitle)}">
              <thead><tr class="border-b border-zinc-100">
                <th class="w-10"><input id="select-all" type="checkbox" aria-label="Seleccionar todo" class="accent-violet-600 w-4 h-4 align-middle"></th>
                ${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}
              </tr></thead>
              <tbody class="divide-y divide-zinc-100">
                ${displayRows.length ? displayRows.map((r) => `
                  <tr class="hover:bg-zinc-50/90" data-row-id="${esc(rowId(r))}">
                    <td><input type="checkbox" data-row-check="${esc(rowId(r))}" ${state.selected.has(rowId(r)) ? "checked" : ""} aria-label="Seleccionar fila" class="accent-violet-600 w-4 h-4 align-middle"></td>
                    ${cols.map((c) => `<td>${c.render(r)}</td>`).join("")}
                  </tr>`).join("")
                : `<tr><td colspan="${cols.length + 1}" class="py-10 text-center text-sm text-zinc-400">Sin resultados para este filtro.</td></tr>`}
              </tbody>
            </table>
          </div>
          <p class="pt-3 text-xs text-zinc-400">Ledger append-only: los asientos nunca se editan ni se borran; las correcciones entran como un nuevo <span class="font-mono">ADMIN_ADJUST</span>.</p>
        </section>`}
      </main>
    </div>
  </div>
  <div id="toasts" aria-live="polite" class="fixed bottom-4 right-4 z-[80] space-y-2"></div>
  <div id="overlay-root"></div>`;
  bindShell();
}

function renderConfig() {
  const cfg = state.config;
  const allow = cfg?.allow_test_cent;
  const warm = cfg?.warmup_status === "ready";
  return `<section class="px-4 sm:px-6 pb-6 flex-1">
    <div class="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      <article class="rounded-2xl border border-zinc-200/80 p-4">
        <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("activity")} Salud del servicio</p>
        <p class="mt-2 flex items-center gap-2 text-base font-medium text-zinc-900">
          <span class="w-2.5 h-2.5 rounded-full ${cfg?.health === "ok" ? "bg-emerald-500" : "bg-rose-500"}"></span>
          ${cfg ? (cfg.health === "ok" ? "/health · ok" : "/health · unavailable") : "Consultando…"}
        </p>
        <p class="mt-1 text-sm text-zinc-500">Entorno: <span class="font-mono">${esc(cfg?.environment ?? "Lightsail · us-east-2")}</span></p>
      </article>
      <article class="rounded-2xl border border-zinc-200/80 p-4">
        <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("gpu")} Modelo activo</p>
        <p class="mt-2"><span class="meta-chip font-mono">${esc(cfg?.model ?? "qwen3.6-35b-a3b")}</span></p>
        <p class="mt-2 text-sm text-zinc-500">Sirviendo desde la GPU vLLM (L40S) bajo demanda.</p>
      </article>
      <article class="rounded-2xl border border-zinc-200/80 p-4">
        <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("flame")} GPU vLLM (L40S)</p>
        <p class="mt-2 flex items-center gap-2">${warm ? badge("green", "Caliente") : badge("amber", "Fría / calentando")}
          <span class="text-xs text-zinc-400">${cfg?.warmup_checked_at ? "última sonda " + fmtDate(cfg.warmup_checked_at) : "sin sonda aún"}</span></p>
        <button type="button" data-action="warmup" class="btn-cta mt-3 inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-sm font-medium">${ic("flame")} Warmup GPU</button>
      </article>
      <article class="rounded-2xl border border-zinc-200/80 p-4">
        <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("coins")} ALLOW_TEST_CENT</p>
        <p class="mt-2">${allow === undefined ? badge("zinc", "—") : allow ? badge("amber", "Activado (pruebas)") : badge("green", "Desactivado")}</p>
        <p class="mt-1 text-sm text-zinc-500">Habilita recargas de prueba de $0.01 MXN en la demo.</p>
      </article>
      <article class="rounded-2xl border border-zinc-200/80 p-4">
        <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("shield")} MIN_CHAT_RESERVE_MXN</p>
        <p class="mt-2 font-mono tnum text-lg text-zinc-900">${cfg ? fmtMxn(cfg.min_chat_reserve_mxn) : "—"}</p>
        <p class="mt-1 text-sm text-zinc-500">Retención mínima por solicitud de chat antes de llamar al modelo.</p>
      </article>
      <article class="rounded-2xl border border-zinc-200/80 p-4">
        <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("lock")} Acceso al panel</p>
        <p class="mt-2 text-sm text-zinc-600">La clave queda guardada en este navegador (<span class="font-mono">localStorage</span>). Usa “Cerrar sesión” en el menú <span class="font-mono">…</span> para borrarla.</p>
      </article>
    </div>
    ${renderErrors()}
  </section>`;
}

function renderErrors() {
  const errors = state.errors;
  const rows = errors?.rows ?? [];
  const tone = (status: number) => status >= 500 ? "rose" : status === 402 ? "amber" : "zinc";
  return `<article class="mt-3 rounded-2xl border border-zinc-200/80 p-4">
    <p class="flex items-center gap-2 text-xs font-medium uppercase tracking-wide text-zinc-400">${ic("activity")} Errores de la API · últimas ${errors?.hours ?? 24} h</p>
    <p class="mt-1 text-sm text-zinc-500">Solo ruta, código y hora. No se guarda texto, cuenta ni IP.</p>
    ${!errors ? `<p class="mt-3 text-sm text-zinc-500">No se pudieron leer los errores.</p>`
      : !rows.length ? `<p class="mt-3 text-sm text-zinc-600">Sin errores en este periodo.</p>`
      : `<div class="mt-3 overflow-x-auto"><table class="w-full text-sm">
          <thead><tr class="text-left text-xs text-zinc-400"><th class="py-1 pr-3 font-medium">Ruta</th><th class="py-1 pr-3 font-medium">HTTP</th><th class="py-1 pr-3 font-medium">Código</th><th class="py-1 pr-3 font-medium text-right">Veces</th><th class="py-1 font-medium">Último</th></tr></thead>
          <tbody>${rows.map((r) => `<tr class="border-t border-zinc-100">
            <td class="py-1.5 pr-3 font-mono text-xs text-zinc-700">${esc(r.route)}</td>
            <td class="py-1.5 pr-3">${badge(tone(r.status), String(r.status))}</td>
            <td class="py-1.5 pr-3 font-mono text-xs text-zinc-600">${esc(r.code ?? "—")}</td>
            <td class="py-1.5 pr-3 text-right font-mono tnum">${r.count}</td>
            <td class="py-1.5 text-zinc-500 whitespace-nowrap">${fmtDate(r.last_at)}</td></tr>`).join("")}</tbody>
        </table></div>`}
  </article>`;
}

function render() {
  closePopover(false);
  renderShell();
}

// ---------- Login ----------
function renderLogin(message?: string) {
  $("#app").innerHTML = `
  <div class="min-h-dvh grid place-items-center p-3">
    <section class="w-full max-w-sm rounded-2xl border border-zinc-200/80 bg-white shadow-[0_12px_40px_-16px_rgba(24,24,27,0.12)] overflow-hidden" aria-label="Acceso de administrador">
      <div class="iridescent-banner h-20 flex items-end p-4">
        <span class="relative z-10 flex items-center gap-2.5">
          <span class="grid place-items-center w-8 h-8 rounded-xl bg-gradient-to-br from-violet-600 to-indigo-600 text-white">${ic("zap")}</span>
          <span class="leading-tight"><span class="block text-sm font-semibold text-zinc-900">RefillMX</span><span class="block text-xs text-zinc-500">Admin Console</span></span>
        </span>
      </div>
      <form id="login-form" class="p-5 space-y-3" autocomplete="off">
        <h1 class="text-base font-semibold text-zinc-900">Clave de administración</h1>
        <p class="text-sm text-zinc-500">Ingresa la <span class="font-mono">ADMIN_API_KEY</span> del servidor. Se queda guardada en este navegador: solo la pones una vez.</p>
        ${message ? `<p role="alert" class="rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700">${esc(message)}</p>` : ""}
        <label class="block text-sm font-medium text-zinc-700">ADMIN_API_KEY
          <input id="login-key" type="password" required minlength="16" class="input mt-1 font-mono" placeholder="••••••••••••••••" autocomplete="current-password">
        </label>
        <button type="submit" class="btn-cta w-full rounded-xl px-4 py-2.5 text-sm font-medium inline-flex items-center justify-center gap-2">${ic("lock")} Entrar al panel</button>
        <p class="text-[11px] text-zinc-400">Nunca aparece en el bundle ni en el servidor: viaja como <span class="font-mono">Authorization: Bearer …</span> y se compara en tiempo constante.</p>
      </form>
    </section>
    <div id="toasts" aria-live="polite" class="fixed bottom-4 right-4 z-[80] space-y-2"></div>
    <div id="overlay-root"></div>
  </div>`;
  const form = $<HTMLFormElement>("#login-form");
  const input = $<HTMLInputElement>("#login-key");
  input.focus();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = input.value.trim();
    if (!value) return;
    setKey(value);
    try {
      await api.validateKey();
      state.rows = []; state.selected.clear();
      void loadCounts();
      await loadData();
      toast("Sesión iniciada.");
    } catch (error) {
      clearKey();
      renderLogin(error instanceof ApiError && error.status === 404
        ? "El servidor no tiene ADMIN_API_KEY configurada."
        : "Clave inválida. Revisa la ADMIN_API_KEY e intenta de nuevo.");
    }
  });
}

// ---------- Detail popover ----------
let popoverCleanup: (() => void) | null = null;
function closePopover(rerender = true) {
  popoverCleanup?.();
  popoverCleanup = null;
  document.querySelectorAll(".popover-card").forEach((el) => el.remove());
  if (rerender) { /* positioning listeners only */ }
}
function detailRows(title: string, rows: [IconName, string, string, boolean?][]) {
  return `<div class="px-4 pb-1">
    <p class="text-[11px] font-medium uppercase tracking-wide text-zinc-400">${esc(title)}</p>
    <dl class="mt-1.5 space-y-2">
      ${rows.map(([icon, label, value, mono]) => `
        <div class="flex items-center gap-2.5 text-sm">
          <span class="text-zinc-400">${ic(icon)}</span>
          <dt class="w-24 shrink-0 text-zinc-400">${esc(label)}</dt>
          <dd class="flex-1 min-w-0 truncate text-zinc-800 ${mono === false ? "" : "font-mono text-[13px]"}">${esc(value)}</dd>
        </div>`).join("")}
    </dl></div>`;
}
function openPopover(trigger: HTMLElement, html: string) {
  closePopover(false);
  const card = document.createElement("section");
  card.className = "popover-card";
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "Detalle");
  card.innerHTML = html;
  card.style.visibility = "hidden";
  document.body.append(card);
  const rect = trigger.getBoundingClientRect();
  const width = Math.min(330, window.innerWidth - 24);
  const height = card.offsetHeight;
  let left = Math.min(rect.left, window.innerWidth - width - 12);
  left = Math.max(12, left);
  let top = rect.bottom + 8;
  if (top + height > window.innerHeight - 12) top = Math.max(12, rect.top - height - 8);
  card.style.left = left + "px";
  card.style.top = top + "px";
  card.style.visibility = "visible";
  const onDoc = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (!card.contains(target) && !trigger.contains(target)) closePopover(false);
  };
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closePopover(false); };
  document.addEventListener("mousedown", onDoc);
  document.addEventListener("keydown", onKey);
  popoverCleanup = () => {
    document.removeEventListener("mousedown", onDoc);
    document.removeEventListener("keydown", onKey);
  };
  card.querySelector("[data-pop-close]")?.addEventListener("click", () => closePopover(false));
}
function popoverShell(bannerTitle: string, avatarLabel: string, titleHtml: string, sub: string, quickHtml: string, bodyHtml: string, footerHtml: string) {
  return `
    <div class="iridescent-banner h-20">
      <button type="button" data-pop-close aria-label="Cerrar detalle" class="absolute top-2.5 right-2.5 z-10 grid place-items-center w-7 h-7 rounded-full bg-white/80 text-zinc-600 hover:bg-white">${ic("x")}</button>
      <span class="absolute top-2.5 left-4 z-10 text-xs font-medium text-zinc-500">${esc(bannerTitle)}</span>
    </div>
    <div class="px-4">
      <div class="flex items-end gap-3">
        <span class="relative grid place-items-center w-16 h-16 -mt-8 rounded-full ring-4 ring-white text-white text-base font-semibold ${avatarCls(avatarLabel)}">${monogram(avatarLabel)}</span>
        <div class="min-w-0 flex-1 pb-1">
          ${titleHtml}
          <p class="truncate text-xs text-zinc-400">${esc(sub)}</p>
        </div>
        <span class="flex gap-1.5 pb-1">${quickHtml}</span>
      </div>
    </div>
    <div class="pt-3">${bodyHtml}</div>
    <div class="flex flex-wrap items-center gap-2 px-4 py-3.5">${footerHtml}</div>`;
}
const quickBtn = (action: string, iconName: IconName, label: string) =>
  `<button type="button" data-pop-action="${action}" aria-label="${esc(label)}" title="${esc(label)}" class="grid place-items-center w-8 h-8 rounded-full border border-zinc-200 bg-white text-zinc-500 hover:text-violet-700 hover:border-violet-300">${ic(iconName)}</button>`;

function openAccountDetail(trigger: HTMLElement, a: AdminAccount) {
  const paused = a.status === "paused";
  const html = popoverShell("Cuenta", a.handle,
    `<h2 class="truncate font-mono text-[15px] font-semibold text-zinc-900">@${esc(a.handle)}</h2>`,
    a.name ?? a.email ?? "",
    quickBtn("copy-handle", "copy", "Copiar handle") + quickBtn("adjust", "coins", "Acreditar / ajustar saldo"),
    detailRows("Detalles", [
      ["wallet", "Saldo MXN", fmtMxn(a.balance_mxn)],
      ["hash", "Micropesos", a.balance_micros],
      ["mail", "Correo", a.email ?? "—"],
      ["key", "API key", a.key_prefix ? a.key_prefix + "…" : "—"],
      ["route", "Routing", a.routing_mode],
      ["activity", "Estado", paused ? "Pausado" : "Activo"],
      ["calendar", "Creada", fmtDate(a.created_at)],
    ]),
    `<span class="mr-auto">${accountStatusBadge(a)}</span>
     <button type="button" data-pop-action="edit" class="rounded-xl border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("pencil")} Editar</button>
     <button type="button" data-pop-action="toggle" class="rounded-xl px-3 py-1.5 text-sm inline-flex items-center gap-1.5 ${paused ? "btn-cta" : "border border-zinc-200 text-zinc-700 hover:bg-zinc-50"}">${ic(paused ? "play" : "pause")} ${paused ? "Activar" : "Pausar"}</button>`);
  openPopover(trigger, html);
  bindPopoverActions(html, async (action) => {
    if (action === "copy-handle") return copyText("@" + a.handle, "Handle copiado");
    if (action === "adjust") { closePopover(false); openAdjustModal(a); return; }
    if (action === "edit") { closePopover(false); openAccountModal(a); return; }
    if (action === "toggle") {
      try {
        await api.updateAccount(a.id, { status: paused ? "active" : "paused" });
        toast(paused ? "Cuenta activada." : "Cuenta pausada.");
        closePopover(false);
        await loadData();
      } catch (e) { toastError(e); }
    }
  });
}
function openVoucherDetail(trigger: HTMLElement, v: AdminVoucher) {
  const paused = v.status === "paused";
  const shortCode = "sha256:" + v.code_hash.slice(0, 8) + "…";
  const html = popoverShell("Voucher", v.campaign,
    `<h2 class="truncate font-mono text-[15px] font-semibold text-zinc-900">${esc(shortCode)}</h2>`,
    "Huella SHA-256: el código RFL-… solo se mostró al crear el voucher y no se puede recuperar",
    "",
    detailRows("Detalles", [
      ["hash", "SHA-256", v.code_hash.slice(0, 20) + "…"],
      ["ticket", "Campaña", v.campaign],
      ["coins", "Monto", fmtMxn(v.amount_mxn)],
      ["check", "Usos", `${v.redemptions} de ${v.max_redemptions}`],
      ["calendar", "Expira", fmtDate(v.expires_at)],
      ["activity", "Estado", paused ? "Pausado" : "Activo"],
    ]),
    `<span class="mr-auto">${voucherStatusBadge(v)}</span>
     ${v.gift_id ? "" : `<button type="button" data-pop-action="reset" class="rounded-xl border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("check")} Resetear</button>`}
     <button type="button" data-pop-action="edit" class="rounded-xl border border-zinc-200 px-3 py-1.5 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("pencil")} Editar</button>
     <button type="button" data-pop-action="toggle" class="rounded-xl px-3 py-1.5 text-sm inline-flex items-center gap-1.5 ${paused ? "btn-cta" : "border border-zinc-200 text-zinc-700 hover:bg-zinc-50"}">${ic(paused ? "play" : "pause")} ${paused ? "Activar" : "Pausar"}</button>`);
  openPopover(trigger, html);
  bindPopoverActions(html, async (action) => {
    if (action === "edit") { closePopover(false); openVoucherModal(v); return; }
    if (action === "reset") { closePopover(false); openResetVoucherModal(v); return; }
    if (action === "toggle") {
      try {
        await api.updateVoucher(v.id, { status: paused ? "active" : "paused" });
        toast(paused ? "Voucher activado." : "Voucher pausado.");
        closePopover(false);
        await loadData();
      } catch (e) { toastError(e); }
    }
  });
}
function openResetVoucherModal(v: AdminVoucher) {
  const root = openModal(`
    ${modalHead("Resetear voucher", "El código volverá a poder redimirse, incluso desde la misma red.")}
    <div class="px-5 pb-5 space-y-3">
      <p class="text-sm text-zinc-600">Esto pone los usos en <span class="font-mono font-medium text-zinc-900">0/${v.max_redemptions}</span>, borra el registro de canjes por red, activa el voucher y le da <strong>14 días</strong> más de vigencia. Las cuentas ya creadas con este código conservan su saldo.</p>
      <p class="font-mono text-xs text-zinc-400">sha256:${esc(v.code_hash.slice(0, 16))}… · ${fmtMxn(v.amount_mxn)} · ${esc(v.campaign)}</p>
      <div class="flex justify-end gap-2 pt-1">
        <button type="button" data-modal-close class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50">Cancelar</button>
        <button type="button" id="reset-confirm" class="btn-cta rounded-xl px-3.5 py-2 text-sm font-medium">Resetear voucher</button>
      </div>
    </div>`);
  root.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
  root.querySelector("#reset-confirm")?.addEventListener("click", async () => {
    try {
      const res = await api.resetVoucher(v.id);
      closeModal();
      toast(`Voucher reseteado: ${res.cleared_redemptions} canje(s) liberado(s). Ya puede redimirse otra vez.`);
      await loadData();
      void loadCounts();
    } catch (e) { toastError(e); }
  });
}
function openChargeDetail(trigger: HTMLElement, c: AdminCharge) {
  const html = popoverShell("Cobro CoDi", c.handle ?? c.id,
    `<h2 class="truncate font-mono text-[15px] font-semibold text-zinc-900">${esc(c.id.slice(0, 13))}…</h2>`,
    c.handle ? "@" + c.handle : "",
    quickBtn("copy-id", "copy", "Copiar charge_id"),
    detailRows("Detalles", [
      ["receipt", "Cobro", c.id.slice(0, 20) + "…"],
      ["hash", "Pey charge", c.pey_charge_id ?? "—"],
      ["wallet", "Monto", fmtMxn(c.amount_mxn)],
      ["route", "Método", c.method],
      ["gift", "Tipo", c.kind],
      ["mail", "Patrocinador", c.supporter_name ?? "—"],
      ["calendar", "Creado", fmtDate(c.created_at)],
    ]),
    `<span class="mr-auto">${chargeStatusBadge(c)}</span><span class="text-xs text-zinc-400">Los cobros se confirman por webhook firmado; aquí solo lectura.</span>`);
  openPopover(trigger, html);
  bindPopoverActions(html, async (action) => {
    if (action === "copy-id") return copyText(c.id, "charge_id copiado");
  });
}
function openLedgerDetail(trigger: HTMLElement, l: AdminLedger) {
  const html = popoverShell("Ledger · append-only", l.handle ?? l.id,
    `<h2 class="truncate font-mono text-[15px] font-semibold text-zinc-900">Asiento #${esc(l.id)}</h2>`,
    l.handle ? "@" + l.handle : "",
    quickBtn("copy-key", "copy", "Copiar idempotency_key"),
    detailRows("Detalles", [
      ["book", "Tipo", l.type],
      ["wallet", "Monto MXN", fmtMxn(l.amount_mxn)],
      ["hash", "Micropesos", l.amount_micros],
      ["coins", "Saldo después", fmtMxn(l.balance_after_mxn)],
      ["key", "Idempotencia", l.idempotency_key.slice(0, 24) + "…"],
      ["calendar", "Fecha", fmtDate(l.created_at)],
    ]),
    `<span class="inline-flex items-center gap-1.5 text-xs text-zinc-500">${ic("lock")} Asiento inmutable: nunca se edita ni se borra (trigger append-only). Para corregir, registra un ajuste.</span>`);
  openPopover(trigger, html);
  bindPopoverActions(html, async (action) => {
    if (action === "copy-key") return copyText(l.idempotency_key, "Idempotency key copiada");
  });
}
function bindPopoverActions(_html: string, handler: (action: string) => void | Promise<void>) {
  document.querySelectorAll<HTMLElement>(".popover-card [data-pop-action]").forEach((btn) => {
    btn.addEventListener("click", () => { void handler(btn.dataset.popAction ?? ""); });
  });
}
function openRowDetail(trigger: HTMLElement, row: Row) {
  if (state.view === "accounts") openAccountDetail(trigger, row as AdminAccount);
  else if (state.view === "vouchers") openVoucherDetail(trigger, row as AdminVoucher);
  else if (state.view === "charges") openChargeDetail(trigger, row as AdminCharge);
  else if (state.view === "ledger") openLedgerDetail(trigger, row as AdminLedger);
}

// ---------- Modals ----------
function openModal(html: string) {
  const root = $("#overlay-root");
  root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
    <section role="dialog" aria-modal="true" class="w-full max-w-md rounded-2xl bg-white shadow-[0_24px_60px_-15px_rgba(24,24,27,0.3)] max-h-[92dvh] overflow-y-auto scroll-thin">${html}</section>
  </div>`;
  const backdrop = root.querySelector<HTMLElement>("[data-modal-backdrop]")!;
  backdrop.addEventListener("mousedown", (e) => { if (e.target === backdrop) closeModal(); });
  root.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
  const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { closeModal(); document.removeEventListener("keydown", onKey); } };
  document.addEventListener("keydown", onKey);
  const first = root.querySelector<HTMLElement>("input, select, textarea, button:not([data-modal-close])");
  first?.focus();
  return root;
}
function closeModal() { const root = document.querySelector("#overlay-root"); if (root) root.innerHTML = ""; }
const modalHead = (title: string, sub = "") => `
  <header class="flex items-start gap-3 px-5 pt-5 pb-2">
    <div class="flex-1 min-w-0"><h2 class="text-base font-semibold text-zinc-900">${esc(title)}</h2>
    ${sub ? `<p class="text-sm text-zinc-500 mt-0.5">${sub}</p>` : ""}</div>
    <button type="button" data-modal-close aria-label="Cerrar" class="grid place-items-center w-8 h-8 rounded-xl border border-zinc-200 text-zinc-500 hover:bg-zinc-50">${ic("x")}</button>
  </header>`;
const field = (label: string, inner: string) =>
  `<label class="block text-sm font-medium text-zinc-700">${esc(label)}<span class="block mt-1">${inner}</span></label>`;

function openAccountModal(existing?: AdminAccount) {
  const root = openModal(`
    ${modalHead(existing ? "Editar cuenta" : "Nueva cuenta", existing ? `<span class="font-mono">@${esc(existing.handle)}</span>` : "Se crea con su propia API key (se muestra una sola vez)")}
    <form id="account-form" class="px-5 pb-5 space-y-3">
      ${existing ? "" : field("Handle", `<input name="handle" required pattern="[A-Za-z0-9_-]{1,64}" placeholder="dev-nombre" class="input font-mono">`)}
      ${field("Nombre", `<input name="name" maxlength="120" value="${esc(existing?.name ?? "")}" class="input" placeholder="Nombre visible">`)}
      ${field("Correo", `<input name="email" type="email" maxlength="254" value="${esc(existing?.email ?? "")}" class="input" placeholder="persona@example.com">`)}
      <div class="grid grid-cols-2 gap-3">
        ${field("Routing", `<select name="routing_mode" class="input">
          <option value="manual" ${existing?.routing_mode === "manual" ? "selected" : ""}>manual</option>
          <option value="auto_saver" ${existing?.routing_mode === "auto_saver" ? "selected" : ""}>auto_saver</option></select>`)}
        ${field("Estado", `<select name="status" class="input">
          <option value="active" ${existing?.status !== "paused" ? "selected" : ""}>Activo</option>
          <option value="paused" ${existing?.status === "paused" ? "selected" : ""}>Pausado</option></select>`)}
      </div>
      ${existing ? "" : field("Saldo inicial (MXN, opcional)", `<input name="balance_mxn" inputmode="decimal" placeholder="0.000000" class="input font-mono">`)}
      <div class="flex justify-end gap-2 pt-1">
        <button type="button" data-modal-close class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50">Cancelar</button>
        <button type="submit" class="btn-cta rounded-xl px-3.5 py-2 text-sm font-medium inline-flex items-center gap-1.5">${ic("check")} ${existing ? "Guardar cambios" : "Crear cuenta"}</button>
      </div>
    </form>`);
  root.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
  const form = $<HTMLFormElement>("#account-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    const payload: Record<string, unknown> = {
      name: String(data.get("name") ?? "").trim() || undefined,
      email: String(data.get("email") ?? "").trim() || undefined,
      routing_mode: String(data.get("routing_mode")),
      status: String(data.get("status")),
    };
    try {
      if (existing) {
        await api.updateAccount(existing.id, payload);
        toast("Cuenta actualizada.");
        closeModal();
      } else {
        const created = await api.createAccount({
          ...payload,
          handle: String(data.get("handle") ?? "").trim(),
          balance_mxn: String(data.get("balance_mxn") ?? "").trim() || undefined,
        });
        closeModal();
        openModal(`
          ${modalHead("Cuenta creada", `API key de <span class="font-mono">@${esc(created.account.handle)}</span> — guárdala ahora, no se vuelve a mostrar.`)}
          <div class="px-5 pb-5 space-y-3">
            <p class="rounded-xl bg-zinc-50 border border-zinc-200 px-3 py-2.5 font-mono text-xs break-all select-all">${esc(created.api_key)}</p>
            <div class="flex justify-end gap-2">
              <button type="button" id="copy-created-key" class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("copy")} Copiar clave</button>
              <button type="button" data-modal-close class="btn-cta rounded-xl px-3.5 py-2 text-sm font-medium">Listo</button>
            </div>
          </div>`);
        document.querySelector("#copy-created-key")?.addEventListener("click", () => { void copyText(created.api_key, "API key copiada"); });
        document.querySelectorAll("#overlay-root [data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
      }
      await loadData();
      void loadCounts();
    } catch (error) { toastError(error); }
  });
}

function decimalToMicros(value: string): string | null {
  const match = /^(-?)(\d{1,9})(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!match) return null;
  const micros = BigInt(match[2]!) * 1_000_000n + BigInt((match[3] ?? "").padEnd(6, "0") || "0");
  return (match[1] === "-" ? -micros : micros).toString();
}
function openAdjustModal(account: AdminAccount) {
  const root = openModal(`
    ${modalHead("Ajuste append", `Asiento <span class="font-mono">ADMIN_ADJUST</span> para <span class="font-mono">@${esc(account.handle)}</span> · saldo actual <span class="font-mono">${fmtMxn(account.balance_mxn)}</span>`)}
    <form id="adjust-form" class="px-5 pb-5 space-y-3">
      ${field("Monto (MXN, puede ser negativo)", `<input id="adjust-amount" name="amount_mxn" required inputmode="decimal" placeholder="10.000000" class="input font-mono">`)}
      <p class="text-xs text-zinc-400">Equivale a <span id="adjust-micros" class="font-mono text-zinc-600">0 micropesos</span> (1 MXN = 1,000,000). El servidor rechaza cualquier ajuste que deje el saldo negativo.</p>
      ${field("Motivo (opcional)", `<input name="reason" maxlength="280" class="input" placeholder="Soporte, cortesía, corrección…">`)}
      <p id="adjust-error" role="alert" class="hidden rounded-xl bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-700"></p>
      <div class="flex justify-end gap-2 pt-1">
        <button type="button" data-modal-close class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50">Cancelar</button>
        <button type="submit" class="btn-cta rounded-xl px-3.5 py-2 text-sm font-medium inline-flex items-center gap-1.5">${ic("coins")} Registrar ajuste</button>
      </div>
    </form>`);
  root.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
  const amountInput = $<HTMLInputElement>("#adjust-amount");
  const microsLabel = $<HTMLElement>("#adjust-micros");
  const showMicros = () => { microsLabel.textContent = (decimalToMicros(amountInput.value) ?? "—") + " micropesos"; };
  amountInput.addEventListener("input", showMicros);
  const form = $<HTMLFormElement>("#adjust-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const micros = decimalToMicros(amountInput.value);
    const err = $<HTMLElement>("#adjust-error");
    if (!micros || micros === "0") {
      err.textContent = "Escribe un monto válido distinto de cero (máx. 6 decimales).";
      err.classList.remove("hidden");
      return;
    }
    try {
      const data = new FormData(form);
      const result = await api.adjust(account.id, {
        amount_micros: micros, reason: String(data.get("reason") ?? "").trim() || undefined,
      });
      closeModal();
      toast(`Ajuste registrado: nuevo saldo ${fmtMxn(result.balance_mxn)}.`);
      await loadData();
    } catch (error) {
      err.textContent = error instanceof ApiError && error.status === 422
        ? "Ese ajuste dejaría el saldo negativo. Reduce el monto."
        : error instanceof Error ? error.message : "No se pudo registrar el ajuste.";
      err.classList.remove("hidden");
    }
  });
}

function openVoucherModal(existing?: AdminVoucher) {
  const root = openModal(`
    ${modalHead(existing ? "Editar voucher" : "Crear voucher", existing ? "Actualiza campaña, usos, estado o expiración" : "El código se muestra una sola vez; en la BD solo vive su SHA-256")}
    <form id="voucher-form" class="px-5 pb-5 space-y-3">
      ${existing ? "" : field("Monto por uso (MXN)", `<input name="amount_mxn" required inputmode="decimal" placeholder="20.000000" class="input font-mono">`)}
      <div class="grid grid-cols-2 gap-3">
        ${field("Campaña", `<input name="campaign" required maxlength="40" value="${esc(existing?.campaign ?? "admin")}" class="input font-mono">`)}
        ${field("Usos máximos", `<input name="max_redemptions" required type="number" min="1" max="1000" value="${existing?.max_redemptions ?? 1}" class="input font-mono">`)}
      </div>
      ${existing
        ? `${field("Estado", `<select name="status" class="input"><option value="active" ${existing.status === "active" ? "selected" : ""}>Activo</option><option value="paused" ${existing.status === "paused" ? "selected" : ""}>Pausado</option></select>`)}
           ${field("Expira", `<input name="expires_at" type="date" value="${esc(existing.expires_at.slice(0, 10))}" class="input">`)}`
        : `<div class="grid grid-cols-2 gap-3">
             ${field("Días de vigencia", `<input name="days" type="number" min="1" max="365" value="14" class="input font-mono">`)}
             ${field("Cantidad de códigos", `<input name="count" type="number" min="1" max="20" value="1" class="input font-mono">`)}
           </div>
           ${field("Horas de acceso tras canjear (0 = sin vencimiento)", `<input name="access_hours" type="number" min="0" max="8760" value="24" class="input font-mono">`)}`}
      <div class="flex justify-end gap-2 pt-1">
        <button type="button" data-modal-close class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50">Cancelar</button>
        <button type="submit" class="btn-cta rounded-xl px-3.5 py-2 text-sm font-medium inline-flex items-center gap-1.5">${ic("check")} ${existing ? "Guardar cambios" : "Crear voucher"}</button>
      </div>
    </form>`);
  root.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
  const form = $<HTMLFormElement>("#voucher-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const data = new FormData(form);
    try {
      if (existing) {
        const expires = String(data.get("expires_at") ?? "");
        await api.updateVoucher(existing.id, {
          campaign: String(data.get("campaign")).trim(),
          max_redemptions: Number(data.get("max_redemptions")),
          status: String(data.get("status")),
          ...(expires ? { expires_at: new Date(expires + "T23:59:59").toISOString() } : {}),
        });
        toast("Voucher actualizado.");
        closeModal();
      } else {
        const amount = String(data.get("amount_mxn") ?? "").trim();
        if (!decimalToMicros(amount) || decimalToMicros(amount) === "0") { toast("Escribe un monto válido (máx. 6 decimales)."); return; }
        const made = await api.createVoucher({
          amount_mxn: amount,
          campaign: String(data.get("campaign")).trim(),
          max_redemptions: Number(data.get("max_redemptions")),
          days: Number(data.get("days")),
          count: Number(data.get("count")),
          access_hours: Number(data.get("access_hours") ?? 24),
        });
        // Enlace listo para LinkedIn: la portada llena el código desde el #.
        const link = (code: string) => `https://www.clabe402.xyz/#${encodeURIComponent(code)}`;
        closeModal();
        openModal(`
          ${modalHead("Voucher creado", "Guarda estos códigos ahora (copiar o descargar): es la única vez que se muestran. En la BD solo queda su SHA-256 y la lista del admin ya no puede recuperarlos.")}
          <div class="px-5 pb-5 space-y-3">
            ${made.codes.map((code) => `<p class="rounded-xl bg-zinc-50 border border-zinc-200 px-3 py-2.5 font-mono text-sm select-all">${esc(code)}</p>
              <p class="-mt-1.5 px-1 font-mono text-[11px] text-zinc-500 break-all select-all">${esc(link(code))}</p>`).join("")}
            <div class="flex flex-wrap justify-end gap-2">
              <button type="button" id="download-codes" class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("download")} Descargar .txt</button>
              <button type="button" id="copy-codes" class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("copy")} Copiar códigos</button>
              <button type="button" id="copy-links" class="rounded-xl border border-zinc-200 px-3.5 py-2 text-sm text-zinc-700 hover:bg-zinc-50 inline-flex items-center gap-1.5">${ic("copy")} Copiar enlace para LinkedIn</button>
              <button type="button" data-modal-close class="btn-cta rounded-xl px-3.5 py-2 text-sm font-medium">Listo</button>
            </div>
          </div>`);
        document.querySelector("#copy-codes")?.addEventListener("click", () => { void copyText(made.codes.join("\n"), "Códigos copiados"); });
        document.querySelector("#download-codes")?.addEventListener("click", () =>
          download("refillmx-vouchers.txt", made.codes.join("\n") + "\n", "text/plain"));
        document.querySelector("#copy-links")?.addEventListener("click", () => { void copyText(made.codes.map(link).join("\n"), "Enlaces copiados"); });
        document.querySelectorAll("#overlay-root [data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
      }
      await loadData();
      void loadCounts();
    } catch (error) { toastError(error); }
  });
}

// ---------- Shell bindings ----------
function setView(view: View, patch: Partial<typeof state> = {}) {
  state.view = view;
  state.filter = patch.filter ?? "all";
  state.sort = patch.sort ?? "recent";
  state.selected.clear();
  state.menuOpen = false;
  state.columnsOpen = false;
  state.drawerOpen = false;
  closePopover(false);
  closeModal();
  void loadData();
}
function bindShell() {
  document.querySelectorAll<HTMLElement>("[data-nav]").forEach((btn) => {
    btn.addEventListener("click", () => setView(btn.dataset.nav as View));
  });
  document.querySelectorAll<HTMLElement>("[data-quick]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const quick = btn.dataset.quick;
      if (quick === "pending") setView("charges", { filter: "PENDING" });
      else if (quick === "fund") setView("charges", { filter: "FUND_MY_TOKENS" });
      else setView("config");
    });
  });
  document.querySelectorAll<HTMLElement>("[data-pinned]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const found = state.pinned.find((a) => a.id === btn.dataset.pinned)
        ?? (state.rows as AdminAccount[]).find((a) => a.id === btn.dataset.pinned);
      if (found) openAccountDetail(btn, found);
    });
  });
  const search = document.querySelector<HTMLInputElement>("#global-search");
  let debounce = 0;
  search?.addEventListener("input", () => {
    state.search = search.value;
    clearTimeout(debounce);
    debounce = window.setTimeout(() => {
      if (state.view === "accounts" || state.view === "vouchers") void loadData();
      else renderShell();
    }, 220);
  });
  document.querySelector("#filter-select")?.addEventListener("change", (e) => {
    state.filter = (e.target as HTMLSelectElement).value;
    renderShell();
  });
  document.querySelector("#sort-select")?.addEventListener("change", (e) => {
    state.sort = (e.target as HTMLSelectElement).value;
    renderShell();
  });
  document.querySelectorAll<HTMLElement>("[data-density]").forEach((btn) => {
    btn.addEventListener("click", () => { state.density = btn.dataset.density as typeof state.density; renderShell(); });
  });
  document.querySelectorAll<HTMLElement>("[data-col-toggle]").forEach((input) => {
    input.addEventListener("change", () => {
      const key = (input as HTMLInputElement).dataset.colToggle!;
      const hidden = hiddenFor(state.view);
      if ((input as HTMLInputElement).checked) hidden.delete(key); else hidden.add(key);
      renderShell();
      // Reopen the popover after rerender so toggling several columns does not close it.
      const btn = document.querySelector<HTMLElement>("[data-action='columns']");
      if (btn) { state.columnsOpen = true; renderShell(); }
    });
  });
  document.querySelectorAll<HTMLElement>("[data-open-row]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tr = btn.closest("tr");
      const id = tr?.dataset.rowId;
      const row = state.rows.find((r) => rowId(r) === id);
      if (row) openRowDetail(btn, row);
    });
  });
  document.querySelectorAll<HTMLInputElement>("[data-row-check]").forEach((input) => {
    input.addEventListener("change", () => {
      if (input.checked) state.selected.add(input.dataset.rowCheck!);
      else state.selected.delete(input.dataset.rowCheck!);
      renderShell();
      const check = document.querySelector<HTMLInputElement>(`[data-row-check='${CSS.escape(input.dataset.rowCheck!)}']`);
      check?.focus();
    });
  });
  document.querySelector<HTMLInputElement>("#select-all")?.addEventListener("change", (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    const visible = applyClientFilters(state.rows);
    state.selected = checked ? new Set(visible.map(rowId)) : new Set();
    renderShell();
  });

  document.querySelectorAll<HTMLElement>("[data-action]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const action = btn.dataset.action;
      if (action === "open-drawer") { state.drawerOpen = true; renderShell(); }
      if (action === "close-drawer") { state.drawerOpen = false; renderShell(); }
      if (action === "menu") { state.menuOpen = !state.menuOpen; renderShell(); }
      if (action === "columns") { state.columnsOpen = !state.columnsOpen; renderShell(); }
      if (action === "refresh") { state.menuOpen = false; await loadData(); void loadCounts(); }
      if (action === "export-csv") exportCsv();
      if (action === "export-json") { state.menuOpen = false; exportJson(); }
      if (action === "logout") {
        clearKey();
        state.selected.clear();
        renderLogin("Sesión cerrada.");
      }
      if (action === "warmup") {
        try {
          const warm = await api.warmup();
          toast(warm.status === "ready" ? "GPU vLLM caliente." : "Warmup disparado: la GPU está calentando…");
          await loadData();
        } catch (e) { toastError(e); }
      }
      if (action === "cta") {
        if (state.view === "accounts") openAccountModal();
        else if (state.view === "vouchers") openVoucherModal();
        else if (state.view === "ledger") {
          const first = (state.rows as AdminLedger[])[0];
          const accountRow = first ? state.pinned.find((a) => a.id === first.account_id) : undefined;
          if (accountRow) openAdjustModal(accountRow);
          else if (state.pinned[0]) openAdjustModal(state.pinned[0]);
          else { setView("accounts"); toast("Elige una cuenta para registrar un ajuste."); }
        }
      }
      if (action === "clear-selection") { state.selected.clear(); renderShell(); }
      if (action === "bulk-export") {
        const cols = visibleColumns();
        const picked = state.rows.filter((r) => state.selected.has(rowId(r)));
        const lines = [cols.map((c) => csvCell(c.label)).join(","),
          ...picked.map((r) => cols.map((c) => csvCell(c.plain(r))).join(","))];
        download(`refillmx-${state.view}-seleccion.csv`, lines.join("\n"), "text/csv;charset=utf-8");
        toast("Selección exportada.");
      }
      if (action === "bulk-pause" || action === "bulk-resume") {
        const pause = action === "bulk-pause";
        try {
          for (const id of state.selected) {
            if (state.view === "accounts") await api.updateAccount(id, { status: pause ? "paused" : "active" });
            else await api.updateVoucher(id, { status: pause ? "paused" : "active" });
          }
          toast(pause ? "Selección pausada." : "Selección activada.");
          state.selected.clear();
          await loadData();
        } catch (e) { toastError(e); }
      }
    });
  });
  // Close transient menus on outside click (search input keeps state.search cursor handling simple).
  if (!state.menuOpen) return;
  document.addEventListener("mousedown", function onOutside(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (state.menuOpen && !target.closest("[data-action='menu']")) {
      state.menuOpen = false;
      renderShell();
      document.removeEventListener("mousedown", onOutside);
    }
  });
}

document.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  const typing = ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
  if (e.key === "/" && !typing) {
    e.preventDefault();
    document.querySelector<HTMLInputElement>("#global-search")?.focus();
  }
  if (e.key === "Escape") {
    closePopover(false);
    if (state.menuOpen || state.columnsOpen) { state.menuOpen = false; state.columnsOpen = false; renderShell(); }
  }
});

if (hasKey()) {
  void loadCounts();
  void loadData();
} else {
  renderLogin();
}

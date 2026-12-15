import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/space-grotesk/latin-500.css";
import "@fontsource/space-grotesk/latin-600.css";
import "@fontsource/space-grotesk/latin-700.css";
import "./style.css";
import { ic } from "./icons";
import type { IconName } from "./icons";
import {
  api, ApiError, currentPeriod, clearKey, clearSession, hasCredential, setSessionToken,
} from "./api";
import type {
  AdminAccount, AdminAuditor, AdminCharge, AdminConfig, AdminErrors, AdminLedger, AdminVoucher,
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
const LOGO_SVG = `<svg class="w-4 h-4 text-[#f4f4f5]" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.6 4.2c-1.4-.4-3 .1-4.1 1.1L12 7.5 9.2 6.4c-.7-.3-1.5.2-1.5 1v1.4l-2.8 3.1c-.5.5-.4 1.3.2 1.7l2 .9-1.5 4.3c-.2.7.5 1.3 1.2 1l4.9-2.2 3.1 1.4c.6.3 1.3-.1 1.4-.8l.7-4.5 2.5-3.2c.5-.6.4-1.5-.3-2l-1.3-.9 1.6-1.8c.5-.6.2-1.4-.8-1.6z"/></svg>`;
const BRAND_HTML = `CLABE<span class="font-digits text-[#9a9aa2]">402</span>`;

function badge(kind: "violet" | "green" | "amber" | "rose" | "zinc" | "sky", label: string) {
  return `<span class="badge badge-${kind}">${esc(label)}</span>`;
}
function accountStatusBadge(a: AdminAccount) {
  if (a.status === "paused") return badge("rose", "Pausado");
  if (a.status === "unclaimed") return badge("sky", "Sin reclamar");
  if (BigInt(a.balance_micros) < BigInt(Math.round(Number(a.low_balance_threshold_mxn) * 1e6))) return badge("amber", "Saldo bajo");
  return badge("green", "Activo");
}
function accountState(a: AdminAccount): "emerald" | "amber" | "rose" {
  if (a.status === "paused") return "rose";
  if (a.status === "unclaimed") return "emerald";
  if (BigInt(a.balance_micros) < BigInt(Math.round(Number(a.low_balance_threshold_mxn) * 1e6))) return "amber";
  return "emerald";
}
function voucherStatusBadge(v: AdminVoucher) {
  if (new Date(v.expires_at).getTime() < Date.now() && v.redemptions < v.max_redemptions) return badge("rose", "Expirado");
  if (v.status === "paused") return badge("amber", "Pausado");
  if (v.redemptions >= v.max_redemptions) return badge("zinc", "Agotado");
  return badge("green", "Activa");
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
  const map: Record<string, string> = {
    FUND_MY_TOKENS: "Fund My Tokens",
    SELF_TOPUP: "CREDIT_CODI",
    VOUCHER_FUND: "VOUCHER_REDEEM",
    TOPUP_CODI: "TOPUP_CODI",
    USAGE_LLM: "DEBIT_USAGE",
    ADMIN_ADJUST: "ADMIN_ADJUST",
    ADJUSTMENT: "ADJUSTMENT",
    GIFT_RECEIVED: "GIFT_RECEIVED",
  };
  return `<span class="pill-inner">${esc(map[type] ?? type)}</span>`;
}

type Column = { key: string; label: string; align?: "right"; render: (row: Row) => string; plain: (row: Row) => string };
const openRowBtn = (label: string, sub?: string) =>
  `<button type="button" class="text-left min-w-0 group" data-open-row title="Ver detalle">
     <span class="block truncate">${label}</span>
     ${sub ? `<span class="block truncate text-[11.5px] text-[#6e6e77] mt-0.5">${sub}</span>` : ""}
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
        render: (r) => { const a = r as AdminAccount; return `<span class="inline-flex items-start gap-1.5">${openRowBtn(`<span class="font-digits text-[13px] font-medium text-[#f4f4f5]">@${esc(a.handle)}</span>`, esc(a.name ?? a.email ?? ""))}${a.key_prefix ? `<button type="button" data-copy-prefix="${esc(a.key_prefix)}" title="Copiar prefijo de clave" aria-label="Copiar prefijo de clave de @${esc(a.handle)}" class="mt-0.5 w-6 h-6 rounded-[7px] text-[#52525b] hover:text-white hover:bg-white/[0.06] inline-flex items-center justify-center transition-colors shrink-0">${ic("copy")}</button>` : ""}</span>`; } },
      { key: "correo", label: "Correo", plain: (r) => (r as AdminAccount).email ?? "",
        render: (r) => `<span class="text-[13px] text-[#9a9aa2]">${esc((r as AdminAccount).email ?? "—")}</span>` },
      { key: "saldo", label: "Saldo MXN", plain: (r) => (r as AdminAccount).balance_mxn,
        render: (r) => `<span class="font-digits text-[13px] font-medium text-white">${fmtMxn((r as AdminAccount).balance_mxn)}</span>` },
      { key: "micros", label: "Micropesos", plain: (r) => (r as AdminAccount).balance_micros,
        render: (r) => `<span class="font-digits text-[12px] text-[#6e6e77]">${esc((r as AdminAccount).balance_micros)}</span>` },
      { key: "routing", label: "Routing", plain: (r) => (r as AdminAccount).routing_mode,
        render: (r) => `<span class="pill-inner">${esc((r as AdminAccount).routing_mode)}</span>` },
      { key: "estado", label: "Estado", plain: (r) => (r as AdminAccount).status,
        render: (r) => accountStatusBadge(r as AdminAccount) },
      { key: "creada", label: "Creada", align: "right", plain: (r) => (r as AdminAccount).created_at,
        render: (r) => `<span class="font-digits text-[12px] text-[#71717a] whitespace-nowrap">${fmtDate((r as AdminAccount).created_at)}</span>` },
    ],
    filters: [
      { value: "all", label: "Todas", test: () => true },
      { value: "active", label: "Activas", test: (r) => (r as AdminAccount).status === "active" },
      { value: "unclaimed", label: "Sin reclamar", test: (r) => (r as AdminAccount).status === "unclaimed" },
      { value: "gift_voucher", label: "Por regalo", test: (r) => (r as AdminAccount).registration_source === "gift_voucher" },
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
    title: "Vouchers", icon: "ticket", cta: "+ Nuevo voucher",
    columns: [
      { key: "codigo", label: "Hash SHA-256 (no redimible)", plain: (r) => (r as AdminVoucher).code_hash,
        render: (r) => { const v = r as AdminVoucher; return openRowBtn(`<span class="font-digits text-[13px] font-medium text-white">sha256:${esc(v.code_hash.slice(0, 8))}…</span>`, esc(v.campaign) + " · el código solo se ve al crear"); } },
      { key: "campana", label: "Campaña", plain: (r) => (r as AdminVoucher).campaign,
        render: (r) => `<span class="pill-inner">${esc((r as AdminVoucher).campaign)}</span>` },
      { key: "monto", label: "Monto", plain: (r) => (r as AdminVoucher).amount_mxn,
        render: (r) => `<span class="font-digits text-[13px] text-[#e4e4e7]">${fmtMxn((r as AdminVoucher).amount_mxn)}</span>` },
      { key: "usos", label: "Usos", plain: (r) => `${(r as AdminVoucher).redemptions}/${(r as AdminVoucher).max_redemptions}`,
        render: (r) => { const v = r as AdminVoucher; return `<span class="font-digits text-[12.5px] text-[#9a9aa2]">${v.redemptions}/${v.max_redemptions}</span>`; } },
      { key: "estado", label: "Estado", plain: (r) => (r as AdminVoucher).status,
        render: (r) => voucherStatusBadge(r as AdminVoucher) },
      { key: "expira", label: "Expira", plain: (r) => (r as AdminVoucher).expires_at,
        render: (r) => `<span class="font-digits text-[12px] text-[#71717a] whitespace-nowrap">${fmtDate((r as AdminVoucher).expires_at)}</span>` },
      { key: "creado", label: "Creado", align: "right", plain: (r) => (r as AdminVoucher).created_at,
        render: (r) => `<span class="font-digits text-[12px] text-[#71717a] whitespace-nowrap">${fmtDate((r as AdminVoucher).created_at)}</span>` },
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
    title: "Cobros CoDi", icon: "qrCode", cta: "Cobros",
    columns: [
      { key: "cobro", label: "Cobro", plain: (r) => (r as AdminCharge).id,
        render: (r) => { const c = r as AdminCharge; return openRowBtn(`<span class="font-digits text-[13px] font-medium text-white">${esc(c.id.slice(0, 8))}…</span>`, esc(c.handle ? "@" + c.handle : c.supporter_name ?? "")); } },
      { key: "tipo", label: "Tipo", plain: (r) => (r as AdminCharge).kind,
        render: (r) => typeBadge((r as AdminCharge).kind) },
      { key: "metodo", label: "Método", plain: (r) => (r as AdminCharge).method,
        render: (r) => `<span class="pill-inner">${esc((r as AdminCharge).method)}</span>` },
      { key: "monto", label: "Monto", plain: (r) => (r as AdminCharge).amount_mxn,
        render: (r) => `<span class="font-digits text-[13px] font-medium text-white">${fmtMxn((r as AdminCharge).amount_mxn)}</span>` },
      { key: "estado", label: "Estado", plain: (r) => (r as AdminCharge).status,
        render: (r) => chargeStatusBadge(r as AdminCharge) },
      { key: "patrocinador", label: "Patrocinador / nota", plain: (r) => (r as AdminCharge).supporter_name ?? "",
        render: (r) => { const c = r as AdminCharge; return `<span class="text-[13px] text-[#9a9aa2]">${esc(c.supporter_name ?? c.supporter_note ?? "—")}</span>`; } },
      { key: "fecha", label: "Fecha", align: "right", plain: (r) => (r as AdminCharge).created_at ?? "",
        render: (r) => `<span class="font-digits text-[12px] text-[#71717a] whitespace-nowrap">${fmtDate((r as AdminCharge).created_at)}</span>` },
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
        render: (r) => openRowBtn(`<span class="font-digits text-[12.5px] text-white">#${esc((r as AdminLedger).id)}</span>`, esc((r as AdminLedger).handle ? "@" + (r as AdminLedger).handle : "")) },
      { key: "cuenta", label: "Cuenta", plain: (r) => (r as AdminLedger).handle ?? (r as AdminLedger).account_id,
        render: (r) => `<span class="font-digits text-[12.5px] text-[#d4d4d8]">@${esc((r as AdminLedger).handle ?? "—")}</span>` },
      { key: "tipo", label: "Tipo", plain: (r) => (r as AdminLedger).type,
        render: (r) => typeBadge((r as AdminLedger).type) },
      { key: "monto", label: "Delta MXN", plain: (r) => (r as AdminLedger).amount_mxn,
        render: (r) => { const l = r as AdminLedger; const n = Number(l.amount_mxn); const neg = l.amount_micros.startsWith("-");
          const amt = Number.isFinite(n) ? "$" + Math.abs(n).toLocaleString("es-MX", { minimumFractionDigits: 2, maximumFractionDigits: 4 }) : "$" + l.amount_mxn;
          return `<span class="font-digits text-[13px] font-medium ${neg ? "text-[#a1a1aa]" : "text-[#4ade80]"}">${neg ? "-" : "+"}${amt}</span>`; } },
      { key: "micros", label: "Micropesos", plain: (r) => (r as AdminLedger).amount_micros,
        render: (r) => `<span class="font-digits text-[12px] text-[#6e6e77]">${esc((r as AdminLedger).amount_micros)}</span>` },
      { key: "saldo", label: "Saldo después", plain: (r) => (r as AdminLedger).balance_after_mxn,
        render: (r) => `<span class="font-digits text-[13px] text-[#9a9aa2]">${fmtMxn((r as AdminLedger).balance_after_mxn)}</span>` },
      { key: "fecha", label: "Fecha", align: "right", plain: (r) => (r as AdminLedger).created_at,
        render: (r) => `<span class="font-digits text-[12px] text-[#71717a] whitespace-nowrap">${fmtDate((r as AdminLedger).created_at)}</span>` },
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
  { view: "charges", label: "Cobros CoDi", icon: "qrCode" },
  { view: "ledger", label: "Ledger", icon: "book" },
  { view: "config", label: "Configuración", icon: "sliders" },
];

/* Cuentas fijadas: el backend no tiene campo "pinned"; la selección vive solo en
   este navegador (localStorage). Sin selección guardada se fijan las primeras 5
   cuentas cargadas, como hasta ahora. */
const PINNED_STORE = currentPeriod ? "clabe402.pins.current" : "clabe402.admin_pinned_accounts";
type PinnedStore = { ids: string[]; snaps: Record<string, AdminAccount>; initialized: boolean };
function loadPinnedStore(): PinnedStore {
  try {
    const raw = JSON.parse(sessionStorage.getItem(PINNED_STORE) ?? "") as Partial<PinnedStore>;
    if (Array.isArray(raw.ids)) return { ids: raw.ids, snaps: raw.snaps ?? {}, initialized: Boolean(raw.initialized) };
  } catch { /* storage corrupto: se reinicia abajo */ }
  return { ids: [], snaps: {}, initialized: false };
}
localStorage.removeItem("clabe402.admin_pinned_accounts");
const pinnedStore = loadPinnedStore();
function savePinnedStore() {
  try { sessionStorage.setItem(PINNED_STORE, JSON.stringify(pinnedStore)); } catch { /* sin storage */ }
}
function refreshPinnedSnaps(accounts: AdminAccount[]) {
  let changed = false;
  for (const a of accounts) {
    if (pinnedStore.ids.includes(a.id)) { pinnedStore.snaps[a.id] = a; changed = true; }
  }
  if (changed) savePinnedStore();
}
function initPinnedIfNeeded(accounts: AdminAccount[]) {
  if (pinnedStore.initialized) { refreshPinnedSnaps(accounts); return; }
  pinnedStore.ids = accounts.slice(0, 5).map((a) => a.id);
  for (const a of accounts.slice(0, 5)) pinnedStore.snaps[a.id] = a;
  pinnedStore.initialized = true;
  savePinnedStore();
}
const resolvePinned = (): AdminAccount[] =>
  pinnedStore.ids.map((id) => pinnedStore.snaps[id]).filter((a): a is AdminAccount => Boolean(a));
function setPinned(account: AdminAccount, pinned: boolean) {
  if (pinned) {
    if (!pinnedStore.ids.includes(account.id)) pinnedStore.ids.push(account.id);
    pinnedStore.snaps[account.id] = account;
  } else {
    pinnedStore.ids = pinnedStore.ids.filter((id) => id !== account.id);
    delete pinnedStore.snaps[account.id];
  }
  pinnedStore.initialized = true;
  savePinnedStore();
}

const state = {
  view: "accounts" as View,
  search: "",
  density: "normal" as "normal" | "compact",
  filter: "all",
  sort: "recent",
  rows: [] as Row[],
  total: 0,
  counts: { accounts: 0, vouchers: 0, charges: 0, ledger: 0 } as Record<string, number>,
  pendingCharges: null as number | null,
  pinned: [] as AdminAccount[],
  config: null as AdminConfig | null,
  errors: null as AdminErrors | null,
  auditors: null as AdminAuditor[] | null,
  selected: new Set<string>(),
  hidden: new Map<View, Set<string>>(),
  menuOpen: false,
  columnsOpen: false,
  sidebarOpen: false,
  detail: null as Row | null,
  detailKind: null as View | null,
  detailMounted: false,
  detailSeq: 0,
  loading: false,
  refreshSeq: 0,
  logoScrambled: false,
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
    clearSession();
    clearKey();
    state.detail = null; state.detailMounted = false;
    renderLogin("Tu sesión expiró o ya no es válida. Inicia sesión de nuevo.");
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
  download(`clabe402-${state.view}.csv`, lines.join("\n"), "text/csv;charset=utf-8");
  toast("CSV exportado con las filas filtradas.");
}
function exportJson() {
  download(`clabe402-${state.view}.json`, JSON.stringify(state.rows, null, 2), "application/json");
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
  state.loading = true;
  if (!state.rows.length && !isConfig() && document.querySelector("[data-nav]")) render();
  try {
    if (state.view === "config") {
      const [cfg, errors, auditors] = await Promise.all([
        api.config(), api.errors().catch(() => null), api.auditors().then((r) => r.items).catch(() => null)]);
      if (seq !== state.refreshSeq) return;
      state.config = cfg; state.errors = errors; state.auditors = auditors;
    } else if (state.view === "accounts") {
      const res = await api.accounts(state.search);
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total;
      initPinnedIfNeeded(res.data);
      state.pinned = resolvePinned();
      state.counts.accounts = res.total;
    } else if (state.view === "vouchers") {
      const res = await api.vouchers(state.search);
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total; state.counts.vouchers = res.total;
    } else if (state.view === "charges") {
      const status = state.filter === "PENDING" ? "OPEN"
        : ["PAID", "EXPIRED"].includes(state.filter) ? state.filter : undefined;
      const type = state.filter === "FUND_MY_TOKENS" ? state.filter : undefined;
      const [res, open, all] = await Promise.all([
        api.charges(status, type),
        status === "OPEN" ? null : api.charges("OPEN", undefined, 1),
        status || type ? api.charges(undefined, undefined, 1) : null,
      ]);
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total; state.counts.charges = all?.total ?? res.total;
      state.pendingCharges = open?.total ?? res.total;
    } else {
      const res = await api.ledger();
      if (seq !== state.refreshSeq) return;
      state.rows = res.data; state.total = res.total; state.counts.ledger = res.total;
    }
    if (seq === state.refreshSeq && hasCredential()) { state.loading = false; render(); }
  } catch (error) {
    if (seq === state.refreshSeq) {
      toastError(error);
      // Un 401 ya pinto el login (toastError): re-renderizar remontaria el shell encima.
      if (!(error instanceof ApiError && error.status === 401) && document.querySelector("[data-nav]")) render();
    }
  } finally {
    if (seq === state.refreshSeq) state.loading = false;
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
    if (!pinnedStore.initialized) {
      initPinnedIfNeeded((await api.accounts("", 5)).data);
    }
    state.pinned = resolvePinned();
    {
      try { state.pendingCharges = (await api.charges("OPEN", undefined, 1)).total; } catch { /* decorativo */ }
    }
    if (document.querySelector("[data-nav]")) renderShell();
  } catch { /* counts are decorative; the active view surfaces real errors */ }
}

function gpuLabel(config: AdminConfig | null) {
  const labels: Record<string, string> = { ready: "Lista", off: "Apagada", starting: "Encendiendo",
    loading: "Cargando modelo", stuck: "Sin respuesta", stopping: "Apagando", unknown: "Desconocida" };
  return labels[config?.gpu?.state ?? ""] ?? "Sin datos";
}

function navItem(item: { view: View; label: string; icon: IconName }) {
  const active = state.view === item.view;
  const count = item.view === "config" ? undefined : state.counts[item.view];
  return `<button type="button" data-nav="${item.view}" aria-current="${active ? "page" : "false"}"
    class="nav-item md-ripple w-full h-9 px-2.5 rounded-[10px] flex items-center gap-2.5 text-[13px] font-medium ${active ? "is-active" : ""}">
    <span class="text-[#71717a]">${ic(item.icon)}</span>
    <span class="flex-1 text-left">${item.label}</span>
    ${count !== undefined ? `<span class="font-digits text-[11px] px-1.5 py-0.5 rounded-[6px] ${active ? "bg-white/[0.07] text-[#d4d4d8]" : "bg-white/[0.05] text-[#71717a]"}">${count}</span>` : ""}
  </button>`;
}

function dotColor(kind: string) {
  return kind === "emerald" ? "bg-[#22c55e]" : kind === "amber" ? "bg-[#eab308]" : "bg-[#f87171]";
}

function brandBlock() {
  return `<button type="button" data-brand class="flex items-center gap-2.5 text-left group cursor-pointer focus:outline-none min-w-0">
    <span class="w-8 h-8 rounded-[10px] bg-[#18181b] border border-white/[0.1] flex items-center justify-center shrink-0">${LOGO_SVG}</span>
    <span class="leading-tight">
      <span class="brand-scramble block font-display text-[14.5px] font-semibold tracking-[0.04em] text-white">${BRAND_HTML}</span>
      <span class="block text-[11px] text-[#6e6e77]">Admin Console</span>
    </span>
  </button>`;
}

function renderShell() {
  const viewTitle = isConfig() ? "Configuración" : VIEWS[state.view as Exclude<View, "config">].title;
  const filtered = applyClientFilters(state.rows);
  const displayRows = filtered;
  const selectedCount = state.selected.size;
  const cols = visibleColumns();
  const allChecked = displayRows.length > 0 && displayRows.every((r) => state.selected.has(rowId(r)));
  // Preserva el foco/cursor de la búsqueda al re-renderizar el shell completo.
  const activeEl = document.activeElement as HTMLInputElement | null;
  const keepSearchFocus = activeEl?.id === "global-search";
  const searchCaret = keepSearchFocus ? activeEl?.selectionStart : null;
  // #toasts y #overlay-root viven fuera de #app (index.html): este re-render no los
  // toca, asi un modal abierto nunca se cierra solo por un loadData/loadCounts.

  $("#app").innerHTML = `
  <div class="h-screen flex overflow-hidden">
    ${state.sidebarOpen ? `<button type="button" aria-label="Cerrar menú" data-action="close-drawer" class="fixed inset-0 z-40 bg-black/70 backdrop-blur-[2px] lg:hidden"></button>` : ""}

    <!-- Sidebar izquierdo -->
    <aside id="admin-sidebar" class="admin-sidebar w-[256px] shrink-0 bg-[#0e0e10] border-r border-white/[0.065] flex flex-col h-full ${state.sidebarOpen ? "is-mobile-open" : ""}">
      <div class="px-4 h-16 flex items-center justify-between border-b border-white/[0.05] shrink-0">
        ${brandBlock()}
        <button type="button" class="lg:hidden w-7 h-7 rounded-[8px] text-[#71717a] hover:text-white hover:bg-white/[0.06] inline-flex items-center justify-center shrink-0" data-action="close-drawer" aria-label="Cerrar menú">${ic("x")}</button>
      </div>

      <div class="px-3.5 pt-3.5 pb-2">
        <label class="relative block">
          <span class="sr-only">Buscar en la tabla activa</span>
          <span class="absolute left-3 top-1/2 -translate-y-1/2 text-[#6e6e77] pointer-events-none">${ic("search")}</span>
          <input id="global-search" type="search" value="${esc(state.search)}" placeholder="Buscar…" autocomplete="off"
            class="w-full h-9 pl-8 pr-8 rounded-[10px] bg-[#121214] border border-white/[0.075] focus:border-white/[0.22] text-[13px] text-[#f4f4f5] placeholder:text-[#52525b] focus:outline-none transition-colors">
          <kbd class="font-digits text-[10px] text-[#6e6e77] px-1.5 py-0.5 rounded-[5px] bg-white/[0.04] border border-white/[0.07] absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none">/</kbd>
        </label>
      </div>

      <nav class="flex-1 overflow-y-auto px-3 py-2 space-y-5" aria-label="Principal">
        <div>
          <p class="px-2.5 mb-1.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#52525b]">Principal</p>
          <div class="space-y-0.5">${NAV.map(navItem).join("")}</div>
        </div>
        <div>
          <p class="px-2.5 mb-1.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#52525b]">Accesos rápidos</p>
          <div class="space-y-0.5">
            <button type="button" data-quick="pending" class="nav-item md-ripple w-full h-9 px-2.5 rounded-[10px] flex items-center gap-2.5 text-[13px]">
              <span class="text-[#a1a1aa]">${ic("clock")}</span>
              <span class="flex-1 text-left">Cobros pendientes</span>
              <span class="font-digits text-[11px] px-1.5 py-0.5 rounded-[6px] bg-[#eab308]/10 text-[#eab308] border border-[#eab308]/20">${state.pendingCharges ?? "—"}</span>
            </button>
            <button type="button" data-quick="fund" class="nav-item md-ripple w-full h-9 px-2.5 rounded-[10px] flex items-center gap-2.5 text-[13px]">
              <span class="text-[#a1a1aa]">${ic("gift")}</span>
              <span class="flex-1 text-left">Fund My Tokens</span>
              <span class="text-[#52525b]">${ic("arrowUpRight")}</span>
            </button>
            <button type="button" data-quick="gpu" class="nav-item md-ripple w-full h-9 px-2.5 rounded-[10px] flex items-center gap-2.5 text-[13px]">
              <span class="text-[#a1a1aa]">${ic("gpu")}</span>
              <span class="flex-1 text-left">GPU · ${gpuLabel(state.config)}</span>
              <span class="w-2 h-2 rounded-full ${state.config?.gpu?.state === "ready" ? "bg-[#22c55e]" : state.config?.gpu?.state === "stuck" ? "bg-red-400" : "bg-zinc-500"}" title="${gpuLabel(state.config)}"></span>
            </button>
          </div>
        </div>
        <div>
          <p class="px-2.5 mb-1.5 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#52525b]">Cuentas fijadas</p>
          <div class="space-y-1">
            ${state.pinned.length ? state.pinned.map((a) => `
              <button type="button" data-pinned="${esc(a.id)}" class="md-ripple w-full px-2.5 py-2 rounded-[10px] hover:bg-white/[0.04] flex items-center gap-2.5 text-left transition-colors">
                <span class="w-7 h-7 rounded-full bg-[#18181b] border border-white/[0.1] font-digits text-[10.5px] font-semibold text-[#e4e4e7] flex items-center justify-center shrink-0">${monogram(a.name ?? a.handle)}</span>
                <span class="flex-1 text-left min-w-0">
                  <span class="block truncate font-digits text-[12px] text-[#e4e4e7]">@${esc(a.handle)}</span>
                  <span class="block truncate font-digits text-[11px] text-[#6e6e77]">${fmtMxn(a.balance_mxn)}</span>
                </span>
                <span class="w-1.5 h-1.5 rounded-full ${dotColor(accountState(a))} shrink-0"></span>
              </button>`).join("") : `<p class="px-2 text-xs text-[#52525b]">Sin cuentas todavía.</p>`}
          </div>
        </div>
      </nav>

      <div class="border-t border-white/[0.065] px-4 py-3 flex items-center gap-2 text-xs text-[#6e6e77] shrink-0">
        <span class="text-[#52525b]">${ic("gpu")}</span><span>Lightsail · us-east-2</span>
        <span class="ml-auto w-2 h-2 rounded-full ${state.config?.health === "ok" ? "bg-[#22c55e]" : "bg-zinc-700"}" title="${state.config?.health === "ok" ? "/health ok" : "Sin sonda de salud"}"></span>
      </div>
    </aside>

    <!-- Contenido principal -->
    <main class="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
      <header class="px-5 sm:px-7 pt-5 pb-4 shrink-0">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2.5 min-w-0">
            <button type="button" class="lg:hidden btn-ghost w-9 h-9 inline-flex items-center justify-center shrink-0" data-action="open-drawer" aria-label="Abrir menú">${ic("menu")}</button>
            <h1 class="text-[22px] sm:text-[24px] font-medium tracking-[-0.03em] text-[#f4f4f5]">${viewTitle}</h1>
            ${!isConfig() ? `<span class="font-digits text-[11.5px] px-2.5 py-0.5 rounded-full bg-[#121214] border border-white/[0.08] text-[#9a9aa2]">${displayRows.length} de ${state.total}</span>` : ""}
            <span class="hidden md:inline-flex items-center gap-1.5 font-digits text-[11.5px] px-2.5 py-0.5 rounded-full bg-[#121214] border border-white/[0.08] text-[#a1a1aa]">
              <span class="text-[#71717a]">${ic("gpu")}</span><span>${esc(state.config?.model ?? "—")}</span>
            </span>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" data-period class="btn-ghost h-9 px-3 text-[13px]" title="Cambiar periodo de consulta">${currentPeriod ? "Desde el corte" : "Todo el historial"} ⇄</button>
            ${!isConfig() ? `<button type="button" data-action="export-csv" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] font-medium inline-flex items-center gap-2"><span class="text-[#a1a1aa]">${ic("download")}</span><span class="hidden sm:inline">Exportar</span></button>` : ""}
            ${isConfig()
              ? `<button type="button" data-action="refresh" class="md-ripple md-ripple-dark btn-platinum h-9 px-4 text-[13px] inline-flex items-center gap-1.5">${ic("flame")} Actualizar</button>`
              : state.view === "charges"
                ? `<button type="button" data-action="refresh" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] font-medium inline-flex items-center gap-2"><span class="text-[#a1a1aa]">${ic("activity")}</span><span class="hidden sm:inline">Actualizar</span></button>`
                : `<button type="button" data-action="cta" class="md-ripple md-ripple-dark btn-platinum h-9 px-4 text-[13px] inline-flex items-center gap-1.5"><span class="font-semibold">${ic("plus")}</span>${esc(VIEWS[state.view as Exclude<View, "config">].cta.replace("+ ", ""))}</button>`}
            <span class="relative">
              <button type="button" data-action="menu" aria-label="Más acciones" aria-haspopup="menu" aria-expanded="${state.menuOpen}" class="md-ripple btn-ghost grid place-items-center w-9 h-9">${ic("dots")}</button>
              ${state.menuOpen ? `<span role="menu" class="absolute right-0 top-11 z-30 w-52 rounded-[14px] bg-[#121214] border border-white/[0.1] p-1.5 shadow-2xl block">
                ${!isConfig() ? `<button type="button" role="menuitem" data-action="export-json" class="md-ripple flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-[#d4d4d8] hover:bg-white/[0.05]">${ic("download")} Exportar JSON</button>` : ""}
                <button type="button" role="menuitem" data-action="refresh" class="md-ripple flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-[#d4d4d8] hover:bg-white/[0.05]">${ic("activity")} Actualizar datos</button>
                <button type="button" role="menuitem" data-action="logout" class="md-ripple flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-[#f87171] hover:bg-[#f87171]/10">${ic("logout")} Cerrar sesión</button>
              </span>` : ""}
            </span>
          </div>
        </div>

        ${isConfig() ? "" : `
        <div class="mt-4 flex flex-wrap items-center justify-between gap-2.5">
          <div class="flex flex-wrap items-center gap-2.5">
            <span role="group" aria-label="Densidad" class="relative inline-flex items-center p-0.5 rounded-[10px] bg-[#121214] border border-white/[0.07]">
              <span id="density-pill" class="seg-pill"></span>
              <button type="button" data-density="normal" class="relative z-10 px-3 py-1 rounded-[8px] text-[12px] font-medium transition-colors ${state.density === "normal" ? "text-white" : "text-[#71717a] hover:text-white"}">Vista tabla</button>
              <button type="button" data-density="compact" class="relative z-10 px-3 py-1 rounded-[8px] text-[12px] font-medium transition-colors ${state.density === "compact" ? "text-white" : "text-[#71717a] hover:text-white"}">Vista compacta</button>
            </span>
            <label class="inline-flex items-center gap-2 text-[12px] text-[#71717a]"><span class="hidden sm:inline">Filtrar</span>
              <select id="filter-select" class="h-8 px-2.5 rounded-[9px] bg-[#121214] border border-white/[0.08] text-[12px] text-[#e4e4e7] focus:outline-none focus:border-white/[0.22] cursor-pointer">
                ${VIEWS[state.view as Exclude<View, "config">].filters.map((f) => `<option value="${f.value}" ${state.filter === f.value ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
              </select>
            </label>
            <label class="inline-flex items-center gap-2 text-[12px] text-[#71717a]"><span class="hidden sm:inline">Ordenar</span>
              <select id="sort-select" class="h-8 px-2.5 rounded-[9px] bg-[#121214] border border-white/[0.08] text-[12px] text-[#e4e4e7] focus:outline-none focus:border-white/[0.22] cursor-pointer">
                ${VIEWS[state.view as Exclude<View, "config">].sorts.map((f) => `<option value="${f.value}" ${state.sort === f.value ? "selected" : ""}>${esc(f.label)}</option>`).join("")}
              </select>
            </label>
          </div>
          <span class="relative">
            <button type="button" data-action="columns" aria-expanded="${state.columnsOpen}" class="md-ripple btn-ghost h-8 px-3 text-[12px] font-medium inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("columns")}</span> Columnas <span class="text-[#71717a]">${ic("chevron")}</span></button>
            ${state.columnsOpen ? `<span id="columns-pop" class="absolute right-0 top-10 z-30 w-48 p-2 rounded-[14px] bg-[#121214] border border-white/[0.1] shadow-2xl block">
              <span class="block px-2 pb-1 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#52525b]">Mostrar columnas</span>
              ${VIEWS[state.view as Exclude<View, "config">].columns.map((c) => `
                <label class="flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-[12.5px] text-[#d4d4d8] hover:bg-white/[0.05] cursor-pointer">
                  <input type="checkbox" data-col-toggle="${c.key}" ${hiddenFor(state.view).has(c.key) ? "" : "checked"} class="chk"> ${esc(c.label)}
                </label>`).join("")}
            </span>` : ""}
          </span>
        </div>`}
      </header>

      <div class="flex-1 overflow-auto px-5 sm:px-7 pb-8">
        <div class="reveal-item">
        ${isConfig() ? renderConfig() : `
        <section class="bento-surface overflow-hidden">
          <div class="table-wrap scroll-thin overflow-x-auto ${state.density === "compact" ? "row-compact" : "row-normal"}">
            <table aria-label="${esc(viewTitle)}">
              <thead><tr>
                <th class="w-10"><input id="select-all" type="checkbox" aria-label="Seleccionar todo" class="chk align-middle" ${allChecked ? "checked" : ""}></th>
                ${cols.map((c) => `<th${c.align === "right" ? ' class="text-right"' : ""}>${esc(c.label)}</th>`).join("")}
              </tr></thead>
              <tbody>
                ${state.loading && !displayRows.length ? skeletonRows(cols.length + 1)
                : displayRows.length ? displayRows.map((r) => `
                  <tr class="data-row ${state.selected.has(rowId(r)) ? "is-selected" : ""}" data-row-clickable data-row-id="${esc(rowId(r))}">
                    <td><input type="checkbox" data-row-check="${esc(rowId(r))}" ${state.selected.has(rowId(r)) ? "checked" : ""} aria-label="Seleccionar fila" class="chk align-middle"></td>
                    ${cols.map((c) => `<td>${c.render(r)}</td>`).join("")}
                  </tr>`).join("")
                : `<tr><td colspan="${cols.length + 1}" class="py-10 text-center text-sm text-[#71717a]">Sin resultados para este filtro.</td></tr>`}
              </tbody>
            </table>
          </div>
        </section>
        ${state.view === "ledger" ? `<p class="pt-3 text-xs text-[#52525b]">Ledger append-only: los asientos nunca se editan ni se borran; las correcciones entran como un nuevo <span class="font-digits">ADMIN_ADJUST</span>.</p>` : ""}`}
        </div>
      </div>
    </main>
  </div>

  <div id="bulk-bar" class="bulk-bar fixed bottom-5 left-1/2 z-30 px-3 py-2 rounded-full bg-[#161619] border border-white/[0.15] shadow-2xl flex items-center gap-2.5">
    <span class="font-digits text-[12px] text-white pl-2">${selectedCount} seleccionada${selectedCount === 1 ? "" : "s"}</span>
    <span class="w-px h-4 bg-white/[0.1]"></span>
    <button type="button" data-action="bulk-export" class="md-ripple btn-ghost h-7 px-3 !rounded-full text-[12px]">Exportar selección</button>
    ${state.view === "accounts" || state.view === "vouchers" ? `
      <button type="button" data-action="bulk-pause" class="md-ripple btn-ghost h-7 px-3 !rounded-full text-[12px]">Pausar</button>
      <button type="button" data-action="bulk-resume" class="md-ripple btn-ghost h-7 px-3 !rounded-full text-[12px]">Activar</button>` : ""}
    <button type="button" data-action="clear-selection" class="w-7 h-7 rounded-full hover:bg-white/[0.08] text-[#9a9aa2] hover:text-white inline-flex items-center justify-center transition-colors" aria-label="Limpiar selección">${ic("x")}</button>
  </div>

  ${renderDetailDrawer()}`;
  bindShell();
  if (keepSearchFocus) {
    const input = document.querySelector<HTMLInputElement>("#global-search");
    if (input) {
      input.focus();
      const pos = searchCaret ?? input.value.length;
      try { input.setSelectionRange(pos, pos); } catch { /* tipo search sin selección */ }
    }
  }
  if (!state.logoScrambled) { state.logoScrambled = true; runLogoScramble(); }
  requestAnimationFrame(positionDensityPill);
  if (selectedCount && !isConfig()) {
    requestAnimationFrame(() => requestAnimationFrame(() =>
      document.querySelector("#bulk-bar")?.classList.add("is-visible")));
  }
}

function skeletonRows(colspan: number) {
  const widths = ["w-3/5", "w-1/2", "w-2/3", "w-1/3"];
  return widths.map((w) => `<tr><td colspan="${colspan}" class="py-3"><div class="skeleton-bar ${w}"></div></td></tr>`).join("");
}

function positionDensityPill() {
  const pill = document.querySelector<HTMLElement>("#density-pill");
  const btn = document.querySelector<HTMLElement>(`[data-density="${state.density}"]`);
  if (!pill || !btn || !btn.offsetWidth) return;
  pill.style.width = btn.offsetWidth + "px";
  pill.style.transform = `translateX(${btn.offsetLeft - 2}px)`;
}

function renderConfig() {
  const cfg = state.config;
  const allow = cfg?.allow_test_cent;
  const warm = cfg?.gpu?.state === "ready";
  const card = (iconName: IconName, label: string, body: string) => `
    <article class="bento-surface p-5 space-y-4">
      <p class="flex items-center gap-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]"><span class="text-[#71717a]">${ic(iconName)}</span>${label}</p>
      ${body}
    </article>`;
  return `<section class="pb-2">
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4 max-w-4xl">
      ${card("activity", "Salud del servicio", `
        <p class="flex items-center gap-2 text-base font-medium text-white">
          <span class="w-2.5 h-2.5 rounded-full ${cfg?.health === "ok" ? "bg-[#22c55e]" : "bg-[#f87171]"}"></span>
          ${cfg ? (cfg.health === "ok" ? "/health · ok" : "/health · unavailable") : "Consultando…"}
        </p>
        <p class="text-sm text-[#9a9aa2]">Entorno: <span class="font-digits text-[#e4e4e7]">${esc(cfg?.environment ?? "Lightsail · us-east-2")}</span></p>`)}
      ${card("gpu", "Modelo activo", `
        <p><span class="pill-inner !text-[12px] !px-3 !py-1">${esc(cfg?.model ?? "—")}</span></p>
        <p class="text-sm text-[#9a9aa2]">Corte operativo · ${cfg?.period_start ? fmtDate(cfg.period_start) : "Sin aplicar"}</p>`)}
      ${card("flame", "Estado de GPU", `
        <p class="mt-2 flex items-center gap-2">${badge(warm ? "green" : "amber", gpuLabel(cfg))}
          <span class="text-xs text-[#71717a]">${cfg?.gpu?.checked_at ? "última sonda " + fmtDate(cfg.gpu.checked_at) : "sin sonda aún"}</span></p>
        <button type="button" data-action="warmup" class="md-ripple md-ripple-dark btn-platinum mt-3 inline-flex items-center gap-1.5 h-9 px-3.5 text-[13px]">${ic("flame")} Warmup GPU</button>`)}
      ${card("coins", "ALLOW_TEST_CENT", `
        <p class="mt-2">${allow === undefined ? badge("zinc", "—") : allow ? badge("amber", "Activado (pruebas)") : badge("green", "Desactivado")}</p>
        <p class="text-sm text-[#9a9aa2]">Habilita recargas de prueba de $0.01 MXN en la demo.</p>`)}
      ${card("shield", "MIN_CHAT_RESERVE_MXN", `
        <p class="mt-2 font-digits text-lg text-white">${cfg ? fmtMxn(cfg.min_chat_reserve_mxn) : "—"}</p>
        <p class="text-sm text-[#9a9aa2]">Retención mínima por solicitud de chat antes de llamar al modelo.</p>`)}
      ${card("lock", "Acceso al panel", `
        <p class="text-sm text-[#9a9aa2]">Acceso por correo con código de un solo uso. La sesión dura 12 horas y se revoca al cerrar sesión.</p>`)}
    </div>
    ${renderAuditors()}
    ${renderErrors()}
  </section>`;
}

function renderAuditors() {
  const list = state.auditors;
  const rows = (list ?? []).map((a) => `
    <div class="data-row flex flex-wrap items-center gap-3 px-4 py-3 border-t border-white/[0.06]">
      <div class="flex-1 min-w-[10rem]">
        <p class="text-sm text-white">${esc(a.label)}</p>
        <p class="text-xs text-[#71717a]">Caduca ${fmtDate(a.expires_at)} · ${a.sessions} ${a.sessions === 1 ? "sesión" : "sesiones"} · ${a.requests} consultas${a.last_seen_at ? " · visto " + fmtDate(a.last_seen_at) : ""}</p>
      </div>
      ${a.active ? badge("green", "Activo") : badge("zinc", a.revoked_at ? "Revocado" : "Caducado")}
      ${a.active ? `<button type="button" data-action="auditor-revoke" data-id="${esc(a.id)}" data-label="${esc(a.label)}" class="md-ripple btn-ghost h-8 px-3 text-[12px]">Revocar</button>` : ""}
    </div>`).join("");
  return `<article class="bento-surface mt-4 max-w-4xl overflow-hidden">
    <header class="flex flex-wrap items-center gap-3 p-5">
      <div class="flex-1 min-w-[12rem]">
        <p class="flex items-center gap-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]"><span class="text-[#71717a]">${ic("shield")}</span>Acceso de jueces (solo lectura)</p>
        <p class="mt-2 text-sm text-[#9a9aa2]">Cada juez recibe su propio enlace. Ve cobros, webhooks de pey, ledger e integridad con cuentas anónimas, sin correos ni teléfonos, y no puede mover dinero, cambiar ajustes ni prender la GPU.</p>
      </div>
      <button type="button" data-action="auditor-create" class="md-ripple md-ripple-dark btn-platinum inline-flex items-center gap-1.5 h-9 px-3.5 text-[13px]">${ic("plus")} Nuevo enlace</button>
    </header>
    ${list === null ? `<p class="px-5 pb-5 text-sm text-[#71717a]">El servidor no tiene el acceso de jueces disponible.</p>`
      : list.length ? rows : `<p class="px-5 pb-5 text-sm text-[#71717a]">Aún no hay enlaces.</p>`}
  </article>`;
}

function openAuditorModal() {
  const root = openModal(`
    ${modalHead("Nuevo enlace de juez", "Solo lectura. El enlace se muestra una sola vez.")}
    <form id="auditor-form" class="px-5 pb-5 space-y-3">
      ${field("Nombre del juez o del equipo", `<input name="label" required maxlength="60" placeholder="Jurado pey.build · Ana" class="input">`)}
      ${field("Caduca", `<input name="expires_at" type="datetime-local" class="input font-digits">`)}
      <p class="text-xs text-[#71717a]">Sin fecha, caduca el 20 de diciembre a las 23:59 (Ciudad de México). Máximo 30 días.</p>
      <div class="flex justify-end gap-2 pt-2">${CANCEL_BTN}${SUBMIT_BTN("Crear enlace", "key")}</div>
    </form>`);
  root.querySelector<HTMLFormElement>("#auditor-form")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget as HTMLFormElement);
    const when = String(form.get("expires_at") ?? "");
    try {
      const created = await api.createAuditor({
        label: String(form.get("label") ?? "").trim(),
        ...(when ? { expires_at: new Date(when).toISOString() } : {}),
      });
      const link = location.origin + created.link_path;
      const shown = openModal(`
        ${modalHead("Enlace listo", esc(created.label) + " · caduca " + fmtDate(created.expires_at))}
        <div class="px-5 pb-5 space-y-3">
          <p class="text-sm text-[#9a9aa2]">Cópialo ahora: no se vuelve a mostrar. Si se pierde, revócalo y crea otro.</p>
          <p class="font-digits text-[12px] break-all rounded-[10px] bg-white/[0.04] border border-white/[0.08] p-3 text-[#e4e4e7]">${esc(link)}</p>
          <div class="flex justify-end gap-2"><button type="button" data-modal-close class="md-ripple btn-ghost h-9 px-3.5 text-[13px]">Cerrar</button>
          <button type="button" id="auditor-copy" class="md-ripple md-ripple-dark btn-platinum h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic("copy")} Copiar enlace</button></div>
        </div>`);
      shown.querySelector("#auditor-copy")?.addEventListener("click", () => { void copyText(link, "Enlace copiado"); });
      shown.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", () => { void loadData(); }));
    } catch (error) { toastError(error); }
  });
}

function renderErrors() {
  const errors = state.errors;
  const rows = errors?.rows ?? [];
  const tone = (status: number) => status >= 500 ? "rose" : status === 402 ? "amber" : "zinc";
  return `<article class="bento-surface p-5 mt-4 max-w-4xl">
    <p class="flex items-center gap-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]"><span class="text-[#71717a]">${ic("activity")}</span> Errores de la API · últimas ${errors?.hours ?? 24} h</p>
    <p class="mt-1 text-sm text-[#9a9aa2]">Solo ruta, código y hora. No se guarda texto, cuenta ni IP.</p>
    ${!errors ? `<p class="mt-3 text-sm text-[#9a9aa2]">No se pudieron leer los errores.</p>`
      : !rows.length ? `<p class="mt-3 text-sm text-[#9a9aa2]">Sin errores en este periodo.</p>`
      : `<div class="mt-3 overflow-x-auto scroll-thin"><table class="w-full text-sm">
          <thead><tr class="text-left text-[11.5px] text-[#6e6e77] border-b border-white/[0.065]"><th class="py-2 pr-3 font-medium">Ruta</th><th class="py-2 pr-3 font-medium">HTTP</th><th class="py-2 pr-3 font-medium">Código</th><th class="py-2 pr-3 font-medium text-right">Veces</th><th class="py-2 font-medium">Último</th></tr></thead>
          <tbody>${rows.map((r) => `<tr class="border-b border-white/[0.05]">
            <td class="py-2 pr-3 font-digits text-[12.5px] text-[#d4d4d8]">${esc(r.route)}</td>
            <td class="py-2 pr-3">${badge(tone(r.status), String(r.status))}</td>
            <td class="py-2 pr-3 font-digits text-[12.5px] text-[#9a9aa2]">${esc(r.code ?? "—")}</td>
            <td class="py-2 pr-3 text-right font-digits tnum text-white">${r.count}</td>
            <td class="py-2 font-digits text-[12px] text-[#71717a] whitespace-nowrap">${fmtDate(r.last_at)}</td></tr>`).join("")}</tbody>
        </table></div>`}
  </article>`;
}

function render() {
  renderShell();
}

// ---------- Login ----------
function renderLogin(message?: string) {
  state.refreshSeq++; state.loading = false; state.menuOpen = false;
  closeModal();
  $("#app").innerHTML = `
  <div class="min-h-dvh grid place-items-center p-4">
    <section class="w-full max-w-sm rounded-[20px] bg-[#121214] border border-white/[0.1] shadow-2xl overflow-hidden reveal-item" aria-label="Acceso de administrador">
      <div class="px-5 py-4 border-b border-white/[0.065]">
        ${brandBlock()}
      </div>
      <form id="login-form" class="p-5 space-y-3" autocomplete="off">
        <h1 class="text-[15px] font-medium text-white">Acceso al panel</h1>
        <p class="text-[13px] text-[#9a9aa2]">Escribe tu correo para recibir un código de acceso.</p>
        ${message ? `<p role="alert" class="rounded-[10px] bg-[#f87171]/12 border border-[#f87171]/25 px-3 py-2 text-[13px] text-[#f87171]">${esc(message)}</p>` : ""}
        <label class="block text-[12px] text-[#71717a]">Correo de administración
          <input id="login-email" type="email" required maxlength="254" class="input mt-1.5 font-digits" autocomplete="email">
        </label>
        <button type="submit" class="md-ripple md-ripple-dark btn-platinum w-full h-10 text-[13px] inline-flex items-center justify-center gap-2">${ic("mail")} Enviarme el código</button>
        <p class="text-[11px] text-[#6e6e77]">La sesión dura 12 horas en esta pestaña.</p>
      </form>
    </section>
  </div>`;
  bindBrandScramble();
  runLogoScramble();
  const form = $<HTMLFormElement>("#login-form");
  const input = $<HTMLInputElement>("#login-email");
  input.focus();
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const value = input.value.trim();
    if (!value) return;
    form.querySelector("button")!.disabled = true;
    try {
      const sent = await api.requestCode(value);
      renderLoginOtp(sent.email_masked);
    } catch (error) {
      renderLogin(error instanceof Error ? error.message : "No se pudo enviar el código.");
    }
  });
}

function enterPanel() {
  state.rows = []; state.selected.clear(); state.detail = null; state.detailMounted = false;
  void loadCounts();
  void loadData();
  toast("Sesión iniciada.");
}

// ---------- Login paso 2: código OTP por correo ----------
function renderLoginOtp(emailMasked: string, message?: string) {
  closeModal();
  $("#app").innerHTML = `
  <div class="min-h-dvh grid place-items-center p-4">
    <section class="w-full max-w-sm rounded-[20px] bg-[#121214] border border-white/[0.1] shadow-2xl overflow-hidden reveal-item" aria-label="Verificación en dos pasos">
      <div class="px-5 py-4 border-b border-white/[0.065]">
        ${brandBlock()}
      </div>
      <form id="otp-form" class="p-5 space-y-3" autocomplete="off">
        <h1 class="text-[15px] font-medium text-white">Código de verificación</h1>
        <p class="text-[13px] text-[#9a9aa2]">Si el correo está autorizado, recibirás un código de 6 dígitos en <span class="font-digits text-[#d4d4d8]">${esc(emailMasked)}</span>. Expira en 10 minutos y solo sirve una vez.</p>
        ${message ? `<p role="alert" class="rounded-[10px] bg-[#f87171]/12 border border-[#f87171]/25 px-3 py-2 text-[13px] text-[#f87171]">${esc(message)}</p>` : ""}
        <label class="block text-[12px] text-[#71717a]">Código
          <input id="otp-code" type="text" required inputmode="numeric" autocomplete="one-time-code" maxlength="6" pattern="[0-9]{6}"
            class="input mt-1.5 font-digits text-center !text-[18px] tracking-[0.35em]" placeholder="000000">
        </label>
        <button type="submit" class="md-ripple md-ripple-dark btn-platinum w-full h-10 text-[13px] inline-flex items-center justify-center gap-2">${ic("lock")} Entrar al panel</button>
        <div class="flex items-center justify-between pt-1">
          <button type="button" id="otp-back" class="text-[12.5px] text-[#9a9aa2] hover:text-white transition-colors">← Usar otro correo</button>
          <button type="button" id="otp-resend" class="md-ripple btn-ghost h-8 px-3 text-[12px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("mail")}</span> Reenviar código</button>
        </div>
        <p class="text-[11px] text-[#6e6e77]">Si no pediste este código, ignora el correo: nadie podrá entrar sin él.</p>
      </form>
    </section>
  </div>`;
  bindBrandScramble();
  const form = $<HTMLFormElement>("#otp-form");
  const input = $<HTMLInputElement>("#otp-code");
  input.focus();
  document.querySelector("#otp-back")?.addEventListener("click", () => { clearKey(); renderLogin(); });
  document.querySelector("#otp-resend")?.addEventListener("click", async () => {
    try {
      const sent = await api.requestCode();
      toast(`Código reenviado a ${sent.email_masked}.`);
      input.value = "";
      input.focus();
    } catch (error) {
      toast(error instanceof Error ? error.message : "No se pudo reenviar el código.");
    }
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = input.value.trim();
    if (!/^\d{6}$/.test(code)) return;
    try {
      const verified = await api.verifyCode(code);
      setSessionToken(verified.session_token);
      clearKey();
      enterPanel();
    } catch (error) {
      renderLoginOtp(emailMasked, error instanceof ApiError
        ? error.message
        : "Código inválido o expirado. Revisa tu correo e intenta de nuevo.");
    }
  });
}

// ---------- Logo scramble (720 ms, glifos de la marca) ----------
const SCRAMBLE_GLYPHS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789/-*$#@%&_";
let scrambleRaf: number | null = null;
function runLogoScramble(el?: HTMLElement | null) {
  const target = el ?? document.querySelector<HTMLElement>(".brand-scramble");
  if (!target) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) { target.innerHTML = BRAND_HTML; return; }
  if (scrambleRaf) cancelAnimationFrame(scrambleRaf);
  const text = "CLABE402";
  const start = performance.now();
  const frame = (now: number) => {
    const progress = Math.min(1, (now - start) / 720);
    const locked = Math.floor(progress * text.length);
    let html = "";
    for (let i = 0; i < text.length; i++) {
      const isNum = i >= 5;
      if (i < locked || progress >= 1) {
        html += isNum ? `<span class="font-digits text-[#9a9aa2]">${text[i]}</span>` : `<span class="text-white">${text[i]}</span>`;
      } else {
        const g = SCRAMBLE_GLYPHS[Math.floor(Math.random() * SCRAMBLE_GLYPHS.length)];
        html += `<span class="font-digits ${isNum ? "text-[#9a9aa2]/50" : "text-white/40"}">${g}</span>`;
      }
    }
    target.innerHTML = html;
    if (progress < 1) scrambleRaf = requestAnimationFrame(frame);
    else { target.innerHTML = BRAND_HTML; scrambleRaf = null; }
  };
  scrambleRaf = requestAnimationFrame(frame);
}
function bindBrandScramble() {
  document.querySelectorAll<HTMLElement>("[data-brand]").forEach((el) => {
    el.addEventListener("mouseenter", () => runLogoScramble(el.querySelector<HTMLElement>(".brand-scramble")));
    el.addEventListener("click", () => runLogoScramble(el.querySelector<HTMLElement>(".brand-scramble")));
  });
}

// ---------- Detail drawer ----------
function resolveDetail(): Row | null {
  if (!state.detail) return null;
  if (state.detailKind && state.view === state.detailKind) {
    const fresh = state.rows.find((r) => rowId(r) === rowId(state.detail!));
    if (fresh) return fresh;
  }
  return state.detail;
}
function syncDetail(patch: Record<string, unknown>) {
  if (state.detail) state.detail = { ...state.detail, ...patch } as Row;
}
function openDetail(row: Row, kind: View) {
  state.detail = row;
  state.detailKind = kind;
  state.detailMounted = false;
  const seq = ++state.detailSeq;
  renderShell();
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (seq !== state.detailSeq) return;
    document.querySelector("#detail-drawer")?.classList.add("is-open");
    state.detailMounted = true;
  }));
}
function closeDetail() {
  if (!state.detail) return;
  const seq = ++state.detailSeq;
  document.querySelector("#detail-drawer")?.classList.remove("is-open");
  state.detailMounted = false;
  setTimeout(() => {
    if (seq !== state.detailSeq) return;
    state.detail = null; state.detailKind = null;
    if (document.querySelector("[data-nav]")) renderShell();
  }, 260);
}
function detailRows(title: string, rows: [IconName, string, string, boolean?][]) {
  return `<div>
    <p class="text-[10.5px] font-medium uppercase tracking-[0.08em] text-[#6e6e77]">${esc(title)}</p>
    <dl class="mt-2 space-y-2">
      ${rows.map(([iconName, label, value, mono]) => `
        <div class="flex items-center gap-2.5 text-[13px]">
          <span class="text-[#52525b]">${ic(iconName)}</span>
          <dt class="w-24 shrink-0 text-[#71717a]">${esc(label)}</dt>
          <dd class="flex-1 min-w-0 truncate text-[#e4e4e7] ${mono === false ? "" : "font-digits text-[12.5px]"}">${esc(value)}</dd>
        </div>`).join("")}
    </dl></div>`;
}
function drawerHeader(title: string, subtitle: string) {
  return `<div class="px-5 h-16 border-b border-white/[0.065] flex items-center justify-between shrink-0">
    <div class="min-w-0">
      <h2 class="text-[15px] font-medium text-white truncate">${esc(title)}</h2>
      <p class="font-digits text-[11.5px] text-[#71717a] truncate">${esc(subtitle)}</p>
    </div>
    <button id="drawer-close" type="button" aria-label="Cerrar detalle" class="w-8 h-8 rounded-[9px] hover:bg-white/[0.06] text-[#71717a] hover:text-white inline-flex items-center justify-center transition-colors shrink-0">${ic("x")}</button>
  </div>`;
}
function accountDrawerBody(a: AdminAccount) {
  const paused = a.status === "paused";
  const isPinned = pinnedStore.ids.includes(a.id);
  return `
  <div class="p-4 rounded-[16px] bg-[#121214] border border-white/[0.07]">
    <div class="flex items-center justify-between">
      <span class="text-[11.5px] text-[#71717a]">Saldo actual</span>
      <span class="font-digits text-[11px] text-[#6e6e77]">${esc(a.balance_micros)} µMXN</span>
    </div>
    <div class="mt-1 flex items-baseline gap-1.5">
      <span class="font-display text-[34px] font-semibold text-white leading-none">${fmtMxn(a.balance_mxn)}</span>
      <span class="font-digits text-[12px] text-[#71717a]">MXN</span>
    </div>
    <form id="drawer-adjust-form" class="mt-4 flex gap-2">
      <input id="drawer-credit-amt" name="amount_mxn" inputmode="decimal" placeholder="20.000000" aria-label="Monto a abonar en MXN"
        class="input flex-1 !h-9 font-digits text-[13px]" autocomplete="off">
      <button type="submit" class="md-ripple md-ripple-dark btn-platinum h-9 px-3.5 text-[12.5px] shrink-0">Abonar MXN</button>
    </form>
    <p id="drawer-adjust-error" role="alert" class="hidden mt-2 rounded-[10px] bg-[#f87171]/12 border border-[#f87171]/25 px-3 py-2 text-[12.5px] text-[#f87171]"></p>
    <div class="mt-2.5 flex items-center justify-between">
      <span class="font-digits text-[11px] text-[#52525b]">1 MXN = 1,000,000 micropesos</span>
      <button type="button" id="drawer-adjust-more" class="md-ripple btn-ghost h-7 px-2.5 text-[11.5px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("coins")}</span> Ajuste append…</button>
    </div>
  </div>

  ${detailRows("Detalles", [
    ["wallet", "Saldo MXN", fmtMxn(a.balance_mxn)],
    ["hash", "Micropesos", a.balance_micros],
    ["mail", "Correo", a.email ?? "—"],
    ["key", "API key", a.key_prefix ? a.key_prefix + "…" : "—"],
    ["route", "Routing", a.routing_mode],
    ["activity", "Estado", paused ? "Pausado" : "Activo"],
    ["calendar", "Creada", fmtDate(a.created_at)],
  ])}

  ${a.key_prefix ? `<div>
    <button type="button" id="drawer-copy-key" class="md-ripple btn-ghost h-8 px-3 text-[12px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("copy")}</span> Copiar prefijo de clave</button>
    <p class="mt-1.5 text-[11px] text-[#52525b]">La llave completa solo se muestra al crear la cuenta; el servidor guarda únicamente su hash SHA-256.</p>
  </div>` : ""}

  <form id="drawer-edit-form" class="space-y-3">
    <div>
      <label class="block text-[12px] text-[#71717a] mb-1.5" for="drawer-name">Nombre</label>
      <input id="drawer-name" name="name" maxlength="120" value="${esc(a.name ?? "")}" class="input" placeholder="Nombre visible" autocomplete="off">
    </div>
    <div>
      <label class="block text-[12px] text-[#71717a] mb-1.5" for="drawer-email">Correo electrónico</label>
      <input id="drawer-email" name="email" type="email" maxlength="254" value="${esc(a.email ?? "")}" class="input" placeholder="usuario@dominio.com" autocomplete="off">
    </div>
    <div class="grid grid-cols-2 gap-3">
      <div>
        <label class="block text-[12px] text-[#71717a] mb-1.5" for="drawer-routing">Routing</label>
        <select id="drawer-routing" name="routing_mode" class="input font-digits">
          <option value="manual" ${a.routing_mode === "manual" ? "selected" : ""}>manual</option>
          <option value="auto_saver" ${a.routing_mode === "auto_saver" ? "selected" : ""}>auto_saver</option>
        </select>
      </div>
      <div>
        <label class="block text-[12px] text-[#71717a] mb-1.5" for="drawer-status">Estado</label>
        <select id="drawer-status" name="status" class="input">
          <option value="active" ${a.status !== "paused" ? "selected" : ""}>Activo</option>
          <option value="paused" ${a.status === "paused" ? "selected" : ""}>Pausado</option>
        </select>
      </div>
    </div>
    <label class="flex items-center justify-between p-3 rounded-[12px] bg-[#121214] border border-white/[0.07] cursor-pointer">
      <span class="text-[13px] text-[#d4d4d8]">Fijar en barra lateral</span>
      <input id="drawer-pin" type="checkbox" class="chk" ${isPinned ? "checked" : ""}>
    </label>
    <p class="text-[11px] text-[#52525b]">Fijar se guarda solo en este navegador. Nombre, correo, routing y estado se guardan en el servidor al pulsar Guardar cambios.</p>
    <p id="drawer-edit-error" role="alert" class="hidden rounded-[10px] bg-[#f87171]/12 border border-[#f87171]/25 px-3 py-2 text-[12.5px] text-[#f87171]"></p>
    <div class="pt-1 flex items-center gap-2">
      <button type="submit" class="md-ripple md-ripple-dark btn-platinum flex-1 h-10 text-[13px]">Guardar cambios</button>
      <button type="button" id="drawer-toggle" class="md-ripple ${paused ? "btn-platinum" : "btn-ghost"} h-10 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic(paused ? "play" : "pause")} ${paused ? "Activar" : "Pausar"}</button>
    </div>
  </form>`;
}
function voucherDrawerBody(v: AdminVoucher) {
  const paused = v.status === "paused";
  return `
  ${detailRows("Detalles", [
    ["hash", "SHA-256", v.code_hash.slice(0, 20) + "…"],
    ["ticket", "Campaña", v.campaign],
    ["coins", "Monto", fmtMxn(v.amount_mxn)],
    ["check", "Usos", `${v.redemptions} de ${v.max_redemptions}`],
    ["calendar", "Expira", fmtDate(v.expires_at)],
    ["activity", "Estado", paused ? "Pausado" : "Activo"],
  ])}
  <p class="text-[12.5px] text-[#9a9aa2]">Huella SHA-256: el código RFL-… solo se mostró al crear el voucher y no se puede recuperar.</p>
  <div class="flex flex-wrap items-center gap-2 pt-1">
    <span class="mr-auto">${voucherStatusBadge(v)}</span>
    ${v.gift_id ? "" : `<button type="button" id="drawer-reset" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("check")}</span> Resetear</button>`}
    <button type="button" id="drawer-edit" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("pencil")}</span> Editar</button>
    <button type="button" id="drawer-toggle" class="md-ripple ${paused ? "btn-platinum" : "btn-ghost"} h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic(paused ? "play" : "pause")} ${paused ? "Activar" : "Pausar"}</button>
  </div>`;
}
function chargeDrawerBody(c: AdminCharge) {
  return `
  ${detailRows("Detalles", [
    ["receipt", "Cobro", c.id.slice(0, 20) + "…"],
    ["hash", "Pey charge", c.pey_charge_id ?? "—"],
    ["wallet", "Monto", fmtMxn(c.amount_mxn)],
    ["route", "Método", c.method],
    ["gift", "Tipo", c.kind],
    ["mail", "Patrocinador", c.supporter_name ?? "—"],
    ["calendar", "Creado", fmtDate(c.created_at)],
  ])}
  <div class="flex flex-wrap items-center gap-2 pt-1">
    <span class="mr-auto">${chargeStatusBadge(c)}</span>
    <button type="button" id="drawer-copy" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("copy")}</span> Copiar charge_id</button>
  </div>
  <p class="text-[12.5px] text-[#9a9aa2]">Los cobros se confirman por webhook firmado; aquí solo lectura.</p>`;
}
function ledgerDrawerBody(l: AdminLedger) {
  return `
  ${detailRows("Detalles", [
    ["book", "Tipo", l.type],
    ["wallet", "Monto MXN", fmtMxn(l.amount_mxn)],
    ["hash", "Micropesos", l.amount_micros],
    ["coins", "Saldo después", fmtMxn(l.balance_after_mxn)],
    ["key", "Idempotencia", l.idempotency_key.slice(0, 24) + "…"],
    ["calendar", "Fecha", fmtDate(l.created_at)],
  ])}
  <div class="pt-1">
    <button type="button" id="drawer-copy" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5"><span class="text-[#a1a1aa]">${ic("copy")}</span> Copiar idempotency_key</button>
  </div>
  <p class="flex items-start gap-1.5 text-[12.5px] text-[#9a9aa2]"><span class="text-[#71717a] mt-0.5">${ic("lock")}</span> Asiento inmutable: nunca se edita ni se borra (trigger append-only). Para corregir, registra un ajuste.</p>`;
}
function renderDetailDrawer() {
  const detail = resolveDetail();
  if (!detail) return "";
  const kind = state.detailKind ?? state.view;
  let title = "Detalle", subtitle = "", body = "";
  if (kind === "accounts") {
    const a = detail as AdminAccount;
    title = a.name || "@" + a.handle; subtitle = "@" + a.handle; body = accountDrawerBody(a);
  } else if (kind === "vouchers") {
    const v = detail as AdminVoucher;
    title = "Voucher"; subtitle = "sha256:" + v.code_hash.slice(0, 8) + "…"; body = voucherDrawerBody(v);
  } else if (kind === "charges") {
    const c = detail as AdminCharge;
    title = "Cobro CoDi"; subtitle = c.handle ? "@" + c.handle : c.id.slice(0, 13) + "…"; body = chargeDrawerBody(c);
  } else if (kind === "ledger") {
    const l = detail as AdminLedger;
    title = "Ledger · append-only"; subtitle = l.handle ? "@" + l.handle : "#" + l.id; body = ledgerDrawerBody(l);
  }
  return `<div id="detail-drawer" class="drawer-wrap fixed inset-0 z-50 bg-black/65 backdrop-blur-[2px] flex justify-end ${state.detailMounted ? "is-open" : ""}">
    <div class="drawer-panel w-full max-w-md h-full bg-[#0e0e10] border-l border-white/[0.08] flex flex-col shadow-2xl" role="dialog" aria-modal="true" aria-label="${esc(title)}">
      ${drawerHeader(title, subtitle)}
      <div class="flex-1 overflow-y-auto p-5 space-y-5 scroll-thin">${body}</div>
    </div>
  </div>`;
}
function bindDetailDrawer() {
  const wrap = document.querySelector<HTMLElement>("#detail-drawer");
  if (!wrap) return;
  const detail = resolveDetail();
  if (!detail) return;
  wrap.addEventListener("click", (e) => { if (e.target === wrap) closeDetail(); });
  document.querySelector("#drawer-close")?.addEventListener("click", closeDetail);
  const kind = state.detailKind ?? state.view;

  if (kind === "accounts") {
    const a = detail as AdminAccount;
    const adjustForm = document.querySelector<HTMLFormElement>("#drawer-adjust-form");
    adjustForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const errEl = document.querySelector<HTMLElement>("#drawer-adjust-error");
      const showErr = (msg: string) => { if (errEl) { errEl.textContent = msg; errEl.classList.remove("hidden"); } };
      const raw = String(new FormData(adjustForm).get("amount_mxn") ?? "").trim();
      const micros = decimalToMicros(raw);
      if (!micros || micros === "0" || micros.startsWith("-")) {
        showErr("Escribe un abono válido mayor que cero (máx. 6 decimales). Para montos negativos usa «Ajuste append».");
        return;
      }
      const btn = adjustForm.querySelector<HTMLButtonElement>("button[type=submit]");
      if (btn) btn.disabled = true;
      try {
        const result = await api.adjust(a.id, {
          amount_micros: micros,
          idempotency_key: `admin-drawer-${a.id}-${crypto.randomUUID()}`,
        });
        syncDetail({ balance_micros: result.balance_micros, balance_mxn: result.balance_mxn });
        const snap = pinnedStore.snaps[a.id];
        if (snap) { pinnedStore.snaps[a.id] = { ...snap, balance_micros: result.balance_micros, balance_mxn: result.balance_mxn }; savePinnedStore(); state.pinned = resolvePinned(); }
        toast(`Abono registrado en @${a.handle}: nuevo saldo ${fmtMxn(result.balance_mxn)}.`);
        await loadData();
        void loadCounts();
      } catch (error) {
        showErr(error instanceof ApiError && error.status === 422
          ? "Ese ajuste dejaría el saldo negativo. Reduce el monto."
          : error instanceof Error ? error.message : "No se pudo registrar el ajuste.");
        if (btn) btn.disabled = false;
      }
    });
    document.querySelector("#drawer-adjust-more")?.addEventListener("click", () => openAdjustModal(a));
    document.querySelector("#drawer-copy-key")?.addEventListener("click", () => {
      void copyText(a.key_prefix ?? "", "Prefijo de clave copiado");
    });
    const editForm = document.querySelector<HTMLFormElement>("#drawer-edit-form");
    editForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const data = new FormData(editForm);
      const errEl = document.querySelector<HTMLElement>("#drawer-edit-error");
      const payload: Record<string, unknown> = {
        name: String(data.get("name") ?? "").trim() || undefined,
        email: String(data.get("email") ?? "").trim() || undefined,
        routing_mode: String(data.get("routing_mode")),
        status: String(data.get("status")),
      };
      const btn = editForm.querySelector<HTMLButtonElement>("button[type=submit]");
      if (btn) btn.disabled = true;
      try {
        const updated = await api.updateAccount(a.id, payload);
        setPinned(updated, (document.querySelector<HTMLInputElement>("#drawer-pin"))?.checked ?? false);
        state.pinned = resolvePinned();
        syncDetail({ ...updated });
        toast("Cuenta actualizada.");
        await loadData();
        void loadCounts();
      } catch (error) {
        if (errEl) { errEl.textContent = error instanceof Error ? error.message : "No se pudo guardar la cuenta."; errEl.classList.remove("hidden"); }
        if (btn) btn.disabled = false;
      }
    });
    document.querySelector("#drawer-toggle")?.addEventListener("click", async () => {
      const paused = a.status === "paused";
      try {
        await api.updateAccount(a.id, { status: paused ? "active" : "paused" });
        syncDetail({ status: paused ? "active" : "paused" });
        toast(paused ? "Cuenta activada." : "Cuenta pausada.");
        await loadData();
      } catch (e) { toastError(e); }
    });
  } else if (kind === "vouchers") {
    const v = detail as AdminVoucher;
    document.querySelector("#drawer-edit")?.addEventListener("click", () => openVoucherModal(v));
    document.querySelector("#drawer-reset")?.addEventListener("click", () => openResetVoucherModal(v));
    document.querySelector("#drawer-toggle")?.addEventListener("click", async () => {
      const paused = v.status === "paused";
      try {
        await api.updateVoucher(v.id, { status: paused ? "active" : "paused" });
        syncDetail({ status: paused ? "active" : "paused" });
        toast(paused ? "Voucher activado." : "Voucher pausado.");
        await loadData();
      } catch (e) { toastError(e); }
    });
  } else if (kind === "charges") {
    const c = detail as AdminCharge;
    document.querySelector("#drawer-copy")?.addEventListener("click", () => { void copyText(c.id, "charge_id copiado"); });
  } else if (kind === "ledger") {
    const l = detail as AdminLedger;
    document.querySelector("#drawer-copy")?.addEventListener("click", () => { void copyText(l.idempotency_key, "Idempotency key copiada"); });
  }
}
function openRowDetail(row: Row, kind: View = state.view) {
  openDetail(row, kind);
}

// ---------- Modals ----------
function openModal(html: string) {
  const root = $("#overlay-root");
  root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
    <section role="dialog" aria-modal="true" class="modal-panel w-full max-w-md rounded-[20px] bg-[#121214] border border-white/[0.1] shadow-2xl max-h-[92dvh] overflow-y-auto scroll-thin">${html}</section>
  </div>`;
  const backdrop = root.querySelector<HTMLElement>("[data-modal-backdrop]")!;
  requestAnimationFrame(() => requestAnimationFrame(() => backdrop.classList.add("is-open")));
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
    <div class="flex-1 min-w-0"><h2 class="text-[15px] font-medium text-white">${esc(title)}</h2>
    ${sub ? `<p class="text-[13px] text-[#9a9aa2] mt-0.5">${sub}</p>` : ""}</div>
    <button type="button" data-modal-close aria-label="Cerrar" class="md-ripple w-7 h-7 rounded-[8px] hover:bg-white/[0.06] text-[#71717a] hover:text-white inline-flex items-center justify-center transition-colors shrink-0">${ic("x")}</button>
  </header>`;
const field = (label: string, inner: string) =>
  `<label class="block text-[12px] text-[#71717a]">${esc(label)}<span class="block mt-1.5">${inner}</span></label>`;
const CANCEL_BTN = `<button type="button" data-modal-close class="md-ripple btn-ghost h-9 px-3.5 text-[13px]">Cancelar</button>`;
const SUBMIT_BTN = (label: string, iconName?: IconName) =>
  `<button type="submit" class="md-ripple md-ripple-dark btn-platinum h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${iconName ? ic(iconName) : ""}${label}</button>`;

function openAccountModal(existing?: AdminAccount) {
  const root = openModal(`
    ${modalHead(existing ? "Editar cuenta" : "Nueva cuenta", existing ? `<span class="font-digits">@${esc(existing.handle)}</span>` : "Se crea con su propia API key (se muestra una sola vez)")}
    <form id="account-form" class="px-5 pb-5 space-y-3">
      ${existing ? "" : field("Handle", `<input name="handle" required pattern="[A-Za-z0-9_-]{1,64}" placeholder="dev-nombre" class="input font-digits">`)}
      ${field("Nombre", `<input name="name" maxlength="120" value="${esc(existing?.name ?? "")}" class="input" placeholder="Nombre visible">`)}
      ${field("Correo", `<input name="email" type="email" maxlength="254" value="${esc(existing?.email ?? "")}" class="input" placeholder="persona@example.com">`)}
      <div class="grid grid-cols-2 gap-3">
        ${field("Routing", `<select name="routing_mode" class="input font-digits">
          <option value="manual" ${existing?.routing_mode === "manual" ? "selected" : ""}>manual</option>
          <option value="auto_saver" ${existing?.routing_mode === "auto_saver" ? "selected" : ""}>auto_saver</option></select>`)}
        ${field("Estado", `<select name="status" class="input">
          <option value="active" ${existing?.status !== "paused" ? "selected" : ""}>Activo</option>
          <option value="paused" ${existing?.status === "paused" ? "selected" : ""}>Pausado</option></select>`)}
      </div>
      ${existing ? "" : field("Saldo inicial (MXN, opcional)", `<input name="balance_mxn" inputmode="decimal" placeholder="0.000000" class="input font-digits">`)}
      <div class="flex justify-end gap-2 pt-1">
        ${CANCEL_BTN}
        ${SUBMIT_BTN(existing ? "Guardar cambios" : "Crear cuenta", "check")}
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
        const updated = await api.updateAccount(existing.id, payload);
        syncDetail({ ...updated });
        toast("Cuenta actualizada.");
        closeModal();
      } else {
        const created = await api.createAccount({
          ...payload,
          handle: String(data.get("handle") ?? "").trim(),
          balance_mxn: String(data.get("balance_mxn") ?? "").trim() || undefined,
        });
        initPinnedIfNeeded([created.account]);
        closeModal();
        openModal(`
          ${modalHead("Cuenta creada", `API key de <span class="font-digits">@${esc(created.account.handle)}</span> — guárdala ahora, no se vuelve a mostrar.`)}
          <div class="px-5 pb-5 space-y-3">
            <p class="rounded-[10px] bg-[#18181b] border border-white/[0.08] px-3 py-2.5 font-digits text-[12px] text-white break-all select-all">${esc(created.api_key)}</p>
            <div class="flex justify-end gap-2">
              <button type="button" id="copy-created-key" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic("copy")} Copiar llave completa</button>
              <button type="button" data-modal-close class="md-ripple md-ripple-dark btn-platinum h-9 px-3.5 text-[13px]">Listo</button>
            </div>
          </div>`);
        document.querySelector("#copy-created-key")?.addEventListener("click", () => { void copyText(created.api_key, "Llave completa copiada"); });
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
    ${modalHead("Ajuste append", `Asiento <span class="font-digits">ADMIN_ADJUST</span> para <span class="font-digits">@${esc(account.handle)}</span> · saldo actual <span class="font-digits">${fmtMxn(account.balance_mxn)}</span>`)}
    <form id="adjust-form" class="px-5 pb-5 space-y-3">
      ${field("Monto (MXN, puede ser negativo)", `<input id="adjust-amount" name="amount_mxn" required inputmode="decimal" placeholder="10.000000" class="input font-digits">`)}
      <p class="text-xs text-[#6e6e77]">Equivale a <span id="adjust-micros" class="font-digits text-[#d4d4d8]">0 micropesos</span> (1 MXN = 1,000,000). El servidor rechaza cualquier ajuste que deje el saldo negativo.</p>
      ${field("Motivo (opcional)", `<input name="reason" maxlength="280" class="input" placeholder="Soporte, cortesía, corrección…">`)}
      <p id="adjust-error" role="alert" class="hidden rounded-[10px] bg-[#f87171]/12 border border-[#f87171]/25 px-3 py-2 text-[13px] text-[#f87171]"></p>
      <div class="flex justify-end gap-2 pt-1">
        ${CANCEL_BTN}
        ${SUBMIT_BTN("Registrar ajuste", "coins")}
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
      syncDetail({ balance_micros: result.balance_micros, balance_mxn: result.balance_mxn });
      const snap = pinnedStore.snaps[account.id];
      if (snap) {
        pinnedStore.snaps[account.id] = { ...snap, balance_micros: result.balance_micros, balance_mxn: result.balance_mxn };
        savePinnedStore(); state.pinned = resolvePinned();
      }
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

function openResetVoucherModal(v: AdminVoucher) {
  const root = openModal(`
    ${modalHead("Resetear voucher", "El código volverá a poder redimirse, incluso desde la misma red.")}
    <div class="px-5 pb-5 space-y-3">
      <p class="text-[13px] text-[#9a9aa2]">Esto pone los usos en <span class="font-digits font-medium text-white">0/${v.max_redemptions}</span>, borra el registro de canjes por red, activa el voucher y le da <strong class="text-white">14 días</strong> más de vigencia. Las cuentas ya creadas con este código conservan su saldo.</p>
      <p class="font-digits text-[11px] text-[#6e6e77]">sha256:${esc(v.code_hash.slice(0, 16))}… · ${fmtMxn(v.amount_mxn)} · ${esc(v.campaign)}</p>
      <div class="flex justify-end gap-2 pt-1">
        ${CANCEL_BTN}
        <button type="button" id="reset-confirm" class="md-ripple md-ripple-dark btn-platinum h-9 px-3.5 text-[13px]">Resetear voucher</button>
      </div>
    </div>`);
  root.querySelectorAll("[data-modal-close]").forEach((b) => b.addEventListener("click", closeModal));
  root.querySelector("#reset-confirm")?.addEventListener("click", async () => {
    try {
      const res = await api.resetVoucher(v.id);
      syncDetail({ ...res });
      closeModal();
      toast(`Voucher reseteado: ${res.cleared_redemptions} canje(s) liberado(s). Ya puede redimirse otra vez.`);
      await loadData();
      void loadCounts();
    } catch (e) { toastError(e); }
  });
}

function openVoucherModal(existing?: AdminVoucher) {
  const root = openModal(`
    ${modalHead(existing ? "Editar voucher" : "Crear voucher", existing ? "Actualiza campaña, usos, estado o expiración" : "El código se muestra una sola vez; en la BD solo vive su SHA-256")}
    <form id="voucher-form" class="px-5 pb-5 space-y-3">
      ${existing ? "" : field("Monto por uso (MXN)", `<input name="amount_mxn" required inputmode="decimal" placeholder="20.000000" class="input font-digits">`)}
      <div class="grid grid-cols-2 gap-3">
        ${field("Campaña", `<input name="campaign" required maxlength="40" value="${esc(existing?.campaign ?? "admin")}" class="input font-digits">`)}
        ${field("Usos máximos", `<input name="max_redemptions" required type="number" min="1" max="1000" value="${existing?.max_redemptions ?? 1}" class="input font-digits">`)}
      </div>
      ${existing
        ? `${field("Estado", `<select name="status" class="input"><option value="active" ${existing.status === "active" ? "selected" : ""}>Activo</option><option value="paused" ${existing.status === "paused" ? "selected" : ""}>Pausado</option></select>`)}
           ${field("Expira", `<input name="expires_at" type="date" value="${esc(existing.expires_at.slice(0, 10))}" class="input">`)}`
        : `<div class="grid grid-cols-2 gap-3">
             ${field("Días de vigencia", `<input name="days" type="number" min="1" max="365" value="14" class="input font-digits">`)}
             ${field("Cantidad de códigos", `<input name="count" type="number" min="1" max="20" value="1" class="input font-digits">`)}
           </div>
           ${field("Horas de acceso tras canjear (0 = sin vencimiento)", `<input name="access_hours" type="number" min="0" max="8760" value="24" class="input font-digits">`)}`}
      <div class="flex justify-end gap-2 pt-1">
        ${CANCEL_BTN}
        ${SUBMIT_BTN(existing ? "Guardar cambios" : "Crear voucher", "check")}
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
        const patch: Record<string, unknown> = {
          campaign: String(data.get("campaign")).trim(),
          max_redemptions: Number(data.get("max_redemptions")),
          status: String(data.get("status")),
          ...(expires ? { expires_at: new Date(expires + "T23:59:59").toISOString() } : {}),
        };
        const updated = await api.updateVoucher(existing.id, patch);
        syncDetail({ ...updated });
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
        // Enlace listo para LinkedIn: la página de acceso llena el código desde el #.
        const link = (code: string) => `https://www.clabe402.xyz/acceso#${encodeURIComponent(code)}`;
        closeModal();
        openModal(`
          ${modalHead("Voucher creado", "Guarda estos códigos ahora (copiar o descargar): es la única vez que se muestran. En la BD solo queda su SHA-256 y la lista del admin ya no puede recuperarlos.")}
          <div class="px-5 pb-5 space-y-3">
            ${made.codes.map((code) => `<p class="rounded-[10px] bg-[#18181b] border border-white/[0.08] px-3 py-2.5 font-digits text-[13px] text-white select-all">${esc(code)}</p>
              <p class="-mt-1.5 px-1 font-digits text-[11px] text-[#9a9aa2] break-all select-all">${esc(link(code))}</p>`).join("")}
            <div class="flex flex-wrap justify-end gap-2">
              <button type="button" id="download-codes" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic("download")} Descargar .txt</button>
              <button type="button" id="copy-codes" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic("copy")} Copiar códigos</button>
              <button type="button" id="copy-links" class="md-ripple btn-ghost h-9 px-3.5 text-[13px] inline-flex items-center gap-1.5">${ic("copy")} Copiar enlace para LinkedIn</button>
              <button type="button" data-modal-close class="md-ripple md-ripple-dark btn-platinum h-9 px-3.5 text-[13px]">Listo</button>
            </div>
          </div>`);
        document.querySelector("#copy-codes")?.addEventListener("click", () => { void copyText(made.codes.join("\n"), "Códigos copiados"); });
        document.querySelector("#download-codes")?.addEventListener("click", () =>
          download("clabe402-vouchers.txt", made.codes.join("\n") + "\n", "text/plain"));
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
  if (state.view !== view) { state.rows = []; state.total = 0; }
  state.view = view;
  state.filter = patch.filter ?? "all";
  state.sort = patch.sort ?? "recent";
  state.selected.clear();
  state.menuOpen = false;
  state.columnsOpen = false;
  state.sidebarOpen = false;
  state.detail = null; state.detailKind = null; state.detailMounted = false; state.detailSeq++;
  closeModal();
  void loadData();
}
function bindShell() {
  document.querySelector("[data-period]")?.addEventListener("click", () => {
    sessionStorage.setItem("clabe402.period", currentPeriod ? "all" : "current");
    location.reload();
  });
  bindBrandScramble();
  bindDetailDrawer();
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
      state.sidebarOpen = false;
      if (found) openDetail(found, "accounts");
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
    if (state.view === "charges") { void loadData(); return; }
    renderShell();
  });
  document.querySelector("#sort-select")?.addEventListener("change", (e) => {
    state.sort = (e.target as HTMLSelectElement).value;
    renderShell();
  });
  document.querySelectorAll<HTMLElement>("[data-density]").forEach((btn) => {
    btn.addEventListener("click", () => {
      // En sitio (sin re-render) para que la píldora se deslice con transform/width.
      state.density = btn.dataset.density as typeof state.density;
      document.querySelectorAll<HTMLElement>("[data-density]").forEach((b) => {
        const on = b.dataset.density === state.density;
        b.classList.toggle("text-white", on);
        b.classList.toggle("text-[#71717a]", on ? false : true);
        b.classList.toggle("hover:text-white", !on);
      });
      positionDensityPill();
      const wrap = document.querySelector(".table-wrap");
      wrap?.classList.toggle("row-compact", state.density === "compact");
      wrap?.classList.toggle("row-normal", state.density === "normal");
    });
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
  document.querySelectorAll<HTMLElement>("[data-copy-prefix]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      void copyText(btn.dataset.copyPrefix ?? "", "Prefijo de clave copiado");
    });
  });
  document.querySelectorAll<HTMLElement>("[data-open-row]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const tr = btn.closest("tr");
      const id = tr?.dataset.rowId;
      const row = state.rows.find((r) => rowId(r) === id);
      if (row) openRowDetail(row);
    });
  });
  document.querySelectorAll<HTMLElement>("[data-row-clickable]").forEach((tr) => {
    tr.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("input, button, a, select, textarea")) return;
      const row = state.rows.find((r) => rowId(r) === tr.dataset.rowId);
      if (row) openRowDetail(row);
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
      if (action === "open-drawer") { state.sidebarOpen = true; renderShell(); }
      if (action === "close-drawer") { state.sidebarOpen = false; renderShell(); }
      if (action === "menu") { state.menuOpen = !state.menuOpen; renderShell(); }
      if (action === "columns") { state.columnsOpen = !state.columnsOpen; renderShell(); }
      if (action === "refresh") { state.menuOpen = false; await loadData(); void loadCounts(); }
      if (action === "export-csv") exportCsv();
      if (action === "export-json") { state.menuOpen = false; exportJson(); }
      if (action === "logout") {
        try { await api.logout(); } catch { /* la sesión local se borra igual */ }
        clearSession();
        clearKey();
        state.selected.clear();
        state.detail = null; state.detailMounted = false;
        renderLogin("Sesión cerrada.");
      }
      if (action === "auditor-create") openAuditorModal();
      if (action === "auditor-revoke" && btn.dataset.id) {
        if (!confirm(`¿Revocar el enlace de ${btn.dataset.label ?? "este juez"}? Su sesión se cierra al instante.`)) return;
        try {
          await api.revokeAuditor(btn.dataset.id);
          toast("Enlace revocado.");
          await loadData();
        } catch (e) { toastError(e); }
      }
      if (action === "warmup") {
        try {
          await api.warmup();
          toast("Solicitud de calentamiento enviada.");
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
        download(`clabe402-${state.view}-seleccion.csv`, lines.join("\n"), "text/csv;charset=utf-8");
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
    if (state.menuOpen && !target.closest("[data-action='menu'], [role='menu']")) {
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
    closeDetail();
    if (state.menuOpen || state.columnsOpen) { state.menuOpen = false; state.columnsOpen = false; renderShell(); }
  }
});

/* Material Ripple monocromático (delegado: los botones se re-renderizan) */
document.addEventListener("pointerdown", (e) => {
  const target = (e.target as HTMLElement).closest<HTMLElement>(".md-ripple");
  if (!target || (target as HTMLButtonElement).disabled) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const rect = target.getBoundingClientRect();
  const size = Math.max(rect.width, rect.height);
  const wave = document.createElement("span");
  wave.className = "md-ripple-wave";
  wave.style.width = size + "px";
  wave.style.height = size + "px";
  wave.style.left = (e.clientX - rect.left - size / 2) + "px";
  wave.style.top = (e.clientY - rect.top - size / 2) + "px";
  wave.style.background = target.classList.contains("md-ripple-dark") ? "rgba(0,0,0,0.22)" : "rgba(255,255,255,0.16)";
  target.appendChild(wave);
  setTimeout(() => wave.remove(), 560);
});

window.addEventListener("resize", positionDensityPill);

// En configuración la consulta es pasiva. Nunca invocar warmup desde el temporizador.
setInterval(() => {
  if (hasCredential() && isConfig() && !document.hidden && !state.loading && !state.menuOpen) void loadData();
}, 45_000);

if (hasCredential()) {
  state.pinned = resolvePinned();
  void loadCounts();
  void loadData();
} else {
  renderLogin();
}

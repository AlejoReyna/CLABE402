const GATEWAY = (import.meta.env.VITE_GATEWAY_URL as string | undefined)?.replace(/\/$/, "") ?? "";
const KEY_STORE = "clabe402.admin_key";
// Legacy key from the RefillMX branding: read once so existing sessions survive the rename.
const LEGACY_KEY_STORE = "refillmx.admin_key";

export const clearKey = () => {
  localStorage.removeItem(KEY_STORE);
  localStorage.removeItem(LEGACY_KEY_STORE);
};
clearKey();
let email = "";
const SESSION_STORE = "clabe402.admin_session";
export const getSessionToken = () => sessionStorage.getItem(SESSION_STORE) ?? "";
export const setSessionToken = (value: string) => sessionStorage.setItem(SESSION_STORE, value);
export const clearSession = () => sessionStorage.removeItem(SESSION_STORE);
export const hasSession = () => getSessionToken().length > 0;
export const hasCredential = () => hasSession();

export type AdminAccount = {
  id: string; handle: string; name: string | null; email: string | null;
  balance_micros: string; balance_mxn: string; low_balance_threshold_mxn: string;
  routing_mode: string; status: string; registration_source?: string; claimed_at?: string | null;
  key_prefix: string | null; created_at: string;
};
export type AdminVoucher = {
  id: string; code_hash: string; campaign: string; amount_micros: string; amount_mxn: string;
  max_redemptions: number; redemptions: number; status: string; expires_at: string;
  created_at: string; charge_id: string | null; gift_id: string | null;
};
export type AdminCharge = {
  id: string; account_id: string; handle: string | null; pey_charge_id: string | null;
  method: string; kind: string; type: string; amount_micros: string; amount_mxn: string;
  status: string; supporter_name: string | null; supporter_note: string | null;
  created_at: string | null; paid_at: string | null;
};
export type AdminLedger = {
  id: string; account_id: string; handle: string | null; type: string;
  amount_micros: string; amount_mxn: string; balance_after_micros: string; balance_after_mxn: string;
  idempotency_key: string; metadata: unknown; created_at: string;
};
/** Errores de la API agrupados (sin texto, cuentas ni IP). */
export type AdminErrors = {
  hours: number;
  total: number;
  rows: { route: string; status: number; code: string | null; model_id: string | null; count: number; last_at: string }[];
};

export type AdminConfig = {
  period_start: string | null;
  gpu: { state: string; checked_at: string; reason?: string } | null;
  health: string; status: string; model: string; active_model: string;
  allow_test_cent: boolean; min_chat_reserve_mxn: string;
  warmup_status: string; warmup_checked_at: string | null; environment: string;
};
/** Enlace de solo lectura para un juez (/auditoria). El secreto solo se ve al crearlo. */
export type AdminAuditor = {
  id: string; label: string; expires_at: string; revoked_at: string | null; created_at: string;
  sessions: number; requests: number; last_seen_at: string | null; active: boolean;
};
export type List<T> = { data: T[]; total: number; limit: number; offset: number };

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) { super(message); }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(GATEWAY + path, {
    ...init,
    headers: { Authorization: "Bearer " + getSessionToken(), "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => null) as { error?: { message?: string; code?: string } } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? `HTTP ${res.status}`, body);
  return body as T;
}

const qs = (params: Record<string, string | number | undefined>) => {
  const url = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.set(k, String(v));
  const s = url.toString();
  return s ? "?" + s : "";
};

export const currentPeriod = sessionStorage.getItem("clabe402.period") !== "all";
const period = currentPeriod ? "current" : "all";
export const api = {
  accounts: (search: string, limit = 100, offset = 0) =>
    request<List<AdminAccount>>(`/v1/admin/accounts${qs({ search, limit, offset, period })}`),
  createAccount: (input: Record<string, unknown>) =>
    request<{ account: AdminAccount; api_key: string }>("/v1/admin/accounts", { method: "POST", body: JSON.stringify(input) }),
  updateAccount: (id: string, patch: Record<string, unknown>) =>
    request<AdminAccount>(`/v1/admin/accounts/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  adjust: (id: string, input: Record<string, unknown>) =>
    request<{ balance_micros: string; balance_mxn: string }>(`/v1/admin/accounts/${encodeURIComponent(id)}/adjust`, { method: "POST", body: JSON.stringify(input) }),
  vouchers: (search: string, status?: string, limit = 100, offset = 0) =>
    request<List<AdminVoucher>>(`/v1/admin/vouchers${qs({ search, status, limit, offset, period })}`),
  createVoucher: (input: Record<string, unknown>) =>
    request<{ codes: string[] }>("/v1/admin/vouchers", { method: "POST", body: JSON.stringify(input) }),
  updateVoucher: (id: string, patch: Record<string, unknown>) =>
    request<AdminVoucher>(`/v1/admin/vouchers/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) }),
  resetVoucher: (id: string) =>
    request<AdminVoucher & { cleared_redemptions: number }>(`/v1/admin/vouchers/${encodeURIComponent(id)}/reset`, { method: "POST" }),
  charges: (status?: string, type?: string, limit = 100, offset = 0) =>
    request<List<AdminCharge>>(`/v1/admin/charges${qs({ status, type, limit, offset, period })}`),
  ledger: (type?: string, limit = 100, offset = 0) =>
    request<List<AdminLedger>>(`/v1/admin/ledger${qs({ type, limit, offset, period })}`),
  config: () => request<AdminConfig>("/v1/admin/config"),
  errors: (hours = 24) => request<AdminErrors>(`/v1/admin/errors${qs({ hours })}`),
  warmup: () => request<{ status: string; model: string }>("/v1/admin/config/warmup", { method: "POST" }),
  requestCode: (address = email) => {
    email = address;
    return request<{ sent: boolean; email_masked: string; expires_in_minutes: number }>(
      "/v1/admin/auth/request-code", { method: "POST", body: JSON.stringify({ email }) });
  },
  verifyCode: (code: string) => request<{ session_token: string; expires_at: string }>(
    "/v1/admin/auth/verify-code", { method: "POST", body: JSON.stringify({ email, code }) }),
  logout: () => request<{ ok: boolean }>("/v1/admin/auth/logout", { method: "POST" }),
  auditors: () => request<{ items: AdminAuditor[] }>("/v1/admin/auditors"),
  createAuditor: (input: { label: string; expires_at?: string }) =>
    request<{ id: string; label: string; expires_at: string; link_path: string }>(
      "/v1/admin/auditors", { method: "POST", body: JSON.stringify(input) }),
  revokeAuditor: (id: string) =>
    request<{ ok: boolean }>(`/v1/admin/auditors/${encodeURIComponent(id)}/revoke`, { method: "POST" }),
};

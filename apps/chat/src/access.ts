/* What the person in front of the chat may do. The gateway decides it (GET /v1/account/access with the saved key);
 * this module only names the result so every part of the page reads the same state. Nothing here authorizes
 * anything: a forged state in the browser still meets the gateway's own checks on every /v1 route.
 *
 *  EXPLORATION           no valid key (none, revoked, paused, or a $0.01 payment that won no access): explore only
 *  ACTIVATING            redeeming a voucher, or a $0.01 CoDi payment still waiting for its webhook
 *  ACTIVE                valid access with balance: chat, tools and top-ups
 *  INSUFFICIENT_BALANCE  valid access without enough balance: keeps its threads and can top up
 *  EXPIRED               trial over: explore, and top up $10+ if the gateway allows it (can_topup)
 *  UNAVAILABLE           valid access, but the chat's model is not available right now: nothing is sent or charged
 */
export type AccessState = "EXPLORATION" | "ACTIVATING" | "ACTIVE" | "INSUFFICIENT_BALANCE" | "EXPIRED" | "UNAVAILABLE";

export type TopupPricingInfo = {
  promo_enabled: boolean;
  tiers: { credit_mxn: number; charge_mxn: number }[];
  daily_limit_mxn: number | null;
  credited_today_mxn: string;
};

/** GET /v1/account/access. */
export type ServerAccess = {
  state: "active" | "insufficient_balance" | "expired" | "pending" | "not_granted";
  balance_mxn: string;
  trial: { method: "voucher" | "qr" | "push" | null; expires_at: string | null } | null;
  can_chat: boolean;
  can_topup: boolean;
  topup_pricing?: TopupPricingInfo;
};

export function parseServerAccess(value: unknown): ServerAccess | null {
  const v = value as Partial<ServerAccess> | null;
  const states = ["active", "insufficient_balance", "expired", "pending", "not_granted"];
  if (!v || typeof v !== "object" || !states.includes(String(v.state)) || typeof v.balance_mxn !== "string") return null;
  const pricing = v.topup_pricing && typeof v.topup_pricing === "object" && Array.isArray(v.topup_pricing.tiers)
    ? v.topup_pricing : undefined;
  return {
    state: v.state as ServerAccess["state"], balance_mxn: v.balance_mxn, trial: v.trial ?? null,
    can_chat: v.can_chat === true, can_topup: v.can_topup === true,
    ...(pricing ? { topup_pricing: pricing } : {}),
  };
}

export function resolveAccess(input: { server: ServerAccess | null; redeeming?: boolean; modelAvailable?: boolean }): AccessState {
  const { server } = input;
  if (input.redeeming) return "ACTIVATING";
  if (!server || server.state === "not_granted") return "EXPLORATION";
  if (server.state === "pending") return "ACTIVATING";
  if (server.state === "expired") return "EXPIRED";
  if (input.modelAvailable === false) return "UNAVAILABLE";
  return server.state === "active" ? "ACTIVE" : "INSUFFICIENT_BALANCE";
}

/** The account behind the key is real and not paused: its balance and threads are its own. */
export const isAuthorized = (state: AccessState) =>
  state === "ACTIVE" || state === "INSUFFICIENT_BALANCE" || state === "EXPIRED" || state === "UNAVAILABLE";

/** A message may go to the gateway. Without balance it still goes: the gateway answers 402 with its CoDi charge. */
export const canSend = (state: AccessState) => state === "ACTIVE" || state === "INSUFFICIENT_BALANCE";

/** The small "Modo exploración" label. */
export const isExploring = (state: AccessState) => state === "EXPLORATION" || state === "ACTIVATING";

/** A model id kept in localStorage from an older catalog (e.g. Qwen) is dropped when the chat no longer shows it. */
export function staleModelChoice(stored: string, visible: { id: string; available: boolean }[]) {
  if (!stored || !visible.length) return false;
  return !visible.some((m) => m.id === stored && m.available);
}

/** All three early-access cards (voucher, QR, push) are taken for this round. */
export const roundExhausted = (status: { slots_taken?: Partial<Record<"voucher" | "qr" | "push", boolean>> } | null) =>
  Boolean(status?.slots_taken?.voucher && status.slots_taken.qr && status.slots_taken.push);

const voucherMessages: Record<string, string> = {
  invalid_voucher: "Escribe un código de voucher válido.",
  voucher_not_found: "Ese código no existe. Revisa que esté bien escrito.",
  voucher_expired: "Ese voucher ya venció.",
  voucher_exhausted: "Ese voucher ya se usó por completo.",
  voucher_already_redeemed: "Ya canjeaste este voucher desde esta red.",
  voucher_ip_limit: "Esta red ya canjeó los vouchers permitidos por hoy. Intenta mañana.",
  voucher_paused: "Este voucher está pausado.",
  voucher_pending_payment: "Ese voucher aún no está activo: falta confirmar su pago.",
  promo_sold_out: "Se acabó el cupo de accesos por hoy. Puedes seguir explorando Clabe402.",
  promo_slot_taken: "Alguien más ya redimió este acceso. Puedes seguir explorando Clabe402.",
  promo_already_redeemed: "Este navegador ya usó su acceso anticipado.",
  rate_limit: "Demasiados intentos seguidos. Espera un momento y vuelve a intentar.",
};

/** A voucher error in plain Mexican Spanish. Never shows an HTTP code or anything about another account. */
export function voucherError(error: unknown) {
  const e = error as { status?: number; code?: string; message?: string } | null;
  if (e?.code && voucherMessages[e.code]) return voucherMessages[e.code]!;
  if (e?.status === 429) return voucherMessages.rate_limit!;
  if (!e?.status) return "Sin conexión. Revisa tu internet e intenta de nuevo.";
  if (e.status >= 500) return "El servicio no respondió. Intenta en un momento.";
  return e.message || "No pudimos canjear ese código.";
}

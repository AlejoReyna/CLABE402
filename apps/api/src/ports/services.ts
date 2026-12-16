import type { Charge, DomainEvent, FundDetails, Usage } from "@refillmx/shared";
import type { z } from "zod";
import type { chatInput } from "../domain/chat.js";

export type ChatRequest = z.infer<typeof chatInput>;

export interface LlmProvider {
  complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal): Promise<Response>;
}

export type WebSearchResult = { title: string; url: string; snippet: string };

export type WebFetchResult = { url: string; title?: string; text: string };

/**
 * Server-side internet access executed by the gateway for web_search/web_fetch tool calls.
 * `charged` marks an execution that actually hit the external provider (Tavily): cache hits
 * return `charged: false` and are never billed. Providers that only implement search/fetch are
 * assumed charged on every call.
 */
export interface WebSearchProvider {
  /** False when the provider has no credentials configured: the gateway disables web tools. */
  enabled?: boolean;
  search(query: string, count?: number): Promise<WebSearchResult[]>;
  fetch(url: string): Promise<WebFetchResult>;
  searchDetailed?(query: string, count?: number): Promise<{ results: WebSearchResult[]; charged: boolean }>;
  fetchDetailed?(url: string): Promise<{ page: WebFetchResult; charged: boolean }>;
}

export interface PaymentProvider {
  create(charge: Charge, concept: string, reference: string, phone?: string): Promise<{
    providerId: string;
    qrPayload?: string;
    paymentUrl?: string;
  }>;
}

export interface UsageLedger {
  reserve(id: string, account: string, estimate: bigint, model?: string): Promise<bigint | null>;
  settle(id: string, account: string, model: string, usage: Usage, mxn: bigint, usd: bigint, sessionId?: string,
    webTools?: { webToolCalls: number; webToolCostMxn: bigint; webToolCostUsdMicros: bigint }): Promise<void>;
  release(id: string, account: string): Promise<void>;
  emit(account: string, event: DomainEvent): Promise<void>;
}

export interface ChargeStore {
  prepare(account: string, amount: bigint, method: Charge["method"],
    phoneDigest?: string, fund?: FundDetails, voucherFund?: boolean, earlyAccess?: boolean,
    creditAmount?: bigint): Promise<{ charge: Charge; concept: string; reference: string; created: boolean }>;
  getCharge(id: string): Promise<Charge | null>;
  completeCharge(charge: Charge, provider: Awaited<ReturnType<PaymentProvider["create"]>>): Promise<Charge>;
  markChargeFailed(id: string): Promise<void>;
}

export interface PaidCodiGift {
  chargeId: string;
  recipientEmail: string;
  recipientName?: string;
  recipientHandle?: string;
  recipientInvited: boolean;
  amountMxn: string;
  senderName?: string;
  note?: string;
  paidAt: Date;
}

export interface PaymentLedger {
  applyPayment(event: {
    transactionId: string;
    deliveryId: string;
    providerId: string;
    method: Charge["method"];
    amount: bigint;
    paidAt: Date;
    chargeId?: string;
    concept?: string;
    reference?: string;
    /** HMAC of the payer's account when Pey sends it: one early-access bonus per paying account. */
    payerDigest?: string;
    /** Called after the transaction commits when a paid FUND_MY_TOKENS gift recipient has an email on file. */
    onGiftPaid?: (gift: PaidCodiGift) => void;
  }): Promise<"credited" | "credited_promo" | "duplicate" | "unmatched" | "mismatch">;
}

export interface GiftEmailPayload {
  /** Email template in the Lambda; omitted = the balance-transfer gift certificate. */
  template?: "gift_voucher";
  gift_id: string;
  sender_handle: string;
  recipient_email: string;
  recipient_name?: string;
  recipient_handle?: string;
  recipient_invited?: boolean;
  amount_mxn: string;
  note?: string;
  redeem_url?: string;
  issued_at: string;
  /** gift_voucher only. */
  code?: string;
  sender_name?: string;
  expires_at?: string;
}

export interface GiftEmailNotifier {
  sendGiftCertificate(payload: GiftEmailPayload): Promise<boolean>;
}

/** Correo del código OTP de acceso al Admin Console (2FA). El código viaja solo aqui, nunca en la respuesta HTTP. */
export interface AdminOtpNotifier {
  sendAdminOtp(payload: { to: string; code: string; expiresMinutes: number }): Promise<boolean>;
}

/** Código para entrar a la plataforma (chat/API) con correo. Nunca menciona ni abre el panel admin. */
export interface LoginCodeNotifier {
  sendLoginCode(payload: { to: string; code: string; expiresMinutes: number }): Promise<boolean>;
}

export type GiftIssueResult =
  | { ok: true; senderHandle: string; balance: bigint; recipientHandle?: string; recipientName?: string; recipientInvited?: boolean }
  | { ok: false; reason: "insufficient_balance"; balance: bigint }
  | { ok: false; reason: "handle_not_found" }
  | { ok: false; reason: "self_gift" };

export type GiftVoucherIssueResult =
  | { ok: true; senderHandle: string; balance: bigint }
  | { ok: false; reason: "insufficient_balance"; balance: bigint }
  | { ok: false; reason: "code_collision" };

export interface GiftVoucherLedger {
  issueGiftVoucher(account: string, input: {
    giftId: string; code: string; amount: bigint; recipientEmail: string;
    note?: string; senderName?: string; expiresAt: Date;
  }): Promise<GiftVoucherIssueResult>;
}

export type GiftCodiRecipientResult =
  | { ok: true; accountId: string; label: string }
  | { ok: false; reason: "handle_not_found" };

export interface GiftLedger {
  ensureCodiGiftRecipient(input: {
    recipientEmail: string;
    recipientEmailDigest: string;
    recipientName?: string;
    recipientHandle?: string;
    createdByAccountId?: string;
  }): Promise<GiftCodiRecipientResult>;
  issueGiftFromBalance(account: string, input: {
    giftId: string;
    amount: bigint;
    recipientEmail: string;
    recipientEmailDigest?: string;
    recipientName?: string;
    recipientHandle?: string;
    note?: string;
  }): Promise<GiftIssueResult>;
}

export type VoucherRedeemResult =
  | { ok: true; api_key: string; handle: string; balance: bigint; expires_at: Date | null; account: string; trial: boolean }
  | { ok: false; reason: "not_found" | "expired" | "exhausted" | "already_redeemed" | "ip_limit" | "pending_payment" | "paused" | "budget" | "device_used" | "slot_taken" };

/**
 * Admin reset of a burned voucher: redemptions back to 0, per-network
 * redemption rows cleared, status active, 14 more days to live. Gift
 * vouchers are refused: their amount already left the sender's balance
 * and an expiry refund is armed on redemptions = 0.
 */
export type VoucherResetResult =
  | { ok: true; voucher: AdminVoucher; clearedRedemptions: number }
  | { ok: false; reason: "not_found" | "gift_voucher" };

import type {
  AdminAccount, AdminCharge, AdminLedgerEntry, AdminListResult, AdminVoucher, AdjustResult,
  CreateAccountInput, UpdateAccountInput, UpdateVoucherInput,
} from "../domain/admin.js";
export type {
  AdminAccount, AdminCharge, AdminLedgerEntry, AdminListResult, AdjustResult,
} from "../domain/admin.js";

/** Admin Console persistence (hexagonal port; implemented by adapters/postgres). */
export interface AdminStore {
  adminListAccounts(input: { search?: string; limit: number; offset: number }): Promise<AdminListResult<AdminAccount>>;
  adminCreateAccount(input: CreateAccountInput): Promise<{ account: AdminAccount; api_key: string }>;
  adminUpdateAccount(idOrHandle: string, patch: UpdateAccountInput): Promise<AdminAccount | null>;
  adminAdjust(idOrHandle: string, amountMicros: bigint, reason?: string, idempotencyKey?: string): Promise<AdjustResult>;
  adminListVouchers(input: { search?: string; status?: string; campaign?: string; limit: number; offset: number }): Promise<AdminListResult<AdminVoucher>>;
  adminUpdateVoucher(id: string, patch: UpdateVoucherInput): Promise<AdminVoucher | null>;
  adminResetVoucher(id: string): Promise<VoucherResetResult>;
  adminListCharges(input: { status?: string; type?: string; limit: number; offset: number }): Promise<AdminListResult<AdminCharge>>;
  adminListLedger(input: { account?: string; type?: string; limit: number; offset: number }): Promise<AdminListResult<AdminLedgerEntry>>;
}

/** Append-only record of every call to pey, for the jury's audit view. Never throws, never blocks a payment. */
export interface PeyEventRecorder {
  outbound(event: {
    chargeId: string;
    method: Charge["method"];
    amount: bigint;
    result: "created" | "rejected" | "timeout" | "error";
    httpStatus?: number;
    latencyMs: number;
    peyChargeId?: string;
  }): void;
  inbound(event: {
    result: "credited" | "duplicate" | "unauthorized" | "invalid" | "mismatch" | "unmatched" | "ignored" | "error";
    signatureValid: boolean;
    bodySha256: string;
    webhookId?: string;
    webhookTimestamp?: Date;
    eventType?: string;
    method?: Charge["method"];
    amount?: bigint;
    providerId?: string;
    transactionId?: string;
    chargeId?: string;
    paidAt?: Date;
  }): void;
}

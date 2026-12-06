import type { Charge, DomainEvent, FundDetails, Usage } from "@refillmx/shared";
import type { z } from "zod";
import type { chatInput } from "../domain/chat.js";

export type ChatRequest = z.infer<typeof chatInput>;

export interface LlmProvider {
  complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal): Promise<Response>;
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
  settle(id: string, account: string, model: string, usage: Usage, mxn: bigint, usd: bigint, sessionId?: string): Promise<void>;
  release(id: string, account: string): Promise<void>;
  emit(account: string, event: DomainEvent): Promise<void>;
}

export type ChargeAmount = { nominal: bigint; charged: bigint; demoCent: boolean };

export interface ChargeStore {
  /** nominal = credited to the ledger; charged = collected by pey (differs only in DEMO_CENT_MODE). */
  prepare(account: string, amount: ChargeAmount, method: Charge["method"],
    phoneDigest?: string, fund?: FundDetails): Promise<{ charge: Charge; concept: string; reference: string; created: boolean }>;
  getCharge(id: string): Promise<Charge | null>;
  completeCharge(charge: Charge, provider: Awaited<ReturnType<PaymentProvider["create"]>>): Promise<Charge>;
  markChargeFailed(id: string): Promise<void>;
}

export interface PaymentLedger {
  applyPayment(event: {
    transactionId: string;
    deliveryId: string;
    providerId: string;
    method: Charge["method"];
    /** Amount pey reports as paid; must equal the charge's charged amount. */
    amount: bigint;
    paidAt: Date;
    chargeId?: string;
    concept?: string;
    reference?: string;
  }): Promise<"credited" | "duplicate" | "unmatched" | "mismatch">;
}

export interface GiftEmailPayload {
  gift_id: string;
  sender_handle: string;
  recipient_email: string;
  recipient_handle?: string;
  amount_mxn: string;
  note?: string;
  redeem_url?: string;
  issued_at: string;
}

export interface GiftEmailNotifier {
  sendGiftCertificate(payload: GiftEmailPayload): Promise<boolean>;
}

export type GiftIssueResult =
  | { ok: true; senderHandle: string; balance: bigint; recipientHandle?: string }
  | { ok: false; reason: "insufficient_balance"; balance: bigint }
  | { ok: false; reason: "handle_not_found" }
  | { ok: false; reason: "self_gift" };

export interface GiftLedger {
  issueGiftFromBalance(account: string, input: {
    giftId: string;
    amount: bigint;
    recipientEmail: string;
    recipientHandle?: string;
    note?: string;
  }): Promise<GiftIssueResult>;
}

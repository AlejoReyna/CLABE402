import { createHash, createHmac } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { z } from "zod";
import { decimal } from "../domain/money.js";
import type { GiftEmailNotifier, PaidCodiGift, PaymentLedger, PeyEventRecorder } from "../ports/services.js";

type Inbound = Parameters<PeyEventRecorder["inbound"]>[0];

const payment = z.object({
  type: z.enum(["codi.qr.payment_received", "codi.pn.payment_received"]),
  amount: z.number().positive().max(1_000_000),
  datePaid: z.number().int().min(1).max(9_999_999_999),
  transactionId: z.string().min(1).max(128),
  codiQrId: z.string().min(1).max(128).nullish(),
  numRef: z.string().regex(/^\d{1,7}$/).nullish(),
  concept: z.string().max(200).nullish(),
  metadata: z.object({ externalMetadata: z.object({ refill_charge_id: z.string().uuid().nullish() }).nullish() }).nullish(),
  // Cuenta que paga, si Pey la manda (no documentado): solo se guarda su HMAC, para un bono por cuenta.
  payerAccount: z.string().max(64).nullish(),
  senderAccount: z.string().max(64).nullish(),
}).refine((value) => value.type !== "codi.qr.payment_received" || Boolean(value.codiQrId));

export class PaymentWebhook {
  private readonly verifier: Webhook;

  constructor(
    private readonly secret: string,
    private readonly ledger: PaymentLedger,
    private readonly recorder?: PeyEventRecorder,
    private readonly giftEmail?: GiftEmailNotifier,
    private readonly publicOrigin?: string,
  ) {
    this.verifier = new Webhook(secret);
  }

  async process(raw: Uint8Array, headers: Record<string, string>) {
    const info: Partial<Inbound> = {};
    let result: Awaited<ReturnType<PaymentWebhook["run"]>>;
    try {
      result = await this.run(raw, headers, info);
    } catch (error) {
      this.record(raw, headers, info, "error");
      throw error;
    }
    this.record(raw, headers, info, result === "credited_promo" ? "credited" : result);
    return result;
  }

  private record(raw: Uint8Array, headers: Record<string, string>, info: Partial<Inbound>, result: Inbound["result"]) {
    try {
      const seconds = Number(headers["webhook-timestamp"]);
      this.recorder?.inbound({
        ...info,
        result,
        signatureValid: result !== "unauthorized",
        bodySha256: createHash("sha256").update(raw).digest("hex"),
        ...(headers["webhook-id"] ? { webhookId: headers["webhook-id"].slice(0, 128) } : {}),
        ...(Number.isSafeInteger(seconds) && seconds > 0 ? { webhookTimestamp: new Date(seconds * 1000) } : {}),
      });
    } catch {
      // The audit log never gets in the way of a payment.
    }
  }

  private async run(raw: Uint8Array, headers: Record<string, string>, info: Partial<Inbound>) {
    let verified: unknown;
    try {
      verified = this.verifier.verify(raw, headers, { jsonParse: false });
    } catch {
      return "unauthorized" as const;
    }
    let body: unknown;
    try {
      body = JSON.parse(typeof verified === "string" ? verified : new TextDecoder().decode(raw));
    } catch {
      return "invalid" as const;
    }
    const kind = z.object({ type: z.string() }).safeParse(body);
    if (!kind.success) return "invalid" as const;
    info.eventType = kind.data.type.slice(0, 80);
    if (kind.data.type !== "codi.qr.payment_received" && kind.data.type !== "codi.pn.payment_received") {
      return "ignored" as const;
    }
    const parsed = payment.safeParse(body);
    if (!parsed.success || !/^\d+(\.\d{1,2})?$/.test(String(parsed.data.amount))) return "invalid" as const;
    const value = parsed.data;
    const push = value.type === "codi.pn.payment_received";
    const payer = (value.payerAccount ?? value.senderAccount)?.replace(/\D/g, "");
    const payerDigest = payer && payer.length >= 10 ? createHmac("sha256", this.secret).update("payer:" + payer).digest("hex") : undefined;
    const event = {
      transactionId: value.transactionId,
      deliveryId: headers["webhook-id"] ?? "",
      providerId: push ? value.transactionId : value.codiQrId!,
      method: push ? "push" as const : "qr" as const,
      amount: decimal(String(value.amount)),
      paidAt: new Date(value.datePaid * 1000),
      chargeId: value.metadata?.externalMetadata?.refill_charge_id ?? undefined,
      concept: value.concept ?? undefined,
      reference: value.numRef ?? undefined,
      ...(payerDigest ? { payerDigest } : {}),
    };
    Object.assign(info, {
      method: event.method, amount: event.amount, providerId: event.providerId, transactionId: event.transactionId,
      paidAt: event.paidAt, ...(event.chargeId ? { chargeId: event.chargeId } : {}),
    });
    let paidGift: PaidCodiGift | undefined;
    const outcome = await this.ledger.applyPayment({
      ...event,
      onGiftPaid: (gift) => { paidGift = gift; },
    });
    if (outcome === "credited" && paidGift && this.giftEmail) {
      try {
        await this.giftEmail.sendGiftCertificate({
          gift_id: paidGift.chargeId,
          sender_handle: paidGift.senderName || "Un amigo",
          sender_name: paidGift.senderName,
          recipient_email: paidGift.recipientEmail,
          recipient_name: paidGift.recipientName,
          recipient_handle: paidGift.recipientHandle,
          recipient_invited: paidGift.recipientInvited,
          amount_mxn: paidGift.amountMxn,
          note: paidGift.note,
          redeem_url: this.publicOrigin,
          issued_at: paidGift.paidAt.toISOString(),
        });
      } catch (error) {
        console.error({
          event: "codi_gift_email_dispatch_failed",
          charge_id: paidGift.chargeId,
          error: error instanceof Error ? error.name : "unknown_error",
        });
      }
    }
    return outcome;
  }
}

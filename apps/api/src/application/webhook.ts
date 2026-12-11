import { createHmac } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { z } from "zod";
import { decimal } from "../domain/money.js";
import type { PaymentLedger } from "../ports/services.js";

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

  constructor(private readonly secret: string, private readonly ledger: PaymentLedger) {
    this.verifier = new Webhook(secret);
  }

  async process(raw: Uint8Array, headers: Record<string, string>) {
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
    if (kind.data.type !== "codi.qr.payment_received" && kind.data.type !== "codi.pn.payment_received") {
      return "ignored" as const;
    }
    const parsed = payment.safeParse(body);
    if (!parsed.success || !/^\d+(\.\d{1,2})?$/.test(String(parsed.data.amount))) return "invalid" as const;
    const value = parsed.data;
    const push = value.type === "codi.pn.payment_received";
    const payer = (value.payerAccount ?? value.senderAccount)?.replace(/\D/g, "");
    const payerDigest = payer && payer.length >= 10 ? createHmac("sha256", this.secret).update("payer:" + payer).digest("hex") : undefined;
    return this.ledger.applyPayment({
      transactionId: value.transactionId,
      deliveryId: headers["webhook-id"] ?? "",
      providerId: push ? value.transactionId : value.codiQrId!,
      method: push ? "push" : "qr",
      amount: decimal(String(value.amount)),
      paidAt: new Date(value.datePaid * 1000),
      chargeId: value.metadata?.externalMetadata?.refill_charge_id ?? undefined,
      concept: value.concept ?? undefined,
      reference: value.numRef ?? undefined,
      ...(payerDigest ? { payerDigest } : {}),
    });
  }
}

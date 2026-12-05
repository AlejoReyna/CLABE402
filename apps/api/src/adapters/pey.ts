import { z } from "zod";
import type { PaymentProvider } from "../ports/services.js";

export class PeyHttp implements PaymentProvider {
  constructor(private readonly url: string, private readonly key: string, private readonly origin?: string) {}

  async create(charge: Parameters<PaymentProvider["create"]>[0], concept: string, reference: string, phone?: string) {
    if (charge.method === "link" && !this.origin) throw new Error("Checkout origin unavailable");
    const payload = {
      amount: Number(charge.amount_mxn),
      concept, numRef: reference, expiration: 360,
      metadata: { refill_charge_id: charge.id },
    };
    const push = charge.method === "push";
    const response = await fetch(this.url.replace(/\/$/, "") + (push ? "/codi/pn" : "/codi/qr"), {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + this.key, "Content-Type": "application/json" },
      body: JSON.stringify(push ? { ...payload, phoneNumber: phone } : payload),
      signal: AbortSignal.timeout(9000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Pey rejected the charge");
    }
    const result: unknown = await response.json();
    if (push) return { providerId: z.object({ transactionId: z.string().min(1) }).parse(result).transactionId };
    const qr = z.object({ id: z.string().min(1), qrString: z.string().min(1).max(3000) }).parse(result);
    return {
      providerId: qr.id,
      qrPayload: qr.qrString,
      paymentUrl: charge.method === "link" ? new URL("/pay/" + charge.id, this.origin).href : undefined,
    };
  }
}

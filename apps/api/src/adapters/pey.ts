import { z } from "zod";
import type { PaymentProvider } from "../ports/services.js";
import { redactSecrets } from "../domain/secrets.js";

const errorWords = new Set(("amount authentication bad charge conflict expired forbidden invalid limit " +
  "method missing not found payment phone rate rejected required request server timeout too many " +
  "unauthorized unavailable unsupported validation").split(" "));

async function errorExcerpt(body: Response["body"], key: string) {
  if (!body) return "";
  const reader = body.getReader();
  try {
    const { value } = await reader.read();
    const excerpt = new TextDecoder().decode(value?.subarray(0, 1024)).replaceAll(key, "");
    // Keep only a fixed vocabulary from the provider's untrusted error body.
    return excerpt.toLowerCase().match(/[a-z0-9_@.-]+/g)
      ?.filter((word) => errorWords.has(word)).join(" ").slice(0, 300) ?? "";
  } catch {
    return "";
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** pey answered with a non-2xx status. Carries the status so the audit log can record it; no body is kept. */
export class PeyRejected extends Error {
  constructor(readonly status: number) {
    super("Pey rejected the charge");
    this.name = "PeyRejected";
  }
}

export class PeyHttp implements PaymentProvider {
  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly origin?: string,
    private readonly bankAccountId?: string,
  ) {}

  async create(charge: Parameters<PaymentProvider["create"]>[0], concept: string, reference: string, phone?: string) {
    if (charge.method === "link" && !this.origin) throw new Error("Checkout origin unavailable");
    const payload = {
      amount: Number(charge.amount_mxn),
      concept, numRef: reference, expiration: 360,
      bankAccountId: this.bankAccountId,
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
      console.warn({
        event: "pey_charge_rejected", status: response.status,
        excerpt: redactSecrets(await errorExcerpt(response.body, this.key)),
      });
      throw new PeyRejected(response.status);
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

import { randomUUID } from "node:crypto";
import type { GiftCertificateInput, GiftCertificateResponse } from "@refillmx/shared";
import { decimal, money } from "../domain/money.js";
import type { GiftEmailNotifier, GiftLedger } from "../ports/services.js";

export type SendGiftCertificateOutcome =
  | { ok: true; value: GiftCertificateResponse }
  | { ok: false; reason: "insufficient_balance"; balance_mxn: string }
  | { ok: false; reason: "handle_not_found" }
  | { ok: false; reason: "self_gift" };

/** Issues a prepaid API credit gift certificate from available balance and triggers async email delivery. */
export class GiftCertificates {
  constructor(
    private readonly ledger: GiftLedger,
    private readonly emailNotifier?: GiftEmailNotifier,
    private readonly publicOrigin?: string,
    private readonly emailDigest?: (email: string) => string,
  ) {}

  async sendFromBalance(account: string, input: GiftCertificateInput): Promise<SendGiftCertificateOutcome> {
    const giftId = randomUUID();
    const amount = decimal(String(input.amount_mxn));
    const normalizedEmail = input.recipient_email.trim().toLowerCase();
    const recipientName = input.recipient_name?.trim() || undefined;
    const issued = await this.ledger.issueGiftFromBalance(account, {
      giftId,
      amount,
      recipientEmail: normalizedEmail,
      recipientEmailDigest: this.emailDigest ? this.emailDigest(normalizedEmail) : undefined,
      recipientName,
      recipientHandle: input.recipient_handle,
      note: input.note,
    });

    if (!issued.ok) {
      if (issued.reason === "insufficient_balance") {
        return { ok: false, reason: "insufficient_balance", balance_mxn: money(issued.balance) };
      }
      return { ok: false, reason: issued.reason };
    }

    let emailDispatched = false;
    if (this.emailNotifier) {
      try {
        emailDispatched = await this.emailNotifier.sendGiftCertificate({
          gift_id: giftId,
          sender_handle: "@" + issued.senderHandle,
          recipient_email: normalizedEmail,
          recipient_name: issued.recipientName ?? recipientName,
          recipient_handle: issued.recipientHandle ? "@" + issued.recipientHandle : undefined,
          recipient_invited: issued.recipientInvited,
          amount_mxn: String(input.amount_mxn),
          note: input.note || undefined,
          redeem_url: this.publicOrigin,
          issued_at: new Date().toISOString(),
        });
      } catch (error) {
        console.error({
          event: "gift_email_dispatch_failed",
          gift_id: giftId,
          error: error instanceof Error ? error.name : "unknown_error",
        });
      }
    }

    return {
      ok: true,
      value: {
        gift_id: giftId,
        amount_mxn: money(amount),
        balance_mxn: money(issued.balance),
        recipient_email: normalizedEmail,
        ...(issued.recipientName ?? recipientName ? { recipient_name: issued.recipientName ?? recipientName } : {}),
        ...(issued.recipientHandle ? { recipient_handle: issued.recipientHandle } : {}),
        ...(issued.recipientInvited !== undefined ? { recipient_invited: issued.recipientInvited } : {}),
        email_dispatched: emailDispatched,
      },
    };
  }
}

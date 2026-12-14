import { randomUUID } from "node:crypto";
import type { GiftVoucherInput, GiftVoucherResponse } from "@refillmx/shared";
import { decimal, money } from "../domain/money.js";
import { newGiftVoucherCode } from "../domain/voucher.js";
import type { GiftEmailNotifier, GiftVoucherLedger } from "../ports/services.js";

export type IssueGiftVoucherOutcome =
  | { ok: true; value: GiftVoucherResponse }
  | { ok: false; reason: "insufficient_balance"; balance_mxn: string };

const TTL_DAYS = 30;

/** Issues a gift voucher from the sender's balance and emails the card. The code is returned once. */
export class GiftVouchers {
  constructor(
    private readonly ledger: GiftVoucherLedger,
    private readonly emailNotifier?: GiftEmailNotifier,
    private readonly publicOrigin?: string,
  ) {}

  async issue(account: string, input: GiftVoucherInput): Promise<IssueGiftVoucherOutcome> {
    const giftId = randomUUID();
    const amount = decimal(String(input.amount_mxn));
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + TTL_DAYS * 86_400_000);

    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newGiftVoucherCode();
      const issued = await this.ledger.issueGiftVoucher(account, {
        giftId, code: code.normalized, amount, recipientEmail: input.recipient_email,
        note: input.note, senderName: input.sender_name, expiresAt,
      });
      if (!issued.ok && issued.reason === "code_collision") continue;
      if (!issued.ok) return { ok: false, reason: "insufficient_balance", balance_mxn: money(issued.balance) };

      const senderHandle = "@" + issued.senderHandle;
      let emailDispatched = false;
      if (this.emailNotifier) {
        try {
          emailDispatched = await this.emailNotifier.sendGiftCertificate({
            template: "gift_voucher",
            gift_id: giftId,
            sender_handle: senderHandle,
            sender_name: input.sender_name || undefined,
            recipient_email: input.recipient_email,
            amount_mxn: String(input.amount_mxn),
            note: input.note || undefined,
            code: code.display,
            // The fragment never reaches a server; the invite screen and the terminal read it to prefill the code.
            redeem_url: this.publicOrigin ? this.publicOrigin + "/acceso#" + code.display : undefined,
            issued_at: issuedAt.toISOString(),
            expires_at: expiresAt.toISOString(),
          });
        } catch (error) {
          console.error({
            event: "gift_voucher_email_failed", gift_id: giftId,
            error: error instanceof Error ? error.name : "unknown_error",
          });
        }
      }
      return {
        ok: true,
        value: {
          gift_id: giftId, code: code.display, amount_mxn: money(amount), balance_mxn: money(issued.balance),
          recipient_email: input.recipient_email, sender_handle: senderHandle,
          sender_name: input.sender_name || undefined, note: input.note || undefined,
          issued_at: issuedAt.toISOString(), expires_at: expiresAt.toISOString(), email_dispatched: emailDispatched,
        },
      };
    }
    throw new Error("Could not draw a unique gift voucher code");
  }
}

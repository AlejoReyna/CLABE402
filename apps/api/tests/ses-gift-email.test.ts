import assert from "node:assert/strict";
import test from "node:test";
import type { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { SesGiftEmailAdapter, renderGiftEmailMessage } from "../src/adapters/ses-gift-email.js";

test("SesGiftEmailAdapter sends a gift_voucher email via SESv2 with code and redeem link", async () => {
  const sent: SendEmailCommand[] = [];
  const adapter = new SesGiftEmailAdapter(
    "sender@clabe402.xyz",
    "us-east-2",
    "https://www.clabe402.xyz",
    {
      async send(command) {
        sent.push(command);
        return { MessageId: "msg-voucher-1" };
      },
    },
  );

  const ok = await adapter.sendGiftCertificate({
    template: "gift_voucher",
    gift_id: "gift-v-1",
    sender_handle: "@alexis",
    sender_name: "Alexis Reyna",
    recipient_email: "sz5iqt66ql@olipii.com",
    amount_mxn: "50",
    note: "Para que pruebes <Clabe402>",
    code: "C402-ABCD-EFGH",
    redeem_url: "https://www.clabe402.xyz/acceso#C402-ABCD-EFGH",
    issued_at: "2026-12-16T01:39:00.000Z",
    expires_at: "2027-01-15T01:39:00.000Z",
  });

  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  const input = sent[0]!.input;
  assert.equal(input.FromEmailAddress, "sender@clabe402.xyz");
  assert.deepEqual(input.Destination?.ToAddresses, ["sz5iqt66ql@olipii.com"]);
  assert.equal(input.Content?.Simple?.Subject?.Data, "Alexis Reyna te regaló $50 MXN en Clabe402");
  const html = input.Content?.Simple?.Body?.Html?.Data ?? "";
  const text = input.Content?.Simple?.Body?.Text?.Data ?? "";
  assert.match(html, /C402-ABCD-EFGH/);
  assert.match(html, /https:\/\/www\.clabe402\.xyz\/acceso#C402-ABCD-EFGH/);
  assert.match(html, /&lt;Clabe402&gt;/);
  assert.doesNotMatch(html, /<Clabe402>/);
  assert.match(text, /C402-ABCD-EFGH/);
  assert.match(text, /\$50 MXN/);
});

test("SesGiftEmailAdapter sends a CoDi gift email with unclaimed invite instructions", async () => {
  const sent: SendEmailCommand[] = [];
  const adapter = new SesGiftEmailAdapter(
    "sender@clabe402.xyz",
    "us-east-2",
    "https://www.clabe402.xyz",
    {
      async send(command) {
        sent.push(command);
        return { MessageId: "msg-codi-1" };
      },
    },
  );

  const ok = await adapter.sendGiftCertificate({
    gift_id: "charge-123",
    sender_handle: "Alexis Reyna",
    sender_name: "Alexis Reyna",
    recipient_email: "sofi@example.com",
    recipient_name: "Sofi",
    recipient_invited: true,
    amount_mxn: "50.000000",
    note: "Feliz día",
    redeem_url: "https://www.clabe402.xyz",
    issued_at: "2026-12-16T01:39:00.000Z",
  });

  assert.equal(ok, true);
  assert.equal(sent.length, 1);
  const input = sent[0]!.input;
  assert.equal(input.Content?.Simple?.Subject?.Data, "Alexis Reyna te regaló $50.00 MXN en créditos de IA (Clabe402)");
  const html = input.Content?.Simple?.Body?.Html?.Data ?? "";
  const text = input.Content?.Simple?.Body?.Text?.Data ?? "";
  assert.match(html, /Para <strong[^>]*>Sofi<\/strong>/);
  assert.match(html, /sofi@example\.com/);
  assert.match(text, /Entra con este correo \(sofi@example\.com\)/);
});

test("SesGiftEmailAdapter returns false on SES error or invalid email without throwing", async () => {
  const adapter = new SesGiftEmailAdapter(
    "sender@clabe402.xyz",
    "us-east-2",
    "https://www.clabe402.xyz",
    {
      async send() {
        throw new Error("SES rejected");
      },
    },
  );

  const badEmail = await adapter.sendGiftCertificate({
    gift_id: "g-1",
    sender_handle: "@alexis",
    recipient_email: "not-an-email",
    amount_mxn: "50",
    issued_at: "2026-12-16T01:39:00.000Z",
  });
  assert.equal(badEmail, false);

  const sesFailure = await adapter.sendGiftCertificate({
    gift_id: "g-2",
    sender_handle: "@alexis",
    recipient_email: "ok@example.com",
    amount_mxn: "50",
    issued_at: "2026-12-16T01:39:00.000Z",
  });
  assert.equal(sesFailure, false);
});

test("renderGiftEmailMessage falls back to default public URL on unsafe redeem_url", () => {
  const rendered = renderGiftEmailMessage({
    gift_id: "g-3",
    sender_handle: "@alexis",
    recipient_email: "ok@example.com",
    amount_mxn: "25",
    redeem_url: "javascript:alert(1)",
    issued_at: "2026-12-16T01:39:00.000Z",
  });
  assert.doesNotMatch(rendered.html, /javascript:/);
  assert.match(rendered.html, /https:\/\/www\.clabe402\.xyz/);
});

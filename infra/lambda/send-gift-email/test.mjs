import assert from "node:assert/strict";
import { test } from "node:test";
import { renderGiftEmail, validateEvent } from "./template.mjs";

test("validateEvent normalizes handles, note length, and amount", () => {
  const gift = validateEvent({
    gift_id: "gift-123",
    sender_handle: "alexis-dev",
    recipient_handle: "@ada-dev",
    recipient_email: "dev@example.com",
    amount_mxn: 50,
    note: "  Para tu siguiente PR <script>  ",
    redeem_url: "https://refillmx.app",
  });

  assert.equal(gift.senderHandle, "@alexis-dev");
  assert.equal(gift.recipientHandle, "@ada-dev");
  assert.equal(gift.amountLabel, "$50.00 MXN");
  assert.equal(gift.giftId, "gift-123");

  const rendered = renderGiftEmail(gift);
  assert.match(rendered.subject, /@alexis-dev.*\$50\.00 MXN/);
  assert.match(rendered.html, /CERTIFICADO DE REGALO/);
  assert.match(rendered.html, /&lt;script&gt;/);
  assert.doesNotMatch(rendered.html, /<script>/);
  assert.match(rendered.html, /no retirables en efectivo/);
  assert.match(rendered.text, /@ada-dev/);
});

test("validateEvent rejects invalid email and non-positive amount", () => {
  assert.throws(() => validateEvent({ recipient_email: "bad", amount_mxn: 20 }), /recipient_email/);
  assert.throws(() => validateEvent({ recipient_email: "a@b.com", amount_mxn: 0 }), /amount_mxn/);
});

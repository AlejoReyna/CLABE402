import assert from "node:assert/strict";
import { test } from "node:test";
import {
  renderEmailByTemplate,
  renderGiftVoucherEmail,
  renderGiftEmail,
  renderPaymentCreditedEmail,
  renderPaymentFailedEmail,
  validateEvent,
} from "./template.mjs";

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
  assert.match(rendered.html, /BOLETO DORADO/);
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

test("renderPaymentCreditedEmail renders credited amount, balance, and folio", () => {
  const payload = validateEvent({
    template: "payment_credited",
    gift_id: "chg-001",
    recipient_handle: "ada-dev",
    recipient_email: "ada@example.com",
    amount_mxn: 50,
    balance_mxn: 72.5,
    payment_method: "CoDi QR (0% comisión)",
    redeem_url: "https://refillmx.app",
    issued_at: "2026-12-07T17:20:00.000Z",
  });

  const rendered = renderEmailByTemplate(payload);
  assert.match(rendered.subject, /Pago acreditado: \+\$50\.00 MXN/);
  assert.match(rendered.html, /PAGO ACREDITADO/);
  assert.match(rendered.html, /\$72\.50 MXN/);
  assert.match(rendered.html, /chg-001/);
  assert.match(rendered.text, /Pago acreditado/);

  const direct = renderPaymentCreditedEmail(payload);
  assert.equal(direct.html, rendered.html);
});

test("renderPaymentFailedEmail escapes failure_reason and omits charge impact", () => {
  const payload = validateEvent({
    template: "payment_failed",
    gift_id: "chg-fail-02",
    recipient_handle: "@ada-dev",
    recipient_email: "ada@example.com",
    amount_mxn: 20,
    failure_reason: "El cobro CoDi expiró <img src=x>",
    redeem_url: "https://refillmx.app",
    issued_at: "2026-12-07T17:20:00.000Z",
  });

  const rendered = renderEmailByTemplate(payload);
  assert.match(rendered.subject, /No se pudo completar tu recarga de \$20\.00 MXN/);
  assert.match(rendered.html, /PAGO NO COMPLETADO/);
  assert.match(rendered.html, /&lt;img src=x&gt;/);
  assert.doesNotMatch(rendered.html, /<img src=x>/);
  assert.match(rendered.html, /chg-fail-02/);
  assert.match(rendered.text, /Pago no completado/);

  const direct = renderPaymentFailedEmail(payload);
  assert.equal(direct.html, rendered.html);
});

const voucherEvent = {
  template: "gift_voucher",
  gift_id: "7f6e2d4a-0000-4000-8000-000000000001",
  sender_handle: "ramon",
  sender_name: "Ramón Hernández",
  recipient_email: "amigo@example.com",
  amount_mxn: "50",
  note: "Para que le eches ganas.",
  code: "clbe-7k4m-92qx",
  redeem_url: "https://vitalik-satoshi.getanepub.com/#CLBE-7K4M-92QX",
  issued_at: "2026-12-09T18:00:00.000Z",
  expires_at: "2027-01-08T18:00:00.000Z",
};

test("renderEmailByTemplate renders the gift voucher card with sender, note, code and link", () => {
  const rendered = renderEmailByTemplate(validateEvent(voucherEvent));
  assert.equal(rendered.subject, "Ramón Hernández te regaló $50 MXN en Clabe402");
  for (const html of [rendered.html, rendered.text]) {
    assert.match(html, /CLBE-7K4M-92QX/);
    assert.match(html, /Para que le eches ganas\./);
    assert.match(html, /Ramón Hernández/);
  }
  assert.match(rendered.html, /VOUCHER DE REGALO/);
  assert.match(rendered.html, /@ramon · 9 dic 2026/);
  assert.match(rendered.html, /href="https:\/\/vitalik-satoshi\.getanepub\.com\/#CLBE-7K4M-92QX"/);
  assert.doesNotMatch(rendered.html + rendered.text, /RefillMX/);
});

test("gift voucher email escapes the note and the sender name", () => {
  const rendered = renderGiftVoucherEmail(validateEvent({
    ...voucherEvent, note: '<img src=x onerror=alert(1)>', sender_name: "<b>Ana</b>",
  }));
  assert.doesNotMatch(rendered.html, /<img src=x/);
  assert.doesNotMatch(rendered.html, /<b>Ana<\/b>/);
  assert.match(rendered.html, /&lt;img src=x/);
});

test("gift voucher email refuses a missing or malformed code", () => {
  for (const code of [undefined, "", "no es un codigo", "<script>"]) {
    assert.throws(() => renderGiftVoucherEmail(validateEvent({ ...voucherEvent, code })), /Invalid code/);
  }
});

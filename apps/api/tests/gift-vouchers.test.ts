import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { giftVoucherResponseSchema } from "@refillmx/shared";
import type { GiftVoucherResponse } from "@refillmx/shared";
import { GiftVouchers } from "../src/application/gift-vouchers.js";
import type { GiftEmailPayload } from "../src/ports/services.js";
import { fixture } from "./fixture.js";

let env: Awaited<ReturnType<typeof fixture>>;
before(async () => { env = await fixture(); });
after(async () => { await env.close(); });

// A fresh network per call: the redeem limit (2 a day per IP) is shared by every test file in the same database,
// and 250 random IPv4 addresses collided often enough to fail CI with voucher_ip_limit (429).
const ip = () => "2001:db8:" + (randomUUID().replace(/-/g, "").slice(0, 24).match(/.{4}/g) ?? []).join(":");
const MXN = 1_000_000n;

async function sender(balance = 100n * MXN) {
  const account = await env.session();
  if (balance > 0n) await env.seed(account.id, balance);
  return account;
}
const issue = (account: Awaited<ReturnType<typeof sender>>, body: object = {}) => fetch(env.url + "/v1/gifts/vouchers", {
  method: "POST", headers: { ...account.headers, "Content-Type": "application/json" },
  body: JSON.stringify({ recipient_email: "amigo@example.com", amount_mxn: 50, ...body }),
});
const redeem = (code: string) => fetch(env.url + "/v1/vouchers/redeem", {
  method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() }, body: JSON.stringify({ code }),
});
const expire = (giftId: string) => env.store.pool.query(
  "UPDATE vouchers SET expires_at = now() - interval '1 minute' WHERE gift_id = $1", [giftId]);
const balanceOf = async (account: Awaited<ReturnType<typeof sender>>) => (await account.snapshot()).balance_mxn;

async function issued(account: Awaited<ReturnType<typeof sender>>, body: object = {}): Promise<GiftVoucherResponse> {
  const response = await issue(account, body);
  assert.equal(response.status, 201);
  return giftVoucherResponseSchema.parse(await response.json());
}

test("issuing a gift voucher needs a key and enough balance", async () => {
  const anonymous = await fetch(env.url + "/v1/gifts/vouchers", { method: "POST", body: "{}" });
  assert.equal(anonymous.status, 401);
  const poor = await sender(10n * MXN);
  const response = await issue(poor);
  assert.equal(response.status, 402);
  assert.equal(((await response.json()) as { error: { code: string } }).error.code, "insufficient_balance");
  assert.equal(await balanceOf(poor), "10.000000");
  assert.equal((await issue(poor, { amount_mxn: 15 })).status, 400);
  assert.equal((await issue(poor, { recipient_email: "no-es-correo" })).status, 400);
});

test("a gift voucher leaves the sender's balance and funds a new account once", async () => {
  const from = await sender();
  const gift = await issued(from, { note: "Para que le eches ganas.", sender_name: "Ramón Hernández" });
  assert.match(gift.code, /^CLBE-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  assert.equal(gift.amount_mxn, "50.000000");
  assert.equal(gift.balance_mxn, "50.000000");
  assert.equal(gift.sender_handle, "@" + from.handle);
  assert.equal(await balanceOf(from), "50.000000");

  const redeemed = await redeem(gift.code.toLowerCase());
  assert.equal(redeemed.status, 201);
  const guest = await redeemed.json() as { api_key: string; balance_mxn: string };
  assert.equal(guest.balance_mxn, "50.000000");
  const second = await redeem(gift.code);
  assert.equal(second.status, 410);
  assert.equal(((await second.json()) as { error: { code: string } }).error.code, "voucher_exhausted");
  assert.equal(await balanceOf(from), "50.000000");
});

test("two gifts that together exceed the balance cannot both be issued", async () => {
  const from = await sender(60n * MXN);
  const results = await Promise.all([issue(from), issue(from)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 402]);
  assert.equal(await balanceOf(from), "10.000000");
});

test("an expired gift nobody redeemed goes back to the sender exactly once", async () => {
  const from = await sender();
  const gift = await issued(from, { amount_mxn: 20 });
  assert.equal(await balanceOf(from), "80.000000");
  await expire(gift.gift_id);

  assert.equal(await env.store.refundExpiredGiftVouchers() >= 1, true);
  assert.equal(await balanceOf(from), "100.000000");
  await env.store.refundExpiredGiftVouchers();
  await env.store.refundExpiredGiftVouchers();
  assert.equal(await balanceOf(from), "100.000000");

  const late = await redeem(gift.code);
  assert.equal(late.status, 410);
  assert.equal(((await late.json()) as { error: { code: string } }).error.code, "voucher_expired");
});

test("a gift that was redeemed is never refunded", async () => {
  const from = await sender();
  const gift = await issued(from, { amount_mxn: 10 });
  assert.equal((await redeem(gift.code)).status, 201);
  await expire(gift.gift_id);
  await env.store.refundExpiredGiftVouchers();
  assert.equal(await balanceOf(from), "90.000000");
});

test("the email carries the code and a redeem link, and a failing mailer does not undo the gift", async () => {
  const sent: GiftEmailPayload[] = [];
  const service = new GiftVouchers(env.store, { sendGiftCertificate: async (payload) => { sent.push(payload); return true; } },
    "https://vitalik-satoshi.getanepub.com");
  const from = await sender();
  const outcome = await service.issue(from.id, {
    recipient_email: "amigo@example.com", amount_mxn: 50, note: "Hola", sender_name: "Ramón",
  });
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  const payload = sent[0]!;
  assert.equal(payload.template, "gift_voucher");
  assert.equal(payload.code, outcome.value.code);
  assert.equal(payload.redeem_url, "https://vitalik-satoshi.getanepub.com/acceso#" + outcome.value.code);
  assert.equal(payload.sender_name, "Ramón");
  assert.equal(outcome.value.email_dispatched, true);

  const broken = new GiftVouchers(env.store, { sendGiftCertificate: async () => { throw new Error("SES down"); } });
  const again = await broken.issue(from.id, { recipient_email: "amigo@example.com", amount_mxn: 10 });
  assert.equal(again.ok && again.value.email_dispatched, false);
  assert.equal((await redeem(again.ok ? again.value.code : "")).status, 201);
});

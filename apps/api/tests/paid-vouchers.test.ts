import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chargeSchema } from "@refillmx/shared";
import { fixture } from "./fixture.js";

const adminToken = "t".repeat(40);
let env: Awaited<ReturnType<typeof fixture>>;
before(async () => {
  env = await fixture(false, undefined, undefined, { adminToken });
  // The voucher rate limits are global in the shared test database (60/min across every file);
  // start this suite with a clean bucket so a busy parallel file cannot 429 its redemptions.
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'voucher:%'");
});
after(async () => { await env.close(); });

// A fresh network per call: the redeem limit (2 a day per IP) is shared by every test file in the same database,
// and 250 random IPv4 addresses collided often enough to fail CI with voucher_ip_limit (429).
const ip = () => "2001:db8:" + (randomUUID().replace(/-/g, "").slice(0, 24).match(/.{4}/g) ?? []).join(":");
const admin = { Authorization: "Bearer " + adminToken, "Content-Type": "application/json" };
const mint = (body: object, headers: Record<string, string> = admin) =>
  fetch(env.url + "/v1/admin/vouchers", { method: "POST", headers, body: JSON.stringify(body) });
const redeem = (code: string) => fetch(env.url + "/v1/vouchers/redeem", {
  method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() }, body: JSON.stringify({ code }),
});

async function mintBatch(body: object = { count: 2, amount_mxn: 10 }) {
  const response = await mint(body);
  assert.equal(response.status, 201);
  const batch = await response.json() as { charge: unknown; codes: string[]; total_mxn: string };
  return { ...batch, charge: chargeSchema.parse(batch.charge) };
}

test("admin routes need the operator token", async () => {
  assert.equal((await mint({ count: 1, amount_mxn: 20 }, { "Content-Type": "application/json" })).status, 401);
  assert.equal((await mint({ count: 1, amount_mxn: 20 }, { ...admin, Authorization: "Bearer " + "x".repeat(40) })).status, 401);
  const off = await fixture();
  try {
    const response = await fetch(off.url + "/v1/admin/vouchers", { method: "POST", headers: admin, body: "{}" });
    assert.equal(response.status, 404);
  } finally { await off.close(); }
});

test("a batch below the $20 minimum or with a bad phone is rejected", async () => {
  assert.equal((await mint({ count: 1, amount_mxn: 10 })).status, 400);
  assert.equal((await mint({ count: 2, amount_mxn: 10, method: "push" })).status, 400);
});

test("paid vouchers stay locked until the signed webhook confirms the payment", async () => {
  const batch = await mintBatch();
  assert.equal(batch.total_mxn, "20.00");
  assert.equal(batch.codes.length, 2);

  const early = await redeem(batch.codes[0]!);
  assert.equal(early.status, 409);
  assert.equal(((await early.json()) as { error: { code: string } }).error.code, "voucher_pending_payment");

  const body = JSON.stringify(await env.makeCharge(batch.charge));
  // V-06: a bad signature changes nothing.
  const forged = await env.postWebhook(body, { ...env.sign(body), "webhook-signature": "v1,AAAA" });
  assert.equal(forged.status, 401);
  assert.equal((await redeem(batch.codes[0]!)).status, 409);

  // A payment for a different amount does not unlock the batch.
  const short = JSON.stringify({ ...JSON.parse(body), amount: 10 });
  await env.postWebhook(short);
  assert.equal((await redeem(batch.codes[0]!)).status, 409);

  // V-07: the same signed payment three times unlocks once and credits nobody.
  for (let i = 0; i < 3; i++) assert.equal((await env.postWebhook(body)).status, 200);
  const status = await fetch(env.url + "/v1/admin/vouchers/" + batch.charge.id, { headers: admin });
  assert.deepEqual(await status.json(), { status: "PAID" });

  const redeemed = await redeem(batch.codes[0]!);
  assert.equal(redeemed.status, 201);
  const guest = await redeemed.json() as { api_key: string; balance_mxn: string };
  assert.equal(guest.balance_mxn, "10.000000");
  assert.equal((await redeem(batch.codes[1]!)).status, 201);

  const payer = await env.store.voucherPayerAccount();
  const { rows: [ledger] } = await env.store.pool.query<{ entries: string; balance: string }>(
    "SELECT (SELECT count(*) FROM ledger_entries WHERE account_id = $1) AS entries, balance_micros AS balance FROM accounts WHERE id = $1",
    [payer]);
  assert.deepEqual({ ...ledger }, { entries: "0", balance: "0" });
});

test("the batch size and uses are capped by the money that was charged", async () => {
  const batch = await mintBatch({ count: 1, amount_mxn: 10, uses: 2 });
  assert.equal(batch.total_mxn, "20.00");
  await env.postWebhook(JSON.stringify(await env.makeCharge(batch.charge)));
  assert.equal((await redeem(batch.codes[0]!)).status, 201);
});

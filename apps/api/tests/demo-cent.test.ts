import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { chargeSchema } from "@refillmx/shared";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 15_000 };
const chat = { model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "Hola" }] };

test("DEMO_CENT_MODE charges 0.01 through pey and credits the nominal package exactly once", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, true);
  t.after(f.close);
  const user = await f.session();
  assert.deepEqual(await (await fetch(f.url + "/v1/public/config")).json(), { allow_test_cent: false, demo_cent_mode: true });

  const charge = await f.postCharge(user.headers);
  assert.equal(charge.amount_mxn, "20.000000");
  assert.equal(charge.charged_mxn, "0.010000");
  assert.equal(charge.demo_cent, true);
  assert.equal(f.state.peyRequests.at(-1)!.body.amount, 0.01);
  // The same pending package is reused instead of creating a second 0.01 charge.
  assert.equal((await f.postCharge(user.headers)).id, charge.id);

  const payment = await f.makeCharge(charge);
  assert.equal(payment.amount, 0.01);
  assert.equal((await f.postWebhook(JSON.stringify({ ...payment, amount: 20 }))).status, 422);
  assert.equal((await user.snapshot()).balance_mxn, "0.000000");
  const body = JSON.stringify(payment);
  const posts = await Promise.all([f.postWebhook(body), f.postWebhook(body)]);
  assert.deepEqual(posts.map((response) => response.status), [200, 200]);
  // Paying the same symbolic QR again (new transaction) must not mint another nominal package.
  assert.equal((await f.postWebhook(JSON.stringify({ ...payment, transactionId: randomUUID() }))).status, 200);

  const snapshot = await user.snapshot();
  assert.equal(snapshot.balance_mxn, "20.000000");
  assert.equal(snapshot.codi?.confirmed_topups_mxn, "20.000000");
  const { rows: ledger } = await f.store.pool.query<{ amount_micros: string; metadata_json: Record<string, unknown> }>(
    "SELECT amount_micros, metadata_json FROM ledger_entries WHERE account_id = $1 AND type = 'TOPUP_CODI'", [user.id]);
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0]!.amount_micros, "20000000");
  assert.deepEqual(
    { demo: ledger[0]!.metadata_json.demo_cent, nominal: ledger[0]!.metadata_json.nominal_mxn, paid: ledger[0]!.metadata_json.paid_mxn },
    { demo: true, nominal: "20.000000", paid: "0.010000" },
  );
  const { rows: [row] } = await f.store.pool.query<{ amount_micros: string; charged_micros: string; demo_cent: boolean; status: string }>(
    "SELECT amount_micros, charged_micros, demo_cent, status FROM codi_charges WHERE id = $1", [charge.id]);
  assert.deepEqual(row, { amount_micros: "20000000", charged_micros: "10000", demo_cent: true, status: "PAID" });
});

test("DEMO_CENT_MODE keeps the automatic 402 package nominal and lets the paid balance run inference", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, true);
  t.after(f.close);
  const user = await f.session();
  const raw = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify(chat),
  });
  assert.equal(raw.status, 402);
  const charge = chargeSchema.parse((await raw.json()).error.charge);
  assert.deepEqual([charge.amount_mxn, charge.charged_mxn, charge.demo_cent], ["20.000000", "0.010000", true]);
  assert.equal(f.state.peyRequests.at(-1)!.body.amount, 0.01);
  assert.equal(f.state.calls, 0);

  assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(charge)))).status, 200);
  assert.equal((await user.snapshot()).balance_mxn, "20.000000");
  const retry = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify(chat),
  });
  assert.equal(retry.status, 200);
  await retry.arrayBuffer();
  assert.equal(f.state.calls, 1);
});

test("DEMO_CENT_MODE applies to purchases for another account (fund page)", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, true);
  t.after(f.close);
  const recipient = await f.session();
  const response = await fetch(f.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle: recipient.handle, method: "qr", amount_mxn: 50 }),
  });
  assert.equal(response.status, 201);
  const charge = chargeSchema.parse(await response.json());
  assert.deepEqual([charge.amount_mxn, charge.charged_mxn], ["50.000000", "0.010000"]);
  assert.equal(f.state.peyRequests.at(-1)!.body.amount, 0.01);
  assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(charge)))).status, 200);
  assert.equal((await recipient.snapshot()).balance_mxn, "50.000000");
});

test("with DEMO_CENT_MODE off, charges collect and credit the full amount and expose no demo fields", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  const charge = await f.postCharge(user.headers);
  assert.equal(charge.demo_cent, undefined);
  assert.equal(charge.charged_mxn, undefined);
  assert.equal(f.state.peyRequests.at(-1)!.body.amount, 20);
  const payment = await f.makeCharge(charge);
  assert.equal((await f.postWebhook(JSON.stringify({ ...payment, amount: 0.01 }))).status, 422);
  assert.equal((await f.postWebhook(JSON.stringify(payment))).status, 200);
  assert.equal((await user.snapshot()).balance_mxn, "20.000000");
  const { rows: [row] } = await f.store.pool.query<{ charged_micros: string; demo_cent: boolean }>(
    "SELECT charged_micros, demo_cent FROM codi_charges WHERE id = $1", [charge.id]);
  assert.deepEqual(row, { charged_micros: "20000000", demo_cent: false });
});

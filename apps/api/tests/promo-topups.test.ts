import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { config } from "../src/config.js";
import { pesosToMicros, resolveTopupPricing, topupTiersFor } from "../src/domain/promo.js";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

test("resolveTopupPricing maps $10/$20/$50 to $0.01/$0.02/$0.05 for regular users and $0.01 for judges", () => {
  assert.deepEqual(resolveTopupPricing(10, { promoPricingEnabled: true, isPriority: false }), {
    creditMicros: 10_000_000n, chargeMicros: 10_000n, chargeMxn: 0.01,
  });
  assert.deepEqual(resolveTopupPricing(20, { promoPricingEnabled: true, isPriority: false }), {
    creditMicros: 20_000_000n, chargeMicros: 20_000n, chargeMxn: 0.02,
  });
  assert.deepEqual(resolveTopupPricing(50, { promoPricingEnabled: true, isPriority: false }), {
    creditMicros: 50_000_000n, chargeMicros: 50_000n, chargeMxn: 0.05,
  });
  for (const tier of [10, 20, 50] as const) {
    assert.deepEqual(resolveTopupPricing(tier, { promoPricingEnabled: true, isPriority: true }), {
      creditMicros: pesosToMicros(tier), chargeMicros: 10_000n, chargeMxn: 0.01,
    });
  }
  assert.deepEqual(
    topupTiersFor({ promoPricingEnabled: false, isPriority: false }).map((t) => [t.creditMxn, t.chargeMxn]),
    [[10, 10], [20, 20], [50, 50]],
  );
});

test("config defaults enable 3 MXN welcome balance, promo top-up pricing, and 50 MXN daily limit", () => {
  const parsed = config({
    DATABASE_URL: "postgresql://postgres:postgres@127.0.0.1:5432/refillmx",
    PEY_API_KEY: "pey-test-key",
    PEY_WEBHOOK_SECRET: "whsec_" + Buffer.alloc(24, 1).toString("base64"),
    UPSTREAM_LLM_BASE_URL: "https://upstream.example/v1",
    UPSTREAM_LLM_API_KEY: "up-key",
  });
  assert.equal(parsed.EMAIL_LOGIN_WELCOME_MXN, 3);
  assert.equal(parsed.PROMO_TOPUP_PRICING_ENABLED, true);
  assert.equal(parsed.TOPUP_DAILY_LIMIT_MXN, 50);
});

let env: Awaited<ReturnType<typeof fixture>> | undefined;

before(async () => {
  if (!process.env.TEST_DATABASE_URL) return;
  env = await fixture(false, undefined, undefined, {
    priorityCampaigns: ["jurado"],
    emailLogin: { enabled: true, signupsPerIpDaily: 20, welcomeMxn: 3 },
    topupPricing: { promoPricingEnabled: true, dailyLimitMicros: pesosToMicros(50) },
  });
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'email-%' OR scope LIKE 'charge:%' OR scope LIKE 'fund:%' OR scope LIKE 'voucher:%'");
});

after(async () => {
  await env?.close();
});

const newIp = () => "2001:db8:f::" + randomBytes(4).toString("hex").match(/.{4}/g)!.join(":");
const newEmail = () => "promo-" + randomBytes(6).toString("hex") + "@correo.test";
const bearer = (key: string) => ({ Authorization: "Bearer " + key, "Content-Type": "application/json" });

const pay = async (charge: unknown) =>
  env!.postWebhook(JSON.stringify(await env!.makeCharge(charge as never)));

async function signUpEmail(email = newEmail()) {
  const ip = newIp();
  const req = await fetch(env!.url + "/v1/auth/email/request-code", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify({ email }),
  });
  assert.equal(req.status, 202);
  const code = env!.loginCodes.at(-1)!.code;
  const ver = await fetch(env!.url + "/v1/auth/email/verify-code", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify({ email, code }),
  });
  assert.equal(ver.status, 201);
  return (await ver.json()) as { api_key: string; handle: string; balance_mxn: string; created: boolean };
}

test("new email accounts start with 3 MXN welcome balance and a balanced ledger entry", async (t) => {
  if (!env) return t.skip("TEST_DATABASE_URL not set");
  const email = newEmail();
  const created = await signUpEmail(email);
  assert.equal(created.created, true);
  assert.equal(created.balance_mxn, "3.000000");

  // Logging in again to the same email does NOT grant another 3 MXN.
  const ip = newIp();
  await fetch(env.url + "/v1/auth/email/request-code", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify({ email }),
  });
  const second = await fetch(env.url + "/v1/auth/email/verify-code", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip },
    body: JSON.stringify({ email, code: env.loginCodes.at(-1)!.code }),
  });
  assert.equal(second.status, 200);
  const again = await second.json() as { balance_mxn: string; created: boolean };
  assert.equal(again.created, false);
  assert.equal(again.balance_mxn, "3.000000");

  // Ledger sum matches balance.
  const accountId = await env.store.authenticate(created.api_key);
  const { rows: [sum] } = await env.store.pool.query<{ total: string }>(
    "SELECT COALESCE(sum(amount_micros), 0) AS total FROM ledger_entries WHERE account_id = $1", [accountId]);
  assert.equal(sum!.total, "3000000");
});

test("regular users pay 0.01/0.02/0.05 for $10/$20/$50, receive full credit, and hit the $50/day limit", async (t) => {
  if (!env) return t.skip("TEST_DATABASE_URL not set");
  const user = await signUpEmail(); // starts with $3.00

  // Access endpoint reports promo tiers and $50 daily limit.
  const accessRes = await fetch(env.url + "/v1/account/access", { headers: bearer(user.api_key) });
  const access = await accessRes.json() as { topup_pricing: { tiers: { credit_mxn: number; charge_mxn: number }[]; daily_limit_mxn: number | null } };
  assert.deepEqual(access.topup_pricing.tiers, [
    { credit_mxn: 10, charge_mxn: 0.01 },
    { credit_mxn: 20, charge_mxn: 0.02 },
    { credit_mxn: 50, charge_mxn: 0.05 },
  ]);
  assert.equal(access.topup_pricing.daily_limit_mxn, 50);

  // $10 top-up -> CoDi charges $0.01, credits $10.00 (balance becomes $13.00)
  const c10Res = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: bearer(user.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 10 }),
  });
  assert.equal(c10Res.status, 201);
  const c10 = await c10Res.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
  assert.equal(c10.amount_mxn, "0.010000");
  assert.equal(c10.credit_mxn, "10.000000");
  assert.equal((await pay(c10)).status, 200);

  // $20 top-up -> CoDi charges $0.02, credits $20.00 (balance becomes $33.00, today = $30.00)
  const c20Res = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: bearer(user.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 20 }),
  });
  assert.equal(c20Res.status, 201);
  const c20 = await c20Res.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
  assert.equal(c20.amount_mxn, "0.020000");
  assert.equal(c20.credit_mxn, "20.000000");
  assert.equal((await pay(c20)).status, 200);

  // Trying $50 now would exceed $50/day ($30 + $50 = $80 > $50) -> 429 daily_topup_limit
  const overRes = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: bearer(user.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 50 }),
  });
  assert.equal(overRes.status, 429);
  assert.equal((await overRes.json() as { error: { code: string } }).error.code, "daily_topup_limit");

  // $20 still fits ($30 + $20 = $50) -> paid via CoDi gift (/v1/charges/codi/fund) also counts & uses promo pricing!
  const fund20Res = await fetch(env.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": newIp() },
    body: JSON.stringify({ method: "qr", amount_mxn: 20, handle: user.handle }),
  });
  assert.equal(fund20Res.status, 201);
  const fund20 = await fund20Res.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
  assert.equal(fund20.amount_mxn, "0.020000");
  assert.equal(fund20.credit_mxn, "20.000000");
  assert.equal((await pay(fund20)).status, 200);

  // Now at $50/day -> even $10 is blocked (both self top-up and CoDi gift)
  const blockedSelf = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: bearer(user.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 10 }),
  });
  assert.equal(blockedSelf.status, 429);
  const blockedFund = await fetch(env.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": newIp() },
    body: JSON.stringify({ method: "qr", amount_mxn: 10, handle: user.handle }),
  });
  assert.equal(blockedFund.status, 429);

  // Final balance = $3 welcome + $10 + $20 + $20 = $53.00
  const snap = await (await fetch(env.url + "/v1/account/balance", { headers: bearer(user.api_key) })).json() as { balance_mxn: string };
  assert.equal(snap.balance_mxn, "53.000000");
});

test("judges pay $0.01 for $10, $20, and $50 and have no daily top-up limit", async (t) => {
  if (!env) return t.skip("TEST_DATABASE_URL not set");
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign: "jurado", amount: 5_000_000n,
    maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000),
  });
  const redeemed = await (await fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": newIp() },
    body: JSON.stringify({ code: code.display }),
  })).json() as { api_key: string; handle: string };

  const access = await (await fetch(env.url + "/v1/account/access", { headers: bearer(redeemed.api_key) })).json() as {
    topup_pricing: { tiers: { credit_mxn: number; charge_mxn: number }[]; daily_limit_mxn: number | null };
  };
  assert.deepEqual(access.topup_pricing.tiers, [
    { credit_mxn: 10, charge_mxn: 0.01 },
    { credit_mxn: 20, charge_mxn: 0.01 },
    { credit_mxn: 50, charge_mxn: 0.01 },
  ]);
  assert.equal(access.topup_pricing.daily_limit_mxn, null);

  // Judge tops up $50 twice ($100 > $50/day), paying $0.01 each time!
  for (let i = 0; i < 2; i++) {
    const res: Response = await fetch(env.url + "/v1/charges/codi", {
      method: "POST", headers: bearer(redeemed.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 50 }),
    });
    assert.equal(res.status, 201);
    const charge = await res.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
    assert.equal(charge.amount_mxn, "0.010000");
    assert.equal(charge.credit_mxn, "50.000000");
    assert.equal((await pay(charge)).status, 200);
  }

  // Judge also receives a $20 CoDi gift -> still $0.01 and not blocked!
  const fundRes = await fetch(env.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": newIp() },
    body: JSON.stringify({ method: "qr", amount_mxn: 20, handle: redeemed.handle }),
  });
  assert.equal(fundRes.status, 201);
  const fundCharge = await fundRes.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
  assert.equal(fundCharge.amount_mxn, "0.010000");
  assert.equal(fundCharge.credit_mxn, "20.000000");
  assert.equal((await pay(fundCharge)).status, 200);

  // Final balance = $5 voucher + $50 + $50 + $20 = $125.00
  const snap = await (await fetch(env.url + "/v1/account/balance", { headers: bearer(redeemed.api_key) })).json() as { balance_mxn: string };
  assert.equal(snap.balance_mxn, "125.000000");
});

test("non-judge voucher accounts follow regular promo pricing ($0.01/$0.02/$0.05) and $50/day limit", async (t) => {
  if (!env) return t.skip("TEST_DATABASE_URL not set");
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign: "gift", amount: 10_000_000n,
    maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000),
  });
  const redeemed = await (await fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": newIp() },
    body: JSON.stringify({ code: code.display }),
  })).json() as { api_key: string };

  const c50Res = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: bearer(redeemed.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 50 }),
  });
  assert.equal(c50Res.status, 201);
  const c50 = await c50Res.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
  assert.equal(c50.amount_mxn, "0.050000");
  assert.equal(c50.credit_mxn, "50.000000");
  assert.equal((await pay(c50)).status, 200);

  // Next $10 top-up is blocked by the $50/day limit.
  const next = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: bearer(redeemed.api_key), body: JSON.stringify({ method: "qr", amount_mxn: 10 }),
  });
  assert.equal(next.status, 429);
});

test("a second CoDi payment for a paid promo top-up credits nothing more and does not fail the webhook", { skip: !process.env.TEST_DATABASE_URL }, async () => {
  const person = await env!.session();
  const response: Response = await fetch(env!.url + "/v1/charges/codi", {
    method: "POST", headers: { ...person.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "qr", amount_mxn: 10 }),
  });
  assert.equal(response.status, 201);
  const charge = await response.json() as { id: string; amount_mxn: string; credit_mxn: string; method: "qr" };
  assert.equal((await pay(charge)).status, 200);
  // makeCharge draws a new transaction id: CoDi reporting another payment for the same charge.
  assert.equal((await pay(charge)).status, 200);
  const { rows: [row] } = await env!.store.pool.query<{ balance: string }>(
    "SELECT balance_micros::text AS balance FROM accounts WHERE id = $1", [person.id]);
  assert.equal(row!.balance, "10000000");
});

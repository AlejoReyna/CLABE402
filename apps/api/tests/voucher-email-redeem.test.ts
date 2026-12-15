import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

let env: Awaited<ReturnType<typeof fixture>>;

before(async () => {
  env = await fixture(false, undefined, undefined, {
    emailLogin: { enabled: true, signupsPerIpDaily: 20 },
    priorityCampaigns: ["jurado-ea"],
    earlyAccessPerIpDaily: 50,
  });
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'email-%' OR scope LIKE 'voucher:%'");
});

after(async () => { await env.close(); });

const ip = () => "2001:db8:66:" + (randomBytes(10).toString("hex").match(/.{4}/g) as string[]).join(":");
const newEmail = () => "voucher-" + randomBytes(6).toString("hex") + "@correo.test";

async function signIn(email = newEmail(), clientIp = ip()) {
  const requested = await fetch(env.url + "/v1/auth/email/request-code", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": clientIp },
    body: JSON.stringify({ email }),
  });
  assert.equal(requested.status, 202);
  const code = env.loginCodes.at(-1)!.code;
  const verified = await fetch(env.url + "/v1/auth/email/verify-code", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": clientIp },
    body: JSON.stringify({ email, code }),
  });
  assert.equal(verified.status, 201);
  const body = await verified.json() as { api_key: string };
  return { ...body, email, ip: clientIp };
}

async function adminVoucher(campaign = "admin-email-test", amount = 20_000_000n) {
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign, amount, maxRedemptions: 1,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return code.display;
}

async function trialVoucher() {
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign: "linkedin-ea", amount: 20_000_000n, maxRedemptions: 1,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  return code.display;
}

async function redeem(code: string, opts: { ip?: string; cookie?: string; bearer?: string } = {}) {
  return fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": opts.ip ?? ip(),
      ...(opts.cookie ? { Cookie: opts.cookie } : {}),
      ...(opts.bearer ? { Authorization: "Bearer " + opts.bearer } : {}),
    },
    body: JSON.stringify({ code }),
  });
}

const deviceCookie = (response: Response) => /c402d=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0];

test("c402d from an earlier trial does not block admin voucher when signed in by email", async () => {
  const first = await redeem(await trialVoucher());
  assert.equal(first.status, 201);
  const cookie = deviceCookie(first);
  assert.ok(cookie);

  const blocked = await redeem(await adminVoucher(), { cookie });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json() as { error: { message: string } }).error.message, /no se ha quemado/i);

  const user = await signIn();
  const ok = await redeem(await adminVoucher(), { cookie, bearer: user.api_key, ip: user.ip });
  assert.equal(ok.status, 201);
  const body = await ok.json() as { api_key: string; balance_mxn: string };
  assert.equal(body.api_key, user.api_key);
  assert.equal(body.balance_mxn, "20.000000");

  const accountId = await env.store.authenticate(user.api_key);
  assert.ok(accountId);
  const { rows: [row] } = await env.store.pool.query<{ balance_micros: string; trial_method: string | null }>(
    "SELECT balance_micros, trial_method FROM accounts WHERE id = $1", [accountId]);
  assert.ok(row);
  assert.equal(String(row.balance_micros), "20000000");
  assert.equal(row.trial_method, null);
});

test("authenticated redeem credits once and races stay consistent (V-05)", async () => {
  const user = await signIn();
  const campaign = "admin-concurrent-" + randomBytes(4).toString("hex");
  const code = await adminVoucher(campaign);
  const sharedIp = user.ip;
  const attempts = await Promise.all(Array.from({ length: 5 }, () => redeem(code, { bearer: user.api_key, ip: sharedIp })));
  const ok = attempts.filter((response) => response.status === 201);
  assert.equal(ok.length, 1);
  const others = attempts.filter((response) => response.status !== 201);
  assert.ok(others.length >= 4);
  assert.ok(others.every((response) => [409, 410].includes(response.status)));

  const accountId = await env.store.authenticate(user.api_key);
  const { rows: [balance] } = await env.store.pool.query<{ balanced: boolean; nonnegative: boolean }>(
    "SELECT sum(l.amount_micros) = a.balance_micros AND sum(l.amount_micros + l.counterparty_micros) = 0 AS balanced, " +
    "a.balance_micros >= 0 AS nonnegative FROM accounts a JOIN ledger_entries l ON a.id = l.account_id " +
    "WHERE a.id = $1 GROUP BY a.id", [accountId]);
  assert.deepEqual(balance, { balanced: true, nonnegative: true });
  const { rows: [voucher] } = await env.store.pool.query<{ redemptions: number }>(
    "SELECT redemptions FROM vouchers WHERE campaign = $1", [campaign]);
  assert.ok(voucher);
  assert.equal(voucher.redemptions, 1);
});

test("anonymous promo trial on a used device still returns the clearer refusal", async () => {
  const cookie = deviceCookie(await redeem(await trialVoucher()));
  assert.ok(cookie);
  const late = await redeem(await trialVoucher(), { cookie });
  assert.equal(late.status, 409);
  assert.match((await late.json() as { error: { message: string } }).error.message, /no se ha quemado/i);
});
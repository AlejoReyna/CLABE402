import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { accountSchema } from "@refillmx/shared";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

let env: Awaited<ReturnType<typeof fixture>>;
before(async () => { env = await fixture(); });
after(async () => { await env.close(); });

// Test files run in parallel against one database, and others redeem vouchers from random addresses in the
// same IPv4 documentation ranges. A shared address can already be at the daily cap, so each network here is a
// fresh IPv6 documentation address that no other test uses.
const uniqueIp = () => "2001:db8:76:" + (randomBytes(10).toString("hex").match(/.{4}/g) as string[]).join(":");
const ipA = uniqueIp();
const ipB = uniqueIp();

async function makeVoucher(amount = 10_000_000n, uses = 1, days = 1) {
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign: "test", amount, maxRedemptions: uses,
    expiresAt: new Date(Date.now() + days * 86_400_000),
  });
  return code.display;
}

function redeem(code: string, ip: string, origin?: string) {
  return fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify({ code }),
  });
}

test("a voucher creates a funded account whose key can chat", async () => {
  const code = await makeVoucher();
  const response = await redeem(code.toLowerCase(), ipA, "https://terminal.example");
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://terminal.example");
  const body = await response.json() as { api_key: string; handle: string; balance_mxn: string };
  assert.match(body.api_key, /^sk-refill-[\w-]{43}$/);
  assert.equal(body.balance_mxn, "10.000000");

  const headers = { Authorization: "Bearer " + body.api_key };
  const account = accountSchema.parse(await (await fetch(env.url + "/v1/account/balance", { headers })).json());
  assert.equal(account.balance_mxn, "10.000000");
  assert.equal(account.recent[0]?.type, "ADJUSTMENT");

  const chat = await fetch(env.url + "/v1/chat/completions", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "hola" }], max_tokens: 64 }),
  });
  assert.equal(chat.status, 200);
});

test("a single-use voucher cannot be redeemed twice", async () => {
  const code = await makeVoucher();
  assert.equal((await redeem(code, ipB)).status, 201);
  const again = await redeem(code, uniqueIp());
  assert.equal(again.status, 410);
  assert.equal(((await again.json()) as { error: { code: string } }).error.code, "voucher_exhausted");
});

test("one network cannot claim the same multi-use code twice nor exceed its daily cap", async () => {
  const ip = uniqueIp();
  const shared = await makeVoucher(5_000_000n, 10);
  assert.equal((await redeem(shared, ip)).status, 201);
  assert.equal((await redeem(shared, ip)).status, 409);
  assert.equal((await redeem(await makeVoucher(), ip)).status, 201);
  const third = await redeem(await makeVoucher(), ip);
  assert.equal(third.status, 429);
  assert.equal(((await third.json()) as { error: { code: string } }).error.code, "voucher_ip_limit");
});

test("unknown, malformed and expired codes are refused", async () => {
  assert.equal((await redeem("RFL-0000-0000-0000", uniqueIp())).status, 404);
  assert.equal((await redeem("<script>", uniqueIp())).status, 400);
  const expired = newVoucherCode();
  await env.store.createVouchers({
    codes: [expired.normalized], campaign: "test", amount: 1_000_000n, maxRedemptions: 1,
    expiresAt: new Date(Date.now() - 1000),
  });
  assert.equal((await redeem(expired.display, uniqueIp())).status, 410);
});

test("CORS only answers allowed terminal origins", async () => {
  const preflight = await fetch(env.url + "/v1/vouchers/redeem", {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example", "Access-Control-Request-Method": "POST" },
  });
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), null);
});

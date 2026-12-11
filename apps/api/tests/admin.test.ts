import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fixture } from "./fixture.js";

const adminKey = "a".repeat(40);
let env: Awaited<ReturnType<typeof fixture>>;

before(async () => {
  env = await fixture(false, undefined, undefined, { adminApiKey: adminKey });
});

after(async () => { await env.close(); });

const admin = (extra: Record<string, string> = {}) => ({
  Authorization: "Bearer " + adminKey, "Content-Type": "application/json", ...extra,
});
const call = (path: string, init: RequestInit = {}) =>
  fetch(env.url + path, { ...init, headers: { ...admin(), ...(init.headers as object) } });

test("admin routes reject missing and invalid ADMIN_API_KEY with 401", async () => {
  assert.equal((await fetch(env.url + "/v1/admin/accounts")).status, 401);
  assert.equal((await fetch(env.url + "/v1/admin/accounts", {
    headers: { Authorization: "Bearer " + "x".repeat(40) },
  })).status, 401);
  assert.equal((await fetch(env.url + "/v1/admin/ledger")).status, 401);
  assert.equal((await fetch(env.url + "/v1/admin/config")).status, 401);
  assert.equal((await call("/v1/admin/accounts")).status, 200);
});

test("admin routes answer 404 when ADMIN_API_KEY is not configured", async () => {
  const off = await fixture(false, undefined, undefined, {});
  try {
    assert.equal((await fetch(off.url + "/v1/admin/accounts", { headers: admin() })).status, 404);
  } finally { await off.close(); }
});

test("account CRUD: create, patch routing/status, list", async () => {
  const handle = "admin-test-" + randomUUID().slice(0, 8);
  const created = await call("/v1/admin/accounts", {
    method: "POST",
    body: JSON.stringify({ handle, name: "Ada Admin", email: "ada@example.com", routing_mode: "auto_saver", balance_mxn: "10.000000" }),
  });
  assert.equal(created.status, 201);
  const body = created.json() as Promise<{ account: { id: string; handle: string; balance_micros: string; status: string }; api_key: string }>;
  const { account, api_key } = await body;
  assert.equal(account.handle, handle);
  assert.equal(account.balance_micros, "10000000");
  assert.ok(api_key.startsWith("sk-refill-"));

  const patched = await call(`/v1/admin/accounts/${account.id}`, {
    method: "PATCH",
    body: JSON.stringify({ routing_mode: "manual", email: "nueva@example.com" }),
  });
  assert.equal(patched.status, 200);
  const patchedBody = await patched.json() as { routing_mode: string; email: string };
  assert.equal(patchedBody.routing_mode, "manual");
  assert.equal(patchedBody.email, "nueva@example.com");

  const list = await call("/v1/admin/accounts?search=" + handle);
  const listed = await list.json() as { data: { handle: string }[]; total: number };
  assert.equal(listed.total, 1);
  assert.equal(listed.data[0]!.handle, handle);
});

test("ADMIN_ADJUST moves exact micropesos and rejects negative balance", async () => {
  const session = await env.session();
  const credit = await call(`/v1/admin/accounts/${session.id}/adjust`, {
    method: "POST", body: JSON.stringify({ amount_micros: "2500000", reason: "soporte" }),
  });
  assert.equal(credit.status, 201);
  const credited = await credit.json() as { amount_micros: string; balance_micros: string; balance_mxn: string };
  assert.equal(credited.amount_micros, "2500000");
  assert.equal(credited.balance_micros, "2500000");
  assert.equal(credited.balance_mxn, "2.500000");

  const debit = await call(`/v1/admin/accounts/${session.id}/adjust`, {
    method: "POST", body: JSON.stringify({ amount_mxn: "-1.250000" }),
  });
  assert.equal(debit.status, 201);
  assert.equal(((await debit.json()) as { balance_micros: string }).balance_micros, "1250000");

  const tooMuch = await call(`/v1/admin/accounts/${session.id}/adjust`, {
    method: "POST", body: JSON.stringify({ amount_micros: "-999999999" }),
  });
  assert.equal(tooMuch.status, 422);
  const snapshot = await session.snapshot();
  assert.equal(snapshot.balance_mxn, "1.250000");

  // The ledger shows both adjustments as ADMIN_ADJUST, append-only.
  const ledger = await call(`/v1/admin/ledger?account=${session.id}&type=ADMIN_ADJUST`);
  const rows = await ledger.json() as { data: { type: string; amount_micros: string }[]; total: number };
  assert.equal(rows.total, 2);
  assert.ok(rows.data.every((row) => row.type === "ADMIN_ADJUST"));
});

test("voucher create stores only the hash, pause blocks redemption, reactivate works", async () => {
  const made = await call("/v1/admin/vouchers", {
    method: "POST",
    body: JSON.stringify({ amount_mxn: "20.000000", campaign: "admin-test", max_redemptions: 2, days: 7 }),
  });
  assert.equal(made.status, 201);
  const madeBody = await made.json() as { codes: string[] };
  assert.match(madeBody.codes[0]!, /^RFL-/);

  const list = await call("/v1/admin/vouchers?search=admin-test");
  const listed = await list.json() as { data: { id: string; code_hash: string; status: string }[]; total: number };
  assert.equal(listed.total, 1);
  const voucher = listed.data[0]!;
  assert.equal(voucher.id, voucher.code_hash);
  assert.equal(voucher.code_hash.includes(madeBody.codes[0]!), false);

  const paused = await call(`/v1/admin/vouchers/${voucher.id}`, {
    method: "PATCH", body: JSON.stringify({ status: "paused" }),
  });
  assert.equal(((await paused.json()) as { status: string }).status, "paused");

  const redeemPaused = await fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: madeBody.codes[0] }),
  });
  assert.equal(redeemPaused.status, 403);

  const resumed = await call(`/v1/admin/vouchers/${voucher.id}`, {
    method: "PATCH", body: JSON.stringify({ paused: false, campaign: "admin-live" }),
  });
  const resumedBody = await resumed.json() as { status: string; campaign: string };
  assert.equal(resumedBody.status, "active");
  assert.equal(resumedBody.campaign, "admin-live");

  const redeem = await fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: madeBody.codes[0] }),
  });
  assert.equal(redeem.status, 201);
});

test("voucher reset lets a burned code redeem again from the same network", async () => {
  const made = await call("/v1/admin/vouchers", {
    method: "POST",
    body: JSON.stringify({ amount_mxn: "10.000000", campaign: "admin-reset", max_redemptions: 1, days: 7 }),
  });
  assert.equal(made.status, 201);
  const code = ((await made.json()) as { codes: string[] }).codes[0]!;
  const redeem = (c: string) => fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: c }),
  });

  assert.equal((await redeem(code)).status, 201);
  assert.equal((await redeem(code)).status, 410); // burned: exhausted

  const listed = await (await call("/v1/admin/vouchers?search=admin-reset")).json() as
    { data: { id: string; redemptions: number; status: string }[] };
  const voucher = listed.data[0]!;
  assert.equal(voucher.redemptions, 1);

  const reset = await call(`/v1/admin/vouchers/${voucher.id}/reset`, { method: "POST" });
  assert.equal(reset.status, 200);
  const resetBody = await reset.json() as { redemptions: number; status: string; cleared_redemptions: number };
  assert.equal(resetBody.redemptions, 0);
  assert.equal(resetBody.status, "active");
  assert.equal(resetBody.cleared_redemptions, 1);

  // Same fixture IP: the per-network record was cleared, so it redeems instead of 409/410.
  assert.equal((await redeem(code)).status, 201);

  // Gift vouchers are refused: the amount already left the sender's balance.
  const session = await env.session();
  await env.seed(session.id, 10_000_000n);
  const giftCode = "CLBE" + randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase();
  const issued = await env.store.issueGiftVoucher(session.id, {
    giftId: randomUUID(), code: giftCode, amount: 5_000_000n,
    recipientEmail: "gift-reset@example.com", expiresAt: new Date(Date.now() + 7 * 86_400_000),
  });
  assert.equal(issued.ok, true);
  const giftHash = createHash("sha256").update(giftCode).digest("hex");
  const giftReset = await call(`/v1/admin/vouchers/${giftHash}/reset`, { method: "POST" });
  assert.equal(giftReset.status, 409);
  assert.equal(((await giftReset.json()) as { error: { code: string } }).error.code, "voucher_is_gift");
});

test("charges filter by status and Fund My Tokens type; config reports gateway state", async () => {
  const session = await env.session();
  const fund = await fetch(env.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { ...session.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "qr", amount_mxn: 10, handle: session.handle }),
  });
  assert.equal(fund.status, 201);

  const funds = await call("/v1/admin/charges?type=FUND_MY_TOKENS&status=PENDING");
  const rows = await funds.json() as { data: { kind: string; type: string }[]; total: number };
  assert.ok(rows.total >= 1);
  assert.ok(rows.data.every((row) => row.kind === "FUND_MY_TOKENS" && row.type === "FUND_MY_TOKENS"));

  const configRes = await call("/v1/admin/config");
  const config = await configRes.json() as { health: string; model: string; allow_test_cent: boolean; min_chat_reserve_mxn: string };
  assert.equal(config.health, "ok");
  assert.equal(config.model, "qwen3.6-35b-a3b");
  assert.equal(typeof config.allow_test_cent, "boolean");
  assert.equal(config.min_chat_reserve_mxn, "0.100000");

  const warmup = await call("/v1/admin/config/warmup", { method: "POST" });
  assert.equal(warmup.status, 202);
});

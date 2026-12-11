import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { after, before, test } from "node:test";
import { newVoucherCode } from "../src/domain/voucher.js";
import type { GpuStatus } from "../src/domain/gpu-status.js";
import { fixture } from "./fixture.js";

let env: Awaited<ReturnType<typeof fixture>>;
let gpu: GpuStatus["state"] = "ready";
before(async () => {
  env = await fixture(false, undefined, undefined, {
    priorityCampaigns: ["jurado-ea"],
    trial: { maxInflight: 1, ratePerMinute: 50, maxCompletionTokens: 256, wakesGpu: false },
    gpuStatus: async () => ({ state: gpu, since: null, normal_seconds: 150, checked_at: new Date().toISOString() }),
    earlyAccessPerIpDaily: 50,
  });
  env.store.promo = { ...env.store.promo, priorityCampaigns: ["jurado-ea"] };
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'early:%'");
});
after(async () => { await env.close(); });

const ip = () => `198.18.${randomInt(0, 255)}.${randomInt(1, 255)}`;
const phone = () => "55" + String(randomInt(10_000_000, 99_999_999));
type Err = { error: { code: string } };

async function voucher(campaign = "linkedin-ea", accessHours?: number, amount = 20_000_000n) {
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign, amount, maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000),
    ...(accessHours !== undefined ? { accessHours } : {}),
  });
  return code.display;
}
async function redeem(code: string, cookie?: string) {
  return fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip(), ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify({ code }),
  });
}
const deviceCookie = (response: Response) => /c402d=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0];
function chat(key: string, body: Record<string, unknown> = {}) {
  return fetch(env.url + "/v1/chat/completions", {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "hola" }], ...body }),
  });
}
async function startCodi(body: Record<string, unknown>, key?: string, cookie?: string) {
  return fetch(env.url + "/v1/early-access/codi", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip(), ...(key ? { Authorization: "Bearer " + key } : {}),
      ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
  });
}
async function status(key?: string, cookie?: string) {
  const response = await fetch(env.url + "/v1/early-access/status", {
    headers: { ...(key ? { Authorization: "Bearer " + key } : {}), ...(cookie ? { Cookie: cookie } : {}) },
  });
  return await response.json() as {
    codi_open: boolean; bonus_mxn: string; slots_taken: Record<"voucher" | "qr" | "push", boolean>;
    account: null | { method: string | null; expires_at: string | null; expired: boolean; balance_mxn: string;
      bonus_mxn: string | null; charge: { status: string; method: string } | null };
  };
}

test("a LinkedIn voucher gives 24 h of access from redemption, then the model says the trial ended", async () => {
  const response = await redeem(await voucher());
  assert.equal(response.status, 201);
  const body = await response.json() as { api_key: string; expires_at: string };
  const hours = (Date.parse(body.expires_at) - Date.now()) / 3_600_000;
  assert.ok(hours > 23.9 && hours <= 24, "expires 24 h after redemption");
  assert.equal((await status(body.api_key)).account?.method, "voucher");

  const ok = await chat(body.api_key, { max_tokens: 1000 });
  assert.equal(ok.status, 200);
  assert.equal(env.state.upstreamBody.max_tokens, 256, "trial output tokens are capped");

  await env.store.pool.query("UPDATE accounts SET access_expires_at = now() - interval '1 minute' WHERE id = $1",
    [await env.store.authenticate(body.api_key)]);
  // A fresh process would read it at once; this one caches the trial for 30 s, so check through the store.
  const info = await env.store.trialInfo((await env.store.authenticate(body.api_key))!);
  assert.ok(info?.expiresAt && info.expiresAt.getTime() < Date.now());
  assert.equal((await status(body.api_key)).account?.expired, true);
});

test("an expired trial account gets 403 trial_expired", async () => {
  const response = await redeem(await voucher("linkedin-ea", 0));
  const { api_key: key } = await response.json() as { api_key: string };
  const id = (await env.store.authenticate(key))!;
  await env.store.pool.query("UPDATE accounts SET access_expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
  const blocked = await chat(key);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json() as Err).error.code, "trial_expired");
});

test("with the GPU asleep a trial account does not wake it", async () => {
  const { api_key: key } = await (await redeem(await voucher())).json() as { api_key: string };
  gpu = "off";
  try {
    const calls = env.state.calls;
    const paused = await chat(key);
    assert.equal(paused.status, 503);
    assert.equal((await paused.json() as Err).error.code, "gpu_paused");
    assert.equal(env.state.calls, calls, "no upstream call");
    const warm = await fetch(env.url + "/v1/warmup", { method: "POST", headers: { Authorization: "Bearer " + key } });
    assert.equal((await warm.json() as { needs_balance?: boolean }).needs_balance, true);
  } finally {
    gpu = "ready";
  }
});

// After the GPU-asleep test on purpose: a judge (non-trial) redeem wakes/probes the GPU and
// leaves warmupStatus ready, which would hide the needs_balance signal that test asserts.
test("judge vouchers and access_hours 0 never expire", async () => {
  const judge = await (await redeem(await voucher("jurado-ea"))).json() as { expires_at: string | null };
  assert.equal(judge.expires_at, null);
  const forever = await (await redeem(await voucher("linkedin-ea", 0))).json() as { expires_at: string | null };
  assert.equal(forever.expires_at, null);
});

test("a trial account runs one request at a time", async () => {
  const { api_key: key } = await (await redeem(await voucher())).json() as { api_key: string };
  let open!: () => void;
  env.state.gate = new Promise((resolve) => { open = resolve; });
  try {
    const first = chat(key);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const second = await chat(key);
    assert.equal(second.status, 429);
    assert.equal((await second.json() as Err).error.code, "trial_busy");
    open();
    assert.equal((await first).status, 200);
  } finally {
    open();
    env.state.gate = undefined;
  }
});

test("the promo budget stops new trial vouchers", async () => {
  const saved = env.store.promo;
  env.store.promo = { ...saved, budgetDayMicros: 0n };
  try {
    const response = await redeem(await voucher());
    assert.equal(response.status, 503);
    assert.equal((await response.json() as Err).error.code, "promo_sold_out");
    // Judges are outside the budget.
    assert.equal((await redeem(await voucher("jurado-ea"))).status, 201);
  } finally {
    env.store.promo = saved;
  }
});

test("paying $0.01 by QR gives a $20 trial that lasts 24 h; the card shows as redeemed", async () => {
  const start = await startCodi({ method: "qr", phone_mx: phone() });
  assert.equal(start.status, 201);
  const { api_key: key, charge } = await start.json() as { api_key: string; charge: { id: string; amount_mxn: string; method: "qr" } };
  assert.equal(charge.amount_mxn, "0.010000");
  assert.equal((await status(key)).account?.charge?.status, "PENDING");

  const paid = await env.postWebhook(JSON.stringify(await env.makeCharge(charge as never)));
  assert.equal(paid.status, 200);
  const state = await status(key);
  assert.equal(state.account?.method, "qr");
  assert.equal(state.account?.bonus_mxn, "20.000000");
  assert.equal(state.account?.balance_mxn, "20.010000");
  assert.ok(state.account?.expires_at);
  assert.equal((await chat(key)).status, 200);

  const again = await startCodi({ method: "qr", phone_mx: phone() }, key);
  assert.equal(again.status, 409);
});

test("one bonus per phone: the second push to the same number is refused", async () => {
  const number = phone();
  const first = await startCodi({ method: "push", phone_mx: number });
  assert.equal(first.status, 201);
  const { charge } = await first.json() as { charge: never };
  assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(charge)))).status, 200);
  const second = await startCodi({ method: "push", phone_mx: number });
  assert.equal(second.status, 409);
  assert.equal((await second.json() as Err).error.code, "promo_phone_used");
});

test("when the day's quota runs out the payment keeps its cent but gets no bonus", async () => {
  const start = await startCodi({ method: "qr", phone_mx: phone() });
  const { api_key: key, charge } = await start.json() as { api_key: string; charge: never };
  const saved = env.store.promo;
  env.store.promo = { ...saved, earlyAccess: { ...saved.earlyAccess, daily: 0 } };
  try {
    assert.equal((await status()).codi_open, false);
    assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(charge)))).status, 200);
    const state = await status(key);
    assert.equal(state.account?.method, null);
    assert.equal(state.account?.bonus_mxn, "0.000000");
    assert.equal(state.account?.balance_mxn, "0.010000");
    const closed = await startCodi({ method: "qr", phone_mx: phone() });
    assert.equal(closed.status, 503);
  } finally {
    env.store.promo = saved;
  }
});

test("a real top-up of $10 or more turns a trial into a normal account", async () => {
  const { api_key: key } = await (await redeem(await voucher())).json() as { api_key: string };
  const headers = { Authorization: "Bearer " + key };
  const charge = await env.postCharge(headers);
  assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(charge)))).status, 200);
  const id = (await env.store.authenticate(key))!;
  assert.equal((await env.store.trialInfo(id))?.expiresAt, null);
});

test("the QR also asks for the phone, and a phone that got the bonus by push cannot get it again by QR", async () => {
  assert.equal((await startCodi({ method: "qr" })).status, 400);
  const number = phone();
  const first = await startCodi({ method: "push", phone_mx: number });
  const { charge } = await first.json() as { charge: never };
  assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(charge)))).status, 200);
  const byQr = await startCodi({ method: "qr", phone_mx: number });
  assert.equal(byQr.status, 409);
  assert.equal((await byQr.json() as Err).error.code, "promo_phone_used");
});

test("device cookie: one trial per browser even after its saved key is gone", async () => {
  const first = await redeem(await voucher());
  assert.equal(first.status, 201);
  const cookie = deviceCookie(first);
  assert.ok(cookie, "trial voucher sets the device cookie");
  // Without the key, the cookie alone still shows the card as redeemed.
  assert.equal((await status(undefined, cookie)).account?.method, "voucher");
  const second = await redeem(await voucher(), cookie);
  assert.equal(second.status, 409);
  assert.equal((await second.json() as Err).error.code, "promo_already_redeemed");
  const codi = await startCodi({ method: "qr", phone_mx: phone() }, undefined, cookie);
  assert.equal(codi.status, 409);
  // A forged cookie is ignored, and judges' codes are never blocked.
  assert.equal((await redeem(await voucher(), cookie.replace(/.$/, (ch) => (ch === "0" ? "1" : "0")))).status, 201);
  assert.equal((await redeem(await voucher("jurado-ea"), cookie)).status, 201);
});

test("device cookie from a paid $0.01 QR blocks a later voucher on that browser", async () => {
  const start = await startCodi({ method: "qr", phone_mx: phone() });
  const cookie = deviceCookie(start);
  assert.ok(cookie);
  const { charge } = await start.json() as { charge: never };
  // Before the payment lands the browser may still retry (new QR); afterwards it is done.
  assert.equal((await startCodi({ method: "qr", phone_mx: phone() }, undefined, cookie)).status, 201);
  assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(charge)))).status, 200);
  assert.equal((await redeem(await voucher(), cookie)).status, 409);
});

test("EARLY_ACCESS_SLOTS=1: one redemption per card in total; then the card is gone for everyone", async () => {
  const saved = env.store.promo;
  await env.store.pool.query("DELETE FROM early_access_slots");
  env.store.promo = { ...saved, slotsPerMethod: 1 };
  try {
    assert.deepEqual((await status()).slots_taken, { voucher: false, qr: false, push: false });
    assert.equal((await redeem(await voucher())).status, 201);
    const late = await redeem(await voucher());
    assert.equal(late.status, 410);
    assert.equal((await late.json() as Err).error.code, "promo_slot_taken");
    // Judges still get in.
    assert.equal((await redeem(await voucher("jurado-ea"))).status, 201);

    // Two people start a QR; the first payment takes the card, the second keeps its cent without bonus.
    const a = await (await startCodi({ method: "qr", phone_mx: phone() })).json() as { api_key: string; charge: never };
    const b = await (await startCodi({ method: "qr", phone_mx: phone() })).json() as { api_key: string; charge: never };
    assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(a.charge)))).status, 200);
    assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(b.charge)))).status, 200);
    assert.equal((await status(a.api_key)).account?.method, "qr");
    assert.equal((await status(b.api_key)).account?.method, null);
    const closed = await startCodi({ method: "qr", phone_mx: phone() });
    assert.equal(closed.status, 410);

    const push = await (await startCodi({ method: "push", phone_mx: phone() })).json() as { charge: never };
    assert.equal((await env.postWebhook(JSON.stringify(await env.makeCharge(push.charge)))).status, 200);
    assert.deepEqual((await status()).slots_taken, { voucher: true, qr: true, push: true });
  } finally {
    env.store.promo = saved;
    await env.store.pool.query("DELETE FROM early_access_slots");
  }
});

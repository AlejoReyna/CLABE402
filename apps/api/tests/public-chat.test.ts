import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { newVoucherCode } from "../src/domain/voucher.js";
import { chatCatalog, chatPresentation } from "../src/domain/chat-catalog.js";
import { catalog } from "../src/domain/catalog.js";
import { fixture } from "./fixture.js";

// Public chat in "modo exploración": the page and its read-only settings are open under INVITE_REQUIRED=1, every
// route that spends, charges or reads an account still needs a valid key, and the chat's model (Gemma 4) is served
// exactly as shown. Needs TEST_DATABASE_URL and the chat build (pnpm --filter chat build).

const GEMMA = "gemma-4-26b";
const GEMMA_UPSTREAM = "nvidia/Gemma-4-26B-A4B-NVFP4";
const NANO = "qwen3-1.7b";
const NANO_UPSTREAM = "Qwen/Qwen3-1.7B";
const gemma = {
  id: GEMMA, label: "Mini · Gemma 4 26B", upstream: GEMMA_UPSTREAM, inputUsd: "0.20", outputUsd: "0.60", maxContext: 65_536,
  runtime: { hosting: "dedicated" as const, provider: "Google Cloud Run", gpu: "NVIDIA RTX PRO 6000 (½) 48 GB", region: "us-central1" },
};
const nano = {
  id: NANO, label: "Nano · Qwen3 1.7B", upstream: NANO_UPSTREAM, inputUsd: "0.08", outputUsd: "0.24", maxContext: 16_384,
  runtime: { hosting: "dedicated" as const, provider: "Google Cloud Run", gpu: "NVIDIA RTX PRO 6000 (½) 48 GB", region: "us-central1" },
};

let env: Awaited<ReturnType<typeof fixture>>;
before(async () => {
  env = await fixture(false, undefined, undefined, {
    inviteRequired: true,
    extraModels: [gemma],
    chatModels: { visible: [GEMMA], default: GEMMA },
    // The production trial policy: trial accounts never wake the gateway's own GPU.
    trial: { maxInflight: 1, ratePerMinute: 50, maxCompletionTokens: 256, wakesGpu: false },
    gpuStatus: async () => ({ state: "off", since: null, normal_seconds: 150, checked_at: new Date().toISOString() }),
    earlyAccessPerIpDaily: 50,
  });
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'early:%' OR scope LIKE 'voucher:%'");
  // Slots are global in the shared test database; this suite is not about them (early-access.test.ts is), so its
  // own store does not cap them. Nothing is deleted.
  // The daily caps and budgets count every earlier run's grants in that database too; lift them for this store only.
  env.store.promo = { ...env.store.promo, slotsPerMethod: 0, budgetDayMicros: 10n ** 15n, budgetTotalMicros: 10n ** 15n,
    earlyAccess: { ...env.store.promo.earlyAccess, daily: 1_000_000 } };
});
after(async () => { await env.close(); });

const ip = () => `198.18.${randomInt(0, 255)}.${randomInt(1, 255)}`;
const phone = () => "55" + String(randomInt(10_000_000, 99_999_999));
type Err = { error: { code: string; message: string } };
const chatDist = fileURLToPath(new URL("../../chat/dist/", import.meta.url));

async function voucher(amount = 20_000_000n, campaign = "public-chat") {
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign, amount, maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000),
  });
  return code.display;
}
async function redeem(code: string, headers: Record<string, string> = {}) {
  return fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip(), ...headers },
    body: JSON.stringify({ code }),
  });
}
async function trialKey() {
  const response = await redeem(await voucher());
  assert.equal(response.status, 201);
  const body = await response.json() as { api_key: string; balance_mxn: string };
  return { ...body, cookie: /c402d=[^;]+/.exec(response.headers.get("set-cookie") ?? "")?.[0] ?? "" };
}
function chat(key: string | undefined, body: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return fetch(env.url + "/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip(), ...(key ? { Authorization: "Bearer " + key } : {}), ...headers },
    body: JSON.stringify({ model: GEMMA, messages: [{ role: "user", content: "hola" }], max_tokens: 64, ...body }),
  });
}
async function access(key: string) {
  return fetch(env.url + "/v1/account/access", { headers: { Authorization: "Bearer " + key } });
}

test("GET /chat/ is public without cookies: the page, its assets and its public settings, no redirect loop", async () => {
  const page = await fetch(env.url + "/chat/", { redirect: "manual" });
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /CLABE402 · Chat/);
  assert.doesNotMatch(html, /Acceso solo con voucher/);
  // The built page references its bundle; the gateway serves it under /chat/assets/ without a session.
  const assets = [...html.matchAll(/(?:src|href)="[^"]*?assets\/([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(assets.length >= 2, "the build references its JS and CSS");
  for (const file of assets) {
    const asset = await fetch(env.url + "/chat/assets/" + file);
    assert.equal(asset.status, 200, file);
    assert.equal(asset.headers.get("content-type")?.includes("html"), false, file);
  }
  assert.equal((await fetch(env.url + "/chat/logo.png")).status, 200);
  assert.equal((await fetch(env.url + "/chat/privacidad.html")).status, 200);
  // /chat answers one redirect to /chat/, and /chat/ answers 200: no loop.
  const bare = await fetch(env.url + "/chat", { redirect: "manual" });
  assert.equal(bare.status, 301);
  assert.equal(new URL(bare.headers.get("location")!, env.url).pathname, "/chat/");
  // The home page keeps working, and its "Explorar el chat" link points at the real route.
  assert.equal((await fetch(env.url + "/")).status, 200);
  const acceso = await readFile(fileURLToPath(new URL("../../ui/acceso.html", import.meta.url)), "utf8");
  assert.match(acceso, /<a id="explore-chat" href="\/chat\/"[^>]*>Explorar el chat<\/a>/);
  // Settings the public pages render with are open; nothing else under /v1 is.
  const config = await fetch(env.url + "/v1/public/config");
  assert.equal(config.status, 200);
  assert.equal(typeof (await config.json() as { cli_npx: boolean }).cli_npx, "boolean");
  assert.equal((await fetch(env.url + "/v1/public/chat-models")).status, 200);
  // A path that only looks like the chat is not opened by the rule.
  assert.equal((await fetch(env.url + "/chatx")).status, 401);
  assert.equal((await fetch(env.url + "/chat/admin")).status, 401);
});

test("the chat's catalog is only Gemma 4, from the gateway's own catalog: no upstream is asked", async () => {
  const probes = env.state.modelProbes;
  const calls = env.state.calls;
  const response = await fetch(env.url + "/v1/public/chat-models");
  const body = await response.json() as { default: string; data: Record<string, unknown>[] };
  assert.equal(body.default, GEMMA);
  assert.equal(body.data.length, 1);
  const [model] = body.data;
  assert.equal(model!.id, GEMMA);
  assert.equal(model!.name, "Gemma 4");
  assert.equal(model!.detail, "26B · A4B");
  assert.equal(model!.available, true);
  assert.equal(model!.tier, "on_demand");
  assert.equal(model!.context_length, 65_536);
  // No internal ids, keys or "Mini/Pro" labels reach the page.
  const raw = JSON.stringify(body);
  assert.doesNotMatch(raw, /nvidia\/|Qwen|Mini|Pro\b|apiKey|baseUrl|sk-/);
  assert.equal(env.state.modelProbes, probes, "no /v1/models probe to an upstream");
  assert.equal(env.state.calls, calls, "no inference");
});

test("without a key every route that spends, charges, starts a GPU or reads an account is refused", async () => {
  const before = { calls: env.state.calls, probes: env.state.modelProbes, pey: env.state.peyRequests.length };
  const routes: [string, string, unknown?][] = [
    ["POST", "/v1/chat/completions", { model: GEMMA, messages: [{ role: "user", content: "hola" }] }],
    ["POST", "/v1/responses", { model: GEMMA, input: "hola" }],
    ["POST", "/v1/messages", { model: GEMMA, max_tokens: 16, messages: [{ role: "user", content: "hola" }] }],
    ["POST", "/v1/charges/codi", { method: "qr", amount_mxn: 20 }],
    ["POST", "/v1/charges/codi", { method: "push", amount_mxn: 20, phone_mx: "5500000000" }],
    ["POST", "/v1/warmup"], ["GET", "/v1/gpu/status"], ["GET", "/v1/models"],
    ["GET", "/v1/account/balance"], ["GET", "/v1/account/access"], ["GET", "/v1/account/usage/today"],
    ["GET", "/v1/events"], ["GET", "/v1/chat/streams/abc"], ["POST", "/v1/demo/session"],
    ["POST", "/v1/gifts", {}], ["POST", "/v1/gifts/vouchers", {}], ["POST", "/v1/threads/notify", { title: "x" }],
    ["POST", "/v1/device/approve", { user_code: "BCDF-GHJK" }],
  ];
  // Whatever the page pretends (a forged state, a fake key in a cookie, a query flag), the gateway decides.
  const forged = { "X-Clabe402-Access": "active", Cookie: "c402=sk-refill-" + "A".repeat(43) + "; rfl.k=active" };
  for (const [method, path, body] of routes) {
    for (const headers of [{}, forged, { Authorization: "Bearer sk-refill-" + "Z".repeat(43) }] as Record<string, string>[]) {
      const response = await fetch(env.url + path + "?access=active&state=ACTIVE", {
        method, headers: { "Content-Type": "application/json", ...headers }, ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(response.status, 401, method + " " + path);
    }
  }
  // The admin API is not opened either (it has its own key; unconfigured here = 404).
  assert.equal((await fetch(env.url + "/v1/admin/accounts")).status, 404);
  assert.equal(env.state.calls, before.calls, "no inference reached the upstream");
  assert.equal(env.state.modelProbes, before.probes, "no upstream probe (no GPU start)");
  assert.equal(env.state.peyRequests.length, before.pey, "no CoDi request");
  // No account either: the only routes that create one without a key are /v1/demo/session (refused above) and the
  // voucher / $0.01 promotions, which need a real code or a real payment. (Counting rows would race the other
  // test files sharing this database.)
});

test("a valid voucher gives an active Gemma account; the request reaches Gemma itself, never another model", async () => {
  const { api_key: key, balance_mxn } = await trialKey();
  assert.equal(balance_mxn, "20.000000");
  const state = await (await access(key)).json() as { state: string; can_chat: boolean; can_topup: boolean; balance_mxn: string };
  assert.deepEqual([state.state, state.can_chat, state.can_topup, state.balance_mxn], ["active", true, true, "20.000000"]);
  // The trial lane would switch a trial account to the primary GPU's model; a chat model is served as asked.
  const response = await chat(key);
  assert.equal(response.status, 200, await response.clone().text());
  assert.equal(env.state.upstreamModels.at(-1), GEMMA_UPSTREAM);
  assert.equal((await response.json() as { model: string }).model, GEMMA);
  // A routing mode that would pick another model does not apply to the chat's model.
  await fetch(env.url + "/v1/account/routing", {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ routing_mode: "auto_saver" }),
  });
  assert.equal((await chat(key)).status, 200);
  assert.equal(env.state.upstreamModels.at(-1), GEMMA_UPSTREAM);
  // A prompt longer than Gemma's context is refused, not quietly handed to the primary model.
  const calls = env.state.calls;
  const long = await chat(key, { messages: [{ role: "user", content: "palabra ".repeat(40_000) }] });
  assert.equal(long.status, 400);
  assert.equal((await long.json() as Err).error.code, "context_length_exceeded");
  assert.equal(env.state.calls, calls);
});

test("Gemma unavailable or starting: an honest error and no charge", async () => {
  const { api_key: key } = await trialKey();
  const id = await env.store.authenticate(key);
  const before = (await env.store.snapshot(id!)).balance_mxn;
  env.state.upstreamStatus = 503;
  try {
    const response = await chat(key);
    assert.ok([502, 503].includes(response.status), String(response.status));
  } finally {
    env.state.upstreamStatus = undefined;
  }
  assert.equal((await env.store.snapshot(id!)).balance_mxn, before);
  // A model the chat would show but the catalog lacks: listed as unavailable, never routed elsewhere.
  const list = chatCatalog(catalog(19_770_000n, 1_200_000n), { visible: [GEMMA] }, 2048);
  assert.deepEqual(list.data, [{ id: GEMMA, available: false, default: true }]);
  const missing = await chat(key, { model: "gemma-9-missing" });
  assert.equal(missing.status, 404);
  assert.equal((await env.store.snapshot(id!)).balance_mxn, before);
});

test("chatPresentation names Gemma from its upstream id and keeps other labels", () => {
  assert.deepEqual(chatPresentation({ upstream: GEMMA_UPSTREAM, public: { id: GEMMA, label: "Mini · Gemma 4 26B" } }),
    { name: "Gemma 4", detail: "26B · A4B" });
  assert.deepEqual(chatPresentation({ upstream: NANO_UPSTREAM, public: { id: NANO, label: "Nano · Qwen3 1.7B" } }),
    { name: "Qwen3", detail: "1.7B" });
  assert.deepEqual(chatPresentation({ upstream: "Qwen/Qwen3.6-35B-A3B-FP8", public: { id: "qwen3.6-35b-a3b", label: "Qwen 3.6" } }),
    { name: "Qwen3", detail: "35B" });
});

test("dual mini chat catalog: both models visible, Gemma default, Nano served as asked", async () => {
  const dual = await fixture(false, undefined, undefined, {
    inviteRequired: true,
    extraModels: [gemma, nano],
    chatModels: { visible: [GEMMA, NANO], default: GEMMA },
    trial: { maxInflight: 1, ratePerMinute: 50, maxCompletionTokens: 256, wakesGpu: false },
    gpuStatus: async () => ({ state: "off", since: null, normal_seconds: 150, checked_at: new Date().toISOString() }),
    earlyAccessPerIpDaily: 50,
  });
  try {
  const list = await fetch(dual.url + "/v1/public/chat-models");
  const body = await list.json() as { default: string; data: Array<Record<string, unknown>> };
  assert.equal(body.default, GEMMA);
  assert.equal(body.data.length, 2);
  assert.deepEqual(body.data.map((m) => m.id), [GEMMA, NANO]);
  assert.equal(body.data[0]!.name, "Gemma 4");
  assert.equal(body.data[1]!.name, "Qwen3");
  assert.equal(body.data[1]!.detail, "1.7B");
  assert.equal(body.data[0]!.default, true);
  assert.equal(body.data[1]!.default, false);
  const raw = JSON.stringify(body);
  assert.doesNotMatch(raw, /Mini|Nano|nvidia\/|baseUrl/);

  const { api_key: key } = await (async () => {
    const code = newVoucherCode();
    await dual.store.createVouchers({
      codes: [code.normalized], campaign: "dual-chat-" + randomInt(1e9), amount: 20_000_000n, maxRedemptions: 1,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    const response = await fetch(dual.url + "/v1/vouchers/redeem", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() },
      body: JSON.stringify({ code: code.display }),
    });
    assert.equal(response.status, 201);
    return await response.json() as { api_key: string };
  })();

  const gemmaRes = await fetch(dual.url + "/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ model: GEMMA, messages: [{ role: "user", content: "hola" }], max_tokens: 64 }),
  });
  assert.equal(gemmaRes.status, 200);
  assert.equal(dual.state.upstreamModels.at(-1), GEMMA_UPSTREAM);

  const nanoRes = await fetch(dual.url + "/v1/chat/completions", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ model: NANO, messages: [{ role: "user", content: "hola nano" }], max_tokens: 64 }),
  });
  assert.equal(nanoRes.status, 200);
  assert.equal((await nanoRes.json() as { model: string }).model, NANO);
  assert.equal(dual.state.upstreamModels.at(-1), NANO_UPSTREAM);
  assert.equal(dual.state.upstreamModels.filter((m) => m === GEMMA_UPSTREAM).length, 1);
  } finally {
    await dual.close();
  }
});

test("voucher errors keep exploration and leak nothing about other winners", async () => {
  const unknown = await redeem("RFL-0000-0000-0000");
  assert.equal(unknown.status, 404);
  assert.equal((await unknown.json() as Err).error.code, "voucher_not_found");
  const code = await voucher();
  assert.equal((await redeem(code)).status, 201);
  const reused = await redeem(code);
  assert.equal(reused.status, 410);
  const body = await reused.json() as Err;
  assert.equal(body.error.code, "voucher_exhausted");
  assert.doesNotMatch(JSON.stringify(body), /sk-refill|guest-|handle|account/);
  // A paused campaign's voucher opens nothing either.
  const campaign = "public-chat-paused-" + randomInt(1e9);
  const paused = await voucher(20_000_000n, campaign);
  await env.store.pool.query("UPDATE vouchers SET status = 'paused' WHERE campaign = $1", [campaign]);
  const pausedResponse = await redeem(paused);
  assert.ok(pausedResponse.status >= 400 && pausedResponse.status < 500, String(pausedResponse.status));
});

test("two simultaneous redemptions of one voucher credit it once", async () => {
  const campaign = "public-chat-race-" + randomInt(1e9);
  const code = await voucher(20_000_000n, campaign);
  const results = await Promise.all([redeem(code), redeem(code), redeem(code)]);
  const ok = results.filter((r) => r.status === 201);
  assert.equal(ok.length, 1, results.map((r) => r.status).join(","));
  const { rows: [row] } = await env.store.pool.query<{ redemptions: number }>("SELECT redemptions FROM vouchers WHERE campaign = $1", [campaign]);
  assert.equal(row?.redemptions, 1);
});

test("a paused account's key and its old cookie open nothing; its device cookie keeps the trial used", async () => {
  const { api_key: key, cookie } = await trialKey();
  const id = await env.store.authenticate(key);
  assert.ok(id);
  await env.store.pool.query("UPDATE accounts SET status = 'paused' WHERE id = $1", [id]);
  // A fresh key value (never cached by the gate) with the account paused.
  assert.equal((await access(key)).status, 401);
  assert.equal((await chat(key)).status, 401);
  assert.equal((await fetch(env.url + "/v1/account/balance", { headers: { Authorization: "Bearer " + key } })).status, 401);
  // The gate cookie it may still hold from before the cutoff: refused on /v1 and on private pages.
  const gateCookie = "c402=" + key;
  assert.equal((await fetch(env.url + "/v1/account/access", { headers: { Cookie: gateCookie } })).status, 401);
  assert.equal((await fetch(env.url + "/pay/abc", { headers: { Cookie: gateCookie } })).status, 401);
  // The chat page itself stays open for that browser: it explores.
  assert.equal((await fetch(env.url + "/chat/", { headers: { Cookie: gateCookie + "; " + cookie } })).status, 200);
  // Promo eligibility is not reset: the device cookie still says this browser used its trial…
  const status = await (await fetch(env.url + "/v1/early-access/status", { headers: { Cookie: cookie } })).json() as {
    account: { method: string; authorized: boolean; balance_mxn: string; charge: unknown } | null;
  };
  assert.equal(status.account?.method, "voucher");
  // …but it is not a session: the paused account's balance is not shown.
  assert.equal(status.account?.authorized, false);
  assert.equal(status.account?.balance_mxn, "0.00");
  assert.equal(status.account?.charge, null);
  const again = await redeem(await voucher(), { Cookie: cookie });
  assert.equal(again.status, 409);
  assert.equal((await again.json() as Err).error.code, "promo_already_redeemed");
});

test("one key cannot read another account's stream or balance", async () => {
  const a = await trialKey();
  const b = await trialKey();
  const streamed = await chat(a.api_key, { stream: true }, { "X-Clabe402-Events": "1" });
  const streamId = streamed.headers.get("X-Clabe402-Stream-Id");
  await streamed.text();
  if (streamId) {
    const other = await fetch(env.url + "/v1/chat/streams/" + streamId, { headers: { Authorization: "Bearer " + b.api_key } });
    assert.equal(other.status, 404);
  }
  const mine = await (await fetch(env.url + "/v1/account/balance", { headers: { Authorization: "Bearer " + b.api_key } })).json() as { handle: string };
  const theirs = await (await fetch(env.url + "/v1/account/balance", { headers: { Authorization: "Bearer " + a.api_key } })).json() as { handle: string };
  assert.notEqual(mine.handle, theirs.handle);
});

for (const method of ["qr", "push"] as const) {
  test(`a $0.01 ${method} access: pending opens nothing; once the webhook credits it, the chat is active`, async () => {
    const started = await fetch(env.url + "/v1/early-access/codi", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() },
      body: JSON.stringify({ method, phone_mx: phone() }),
    });
    assert.equal(started.status, 201, "the public $0.01 promotion still works");
    const { api_key: key, charge } = await started.json() as { api_key: string; charge: never };
    const pending = await (await access(key)).json() as { state: string; can_chat: boolean; can_topup: boolean };
    assert.deepEqual([pending.state, pending.can_chat, pending.can_topup], ["pending", false, false]);
    const calls = env.state.calls;
    const pey = env.state.peyRequests.length;
    const refused = await chat(key);
    assert.equal(refused.status, 403);
    assert.equal((await refused.json() as Err).error.code, "access_pending");
    const topup = await fetch(env.url + "/v1/charges/codi", {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ method: "qr", amount_mxn: 20 }),
    });
    assert.equal(topup.status, 403, "no ordinary top-up while the $0.01 payment is pending");
    assert.equal(env.state.calls, calls);
    assert.equal(env.state.peyRequests.length, pey);
    // The signed webhook credits the bonus once, even when Pey repeats it.
    const payment = JSON.stringify(await env.makeCharge(charge));
    for (let i = 0; i < 2; i++) assert.equal((await env.postWebhook(payment)).status, 200);
    const active = await (await access(key)).json() as { state: string; balance_mxn: string; trial: { method: string } };
    assert.equal(active.state, "active");
    assert.equal(active.trial.method, method);
    assert.equal(active.balance_mxn, "20.010000");
    const response = await chat(key);
    assert.equal(response.status, 200);
    assert.equal(env.state.upstreamModels.at(-1), GEMMA_UPSTREAM);
    // An active account tops up normally.
    const charged = await fetch(env.url + "/v1/charges/codi", {
      method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ method: "qr", amount_mxn: 20 }),
    });
    assert.equal(charged.status, 201);
  });
}

test("an authorized account with no balance keeps its session and can top up", async () => {
  const code = newVoucherCode();
  await env.store.createVouchers({ codes: [code.normalized], campaign: "public-chat-empty", amount: 10_000n, maxRedemptions: 1,
    expiresAt: new Date(Date.now() + 86_400_000) });
  const response = await redeem(code.display);
  assert.equal(response.status, 201);
  const { api_key: key } = await response.json() as { api_key: string };
  const state = await (await access(key)).json() as { state: string; can_chat: boolean; can_topup: boolean };
  assert.deepEqual([state.state, state.can_chat, state.can_topup], ["insufficient_balance", false, true]);
  const charged = await fetch(env.url + "/v1/charges/codi", {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "qr", amount_mxn: 20 }),
  });
  assert.equal(charged.status, 201);
});

test("an expired trial reports expired: no chat, and the recovery the gateway allows (a $10+ top-up)", async () => {
  const { api_key: key } = await trialKey();
  const id = await env.store.authenticate(key);
  // Expire it before the gateway first reads its trial info (cached 30 s per account).
  await env.store.pool.query("UPDATE accounts SET access_expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
  const state = await (await access(key)).json() as { state: string; can_chat: boolean; can_topup: boolean };
  assert.deepEqual([state.state, state.can_chat, state.can_topup], ["expired", false, true]);
  const calls = env.state.calls;
  const refused = await chat(key);
  assert.ok(refused.status >= 400, String(refused.status));
  assert.equal(env.state.calls, calls, "an expired trial does not reach the model");
});

test("the chat build ships no secrets", async () => {
  const html = await readFile(chatDist + "index.html", "utf8");
  const scripts = [...html.matchAll(/assets\/([^"]+\.js)/g)].map((m) => m[1]!);
  for (const file of scripts) {
    const code = await readFile(chatDist + "assets/" + file, "utf8");
    assert.doesNotMatch(code, /sk-refill-[\w-]{43}|PEY_API_KEY|whsec_|UPSTREAM_LLM_API_KEY/, file);
  }
});

test("an on-demand model's cold start fits: its timeout, and a hold that outlives it so the answer is still billed", async () => {
  const { randomUUID } = await import("node:crypto");
  const { api_key: key } = await trialKey();
  const id = (await env.store.authenticate(key))!;
  const hold = randomUUID();
  assert.equal(await env.store.reserve(hold, id, 1_000n), null);
  const { rows: [row] } = await env.store.pool.query<{ seconds: number }>(
    "SELECT extract(epoch FROM expires_at - now())::int AS seconds FROM reservations WHERE id = $1", [hold]);
  // UPSTREAM_EXTRA_TIMEOUT_MS is capped at 900 s (15 min); the hold must still exist when such a request settles.
  assert.ok(row!.seconds > 900, String(row!.seconds));
  await env.store.release(hold, id);
});

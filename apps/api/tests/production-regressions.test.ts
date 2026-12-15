import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { ChatGateway } from "../src/application/chat.js";
import { createChatInput, maxCompletionTokensSetting } from "../src/domain/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { money, quote } from "../src/domain/money.js";
import type { ChatRequest, UsageLedger } from "../src/ports/services.js";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 12_000 };
const fx = 19_770_000n;
const markup = 1_200_000n;
const primaryModel = catalog(fx, markup)[0]!;
const input = { model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "Hola" }] } satisfies ChatRequest;

test("signed Push and QR webhooks accept null metadata and credit each payment once", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  for (const method of ["push", "qr"] as const) {
    const charge = await f.postCharge(user.headers, method);
    const event = await f.makeCharge(charge);
    const payload = { ...event, codiQrId: event.codiQrId ?? null, metadata: null, concept: null, numRef: null };
    if (method === "qr") {
      const missingQr = await f.postWebhook(JSON.stringify({ ...payload, codiQrId: null }));
      assert.equal(missingQr.status, 400);
      assert.equal((await user.snapshot()).balance_mxn, "20.000000");
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      assert.equal((await f.postWebhook(JSON.stringify(payload))).status, 200);
    }
  }
  const account = await user.snapshot();
  assert.equal(account.balance_mxn, "40.000000");
  assert.equal(account.recent.length, 2);
});

test("fund checkout throttles one IP while a second IP can still create a charge", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const ipA = "192.0.2." + (Math.floor(Math.random() * 253) + 1);
  const buy = (forwardedFor: string) => fetch(f.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": forwardedFor },
    body: JSON.stringify({ handle: user.handle, method: "qr", amount_mxn: 20 }),
  });
  for (let attempt = 0; attempt < 10; attempt++) {
    assert.equal((await buy(`invalid, ${ipA} , 203.0.113.10`)).status, 201);
  }
  assert.equal((await buy(ipA)).status, 429);
  assert.equal((await buy("2001:db8::20")).status, 201);
  const scope = "fund:ip:" + createHash("sha256").update(ipA).digest("hex").slice(0, 16);
  const { rows } = await f.store.pool.query("SELECT hits FROM rate_limits WHERE scope = $1 AND bucket = $2",
    [scope, Math.floor(now / 60_000)]);
  assert.deepEqual(rows, [{ hits: 10 }]);
});

test("settlement debits available credit and records the uncovered amount", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 100_000n);
  const id = randomUUID();
  assert.equal(await f.store.reserve(id, user.id, 100_000n), null);
  const warn = t.mock.method(console, "warn", () => undefined);
  await f.store.settle(id, user.id, primaryModel.public.id, { prompt_tokens: 1, completion_tokens: 2000 }, 200_000n, 100n);
  const { rows } = await f.store.pool.query(`
    SELECT amount_micros, balance_after_micros, metadata_json->>'deficit_micro_mxn' AS deficit
    FROM ledger_entries WHERE idempotency_key = $1`, ["usage:" + id]);
  assert.deepEqual(rows, [{ amount_micros: "-100000", balance_after_micros: "0", deficit: "100000" }]);
  assert.equal((await user.snapshot()).balance_mxn, money(0n));
  assert.deepEqual(warn.mock.calls[0]?.arguments, [{
    event: "usage_credit_deficit", request_id: id, model: primaryModel.public.id, deficit_micro_mxn: "100000",
  }]);
});

test("canceling a stream aborts upstream and settles the delivered characters", { timeout: 5000 }, async (t) => {
  const release = t.mock.fn(async () => undefined);
  const settlement = Promise.withResolvers<Parameters<UsageLedger["settle"]>>();
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release,
    settle: async (...args) => { settlement.resolve(args); },
  };
  let upstreamSignal: AbortSignal | undefined;
  const gateway = new ChatGateway(ledger, {
    async complete(_request, _model, _tokens, signal) {
      assert.ok(signal);
      upstreamSignal = signal;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          signal.addEventListener("abort", () => controller.error(signal.reason), { once: true });
          controller.enqueue(new TextEncoder().encode(
            'data: {"choices":[{"delta":{"content":"Hola","reasoning_content":"razón","tool_calls":[{"function":{"arguments":"{}"}}]}}]}\n\n'));
        },
      });
      return new Response(body, { headers: { "Content-Type": "text/event-stream" } });
    },
  }, async () => null, fx, markup);
  const request = { ...input, stream: true };
  const response = await gateway.run("account", primaryModel, request);
  const reader = response.body!.getReader();
  const first = await reader.read();
  assert.match(new TextDecoder().decode(first.value), /Hola/);
  await reader.cancel();
  assert.equal(upstreamSignal?.aborted, true);
  const prompt_tokens = Buffer.byteLength(JSON.stringify(request)) + 256;
  const completion_tokens = Math.ceil("Holarazón{}".length / 3);
  const [, account, model, usage, cost] = await settlement.promise;
  assert.equal(account, "account");
  assert.equal(model, "qwen3.6-35b-a3b");
  assert.deepEqual(usage, { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens });
  assert.equal(cost, quote(primaryModel.price, prompt_tokens, completion_tokens, fx, markup).mxn);
  assert.equal(release.mock.callCount(), 0);
});

test("auto_saver retries secondary model's 404 and 429 with primary model and bills its rate", integration, async (t) => {
  const f = await fixture(true);
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 2_000_000n);
  await f.store.updateRouting(user.id, "auto_saver");
  const cost = quote(primaryModel.price, 220, 100, fx, markup).mxn;
  for (const status of [404, 429]) {
    f.state.secondaryStatus = status;
    const result = await user.client.chat.completions.create({
      ...input, messages: [{ role: "user", content: "Diseña la arquitectura de este sistema." }],
    });
    assert.equal(result.model, "qwen3.6-35b-a3b");
  }
  assert.deepEqual(f.state.upstreamModels, [
    "Qwen/Qwen3.6-35B-A3B-Pro", "Qwen/Qwen3.6-35B-A3B-FP8",
    "Qwen/Qwen3.6-35B-A3B-Pro", "Qwen/Qwen3.6-35B-A3B-FP8",
  ]);
  assert.equal((await user.snapshot()).balance_mxn, money(2_000_000n - cost * 2n));
  const { rows } = await f.store.pool.query("SELECT model_id, cost_mxn_micros FROM usage_logs WHERE account_id = $1", [user.id]);
  assert.deepEqual(rows, Array.from({ length: 2 }, () => ({ model_id: "qwen3.6-35b-a3b", cost_mxn_micros: String(cost) })));
});

test("completion cap defaults to 16K, honors lower settings and rejects settings above 16K", () => {
  assert.equal(maxCompletionTokensSetting.parse(undefined), 16_384);
  assert.equal(maxCompletionTokensSetting.safeParse("16385").success, false);
  assert.equal(createChatInput().safeParse({ ...input, max_tokens: 16_384 }).success, true);
  assert.equal(createChatInput().safeParse({ ...input, max_tokens: 16_385 }).success, false);
  assert.equal(createChatInput(512).safeParse({ ...input, max_completion_tokens: 513 }).success, false);
});

test("a 0.01 MXN CoDi top-up is accepted, credited and pays for one short answer", integration, async (t) => {
  const f = await fixture(false, undefined, 10_000n);
  t.after(f.close);
  const user = await f.session();
  assert.deepEqual(await (await fetch(f.url + "/v1/public/config")).json(), {
    allow_test_cent: true, cli_npx: false, email_login: false,
    promo_topup_pricing: false, topup_daily_limit_mxn: null, welcome_mxn: 0,
  });
  const response = await fetch(f.url + "/v1/charges/codi", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "qr", amount_mxn: 0.01 }),
  });
  assert.equal(response.status, 201);
  const charge = await response.json() as Parameters<typeof f.makeCharge>[0];
  assert.equal(charge.amount_mxn, "0.010000");
  const event = await f.makeCharge(charge);
  assert.equal(event.amount, 0.01);
  assert.equal((await f.postWebhook(JSON.stringify(event))).status, 200);
  assert.equal((await user.snapshot()).balance_mxn, "0.010000");
  const fund = await fetch(f.url + "/v1/charges/codi/fund", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ handle: user.handle, method: "qr", amount_mxn: 0.01 }),
  });
  assert.equal(fund.status, 400);
  const chat = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, max_tokens: 64 }),
  });
  assert.notEqual(chat.status, 402);
  await chat.arrayBuffer();
});

test("0.01 MXN top-ups are rejected unless ALLOW_TEST_CENT is on", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  assert.deepEqual(await (await fetch(f.url + "/v1/public/config")).json(), {
    allow_test_cent: false, cli_npx: false, email_login: false,
    promo_topup_pricing: false, topup_daily_limit_mxn: null, welcome_mxn: 0,
  });
  const response = await fetch(f.url + "/v1/charges/codi", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ method: "qr", amount_mxn: 0.01 }),
  });
  assert.equal(response.status, 400);
});

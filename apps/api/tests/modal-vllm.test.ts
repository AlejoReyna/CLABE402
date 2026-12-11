import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { warmupSchema } from "@refillmx/shared";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import type { ChatRequest, UsageLedger } from "../src/ports/services.js";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 12_000 };
const fx = 19_770_000n;
const markup = 1_200_000n;

test("POST /v1/warmup needs an API key, and an account with no balance never wakes the GPU", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  assert.equal((await fetch(f.url + "/v1/warmup", { method: "POST" })).status, 401);
  const empty = await f.session();
  const response = await fetch(f.url + "/v1/warmup", { method: "POST", headers: empty.headers });
  assert.equal(response.status, 202);
  const body = await response.json() as { status: string; needs_balance?: boolean };
  assert.equal(body.status, "warming");
  assert.equal(body.needs_balance, true);
  await delay(100);
  assert.equal(f.state.modelProbes, 0, "an empty demo session (or a page load) does not start the GPU");
});

test("POST /v1/warmup returns 202, debounces for 30s and enforces per-IP rate limit", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  const other = await f.session();
  await f.seed(other.id, 1_000_000n);
  let now = Date.now();
  t.mock.method(Date, "now", () => now);

  const ipA = "198.51.100." + (Math.floor(Math.random() * 250) + 1);
  const ipB = "198.51.100." + ((Number(ipA.split(".").at(-1)) % 250) + 2);
  const callWarmup = (ip: string, account = user) => fetch(f.url + "/v1/warmup", {
    method: "POST",
    headers: { ...account.headers, "X-Forwarded-For": ip },
  });

  // First call returns 202 warming and triggers background GET /models probe with Bearer auth.
  const first = await callWarmup(ipA);
  assert.equal(first.status, 202);
  const firstBody = warmupSchema.parse(await first.json());
  assert.equal(firstBody.model, "qwen3.6-35b-a3b");
  assert.equal(firstBody.status, "warming");

  // Wait briefly for background probe to complete.
  for (let i = 0; i < 20 && f.state.modelProbes === 0; i++) await delay(25);
  assert.equal(f.state.modelProbes, 1);
  assert.equal(f.state.lastProbeAuth, "Bearer fixture-only");

  // Second call within 30s debounce window does NOT hit upstream again, and reports "ready".
  const second = await callWarmup(ipA);
  assert.equal(second.status, 202);
  const secondBody = warmupSchema.parse(await second.json());
  assert.equal(secondBody.status, "ready");
  assert.equal(secondBody.model, "qwen3.6-35b-a3b");
  assert.equal(f.state.modelProbes, 1);

  // Advance clock past 30s debounce window -> triggers a second upstream probe.
  now += 31_000;
  f.state.warmupStatus = 503;
  const third = await callWarmup(ipA);
  assert.equal(third.status, 202);
  for (let i = 0; i < 20 && f.state.modelProbes === 1; i++) await delay(25);
  assert.equal(f.state.modelProbes, 2);

  // Use remaining rate limit quota for ipA within the same minute bucket (reset clock to same bucket for deterministic count).
  const ipRate = "203.0.113." + (Math.floor(Math.random() * 250) + 1);
  for (let i = 0; i < 10; i++) {
    assert.equal((await callWarmup(ipRate, other)).status, 202);
  }
  assert.equal((await callWarmup(ipRate, other)).status, 429);
  assert.equal((await callWarmup(ipB)).status, 202);

  const scope = "warmup:ip:" + createHash("sha256").update(ipRate).digest("hex").slice(0, 16);
  const { rows } = await f.store.pool.query<{ hits: number }>(
    "SELECT hits FROM rate_limits WHERE scope = $1 AND bucket = $2",
    [scope, Math.floor(now / 60_000)],
  );
  assert.deepEqual(rows, [{ hits: 10 }]);
});

test("cold start 502/503/504 returns 503 gpu_warming_up and releases reservation ($0.00 MXN)", integration, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  for (const status of [502, 503, 504]) {
    f.state.upstreamStatus = status;
    const response = await fetch(f.url + "/v1/chat/completions", {
      method: "POST",
      headers: { ...user.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "Hola" }] }),
    });
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.equal(body.error.code, "gpu_warming_up");
    assert.match(body.error.message, /GPU dedicada/);
  }
  f.state.upstreamStatus = undefined;

  const snap = await user.snapshot();
  assert.equal(snap.balance_mxn, "1.000000");
  assert.equal(snap.recent.length, 1);
});

test("upstream TimeoutError returns 503 gpu_warming_up and releases reservation without settling", async (t) => {
  const release = t.mock.fn(async () => undefined);
  const settle = t.mock.fn(async () => undefined);
  const ledger: UsageLedger = {
    reserve: async () => null,
    emit: async () => undefined,
    release,
    settle,
  };
  const primary = catalog(fx, markup)[0]!;
  const gateway = new ChatGateway(ledger, {
    async complete() {
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    },
  }, async () => null, fx, markup);

  const request: ChatRequest = { model: primary.public.id, messages: [{ role: "user", content: "Hola" }] };
  const response = await gateway.run("account", primary, request);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error.code, "gpu_warming_up");
  assert.equal(release.mock.callCount(), 1);
  assert.equal(settle.mock.callCount(), 0);
});

test("single-model Apache 2.0 catalog routes both manual and auto_saver cleanly (JSON + stream)", integration, async (t) => {
  const f = await fixture(false);
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);

  await f.store.updateRouting(user.id, "auto_saver");
  const jsonReply = await user.client.chat.completions.create({
    model: "qwen3.6-35b-a3b",
    messages: [{ role: "user", content: "Diseña la arquitectura completa de un sistema distribuido." }],
  });
  assert.equal(jsonReply.model, "qwen3.6-35b-a3b");
  assert.equal(f.state.upstreamBody.model, "Qwen/Qwen3.6-35B-A3B-FP8");

  const stream = await user.client.chat.completions.create({
    model: "qwen3.6-35b-a3b",
    messages: [{ role: "user", content: "Resume en una línea." }],
    stream: true,
  });
  let text = "";
  let promptTokens = 0;
  for await (const chunk of stream) {
    assert.equal(chunk.model, "qwen3.6-35b-a3b");
    text += chunk.choices[0]?.delta.content ?? "";
    promptTokens += chunk.usage?.prompt_tokens ?? 0;
  }
  assert.equal(text, "Listo desde el gateway.");
  assert.equal(promptTokens, 220);
  assert.equal(f.state.upstreamBody.model, "Qwen/Qwen3.6-35B-A3B-FP8");
});

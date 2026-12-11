import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { eventSchema, readSse } from "@refillmx/shared";
import { catalog } from "../src/domain/catalog.js";
import { money, quote } from "../src/domain/money.js";
import { fixture } from "./fixture.js";

const chat = { model: "qwen3.6-35b-a3b", messages: [{ role: "user" as const, content: "Hola" }], max_tokens: 256 };
const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 12_000 };

test("V-03 official OpenAI client, models and metered JSON/SSE", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  const models = await user.client.models.list();
  assert.deepEqual(models.data.map((model) => model.id), ["qwen3.6-35b-a3b"]);
  const result = await user.client.chat.completions.create(chat);
  assert.equal(result.model, chat.model);
  assert.equal(result.usage?.prompt_tokens, 220);
  const stream = await user.client.chat.completions.create({ ...chat, stream: true });
  let content = "";
  let tokens = 0;
  for await (const chunk of stream) {
    assert.equal(chunk.model, chat.model);
    content += chunk.choices[0]?.delta.content ?? "";
    tokens += chunk.usage?.completion_tokens ?? 0;
  }
  assert.equal(content, "Listo desde el gateway.");
  assert.equal(tokens, 100);
  assert.deepEqual(f.state.upstreamBody.stream_options, { include_usage: true });
  assert.equal(f.state.upstreamBody.model, "Qwen/Qwen3.6-35B-A3B-FP8");
  assert.deepEqual(f.state.upstreamBody.chat_template_kwargs, { enable_thinking: false });
  assert.equal(f.state.upstreamBody.reasoning_effort, undefined);
  const { rows } = await f.store.pool.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM usage_logs WHERE account_id = $1 AND completion_tokens = 100", [user.id]);
  assert.equal(rows[0]?.count, 2);
  const expectedCost = quote(catalog(19_770_000n, 1_200_000n)[0]!.price, 220, 100, 19_770_000n, 1_200_000n).mxn;
  assert.equal((await user.snapshot()).balance_mxn, money(1_000_000n - expectedCost * 2n));
});

test("thinking is off unless the client asks for medium+ reasoning_effort", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  for (const [effort, thinking] of [["low", false], ["none", false], ["high", true]] as const) {
    await user.client.chat.completions.create({ ...chat, reasoning_effort: effort } as typeof chat);
    assert.deepEqual(f.state.upstreamBody.chat_template_kwargs, { enable_thinking: thinking });
  }
});

test("V-04 returns 402 and a QR at $0.05 without calling upstream", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 50_000n);
  const raw = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify(chat),
  });
  const body = await raw.json();
  assert.equal(raw.status, 402);
  assert.equal(body.error.charge.qr_payload, "isolated-test-qr-fixture");
  assert.equal(Object.hasOwn(f.state.peyRequests[0]!.body, "bankAccountId"), false);
  assert.equal(f.state.calls, 0);
  assert.equal((await user.snapshot()).balance_mxn, "0.050000");
});

test("V-05 five simultaneous requests share limited credit; both sides of the ledger balance", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 100_000n);
  const latch = Promise.withResolvers<void>();
  f.state.gate = latch.promise;
  try {
    const replies: number[] = [];
    const requests = Array.from({ length: 5 }, async () => {
      const response = await fetch(f.url + "/v1/chat/completions", {
        method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify(chat),
      });
      await response.json();
      return response.status;
    });
    const blocked = Promise.withResolvers<void>();
    for (const request of requests) {
      void request.then((status) => {
        replies.push(status);
        if (replies.length === 4) blocked.resolve();
      }, blocked.reject);
    }
    await Promise.race([blocked.promise, delay(4000, undefined, { ref: false }).then(() => {
      throw new Error("Four requests were not blocked");
    })]);
    latch.resolve();
    assert.deepEqual((await Promise.all(requests)).sort(), [200, 402, 402, 402, 402]);
    assert.equal(f.state.calls, 1);
    const { rows: [balance] } = await f.store.pool.query<{ balanced: boolean; nonnegative: boolean }>(
      "SELECT sum(l.amount_micros) = a.balance_micros AND sum(l.amount_micros + l.counterparty_micros) = 0 AS balanced, a.balance_micros >= 0 AS nonnegative " +
      "FROM accounts a JOIN ledger_entries l ON a.id = l.account_id WHERE a.id = $1 GROUP BY a.id", [user.id]);
    assert.deepEqual(balance, { balanced: true, nonnegative: true });
  } finally { latch.resolve(); }
});

test("V-06/V-07 signed raw body, replay protection and transaction-level deduplication", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  const charge = await f.postCharge(user.headers);
  const value = await f.makeCharge(charge);
  const body = JSON.stringify(value);
  const headers = f.sign(body);
  assert.equal((await f.postWebhook(body, {})).status, 401);
  assert.equal((await f.postWebhook(body, { ...headers, "webhook-signature": "v1,invalid" })).status, 401);
  assert.equal((await f.postWebhook(body + " ", headers)).status, 401);
  assert.equal((await f.postWebhook(body, f.sign(body, undefined, new Date(Date.now() - 360_000)))).status, 401);
  assert.equal((await user.snapshot()).balance_mxn, "0.000000");
  assert.equal((await user.snapshot()).pending_charge?.status, "PENDING");
  const responses = await Promise.all([
    f.postWebhook(body, headers), f.postWebhook(body, headers), f.postWebhook(body, f.sign(body)),
  ]);
  assert.deepEqual(responses.map((response) => response.status), [200, 200, 200]);
  assert.equal((await user.snapshot()).balance_mxn, "20.000000");
  assert.equal((await user.snapshot()).recent.length, 1);
  assert.equal((await f.postWebhook(JSON.stringify({ ...value, amount: 50 }))).status, 422);
  assert.equal((await f.postWebhook(JSON.stringify({ ...value, transactionId: value.transactionId + "-second" }))).status, 200);
  assert.equal((await user.snapshot()).balance_mxn, "40.000000");
  assert.equal((await user.snapshot()).recent.length, 2);
});

test("V-08 fixture validates QR and Push HTTP contracts and a CoDi-only share link", opts, async (t) => {
  const bankAccountId = "0".repeat(26);
  const f = await fixture(false, bankAccountId);
  t.after(f.close);
  const user = await f.session();
  const qr = await f.postCharge(user.headers);
  const push = await f.postCharge(user.headers, "push");
  assert.equal(qr.qr_payload, "isolated-test-qr-fixture");
  assert.equal(push.status, "PENDING");
  const paid = await f.makeCharge(push);
  assert.equal(f.state.peyRequests[0]?.path, "/codi/qr");
  assert.equal(f.state.peyRequests[1]?.path, "/codi/pn");
  assert.equal(f.state.peyRequests[1]?.body.phoneNumber, "5500000000");
  const linked = await f.postCharge(user.headers, "link");
  assert.deepEqual(f.state.peyRequests.map(({ body }) => body.bankAccountId), [
    bankAccountId, bankAccountId, bankAccountId,
  ]);
  assert.equal(new URL(linked.payment_url!).pathname, "/pay/" + linked.id);
  assert.equal((await fetch(f.url + "/v1/public/charges/" + linked.id)).status, 200);
  assert.equal((await fetch(f.url + "/v1/public/charges/" + qr.id)).status, 404);
  assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(linked)))).status, 200);
  assert.equal((await f.postWebhook(JSON.stringify(paid))).status, 200);
  assert.equal((await user.snapshot()).balance_mxn, "40.000000");
});

test("V-09 ordered, schema-valid SSE events within 500 ms and cursor replay on reconnect", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 30_000n);
  await f.store.pool.query("UPDATE accounts SET low_balance_micros = 25000000 WHERE id = $1", [user.id]);
  const controller = new AbortController();
  t.after(() => controller.abort());
  const sse = await fetch(f.url + "/v1/events", { headers: user.headers, signal: controller.signal });
  assert.match(sse.headers.get("content-type") ?? "", /text\/event-stream/);
  const reader = readSse(sse.body!);
  async function next(type: string, completed: number) {
    const event = await Promise.race([reader.next(), delay(500, undefined, { ref: false }).then(() => {
      throw new Error("Slow SSE " + type);
    })]);
    assert.equal(eventSchema.parse(JSON.parse(event.value!.data)).type, type);
    assert.ok(performance.now() - completed < 500);
    return event.value!.id;
  }
  await assert.rejects(user.client.chat.completions.create(chat), (err: unknown) => (err as { status: number }).status === 402);
  await next("PAYMENT_REQUIRED_402", performance.now());
  const charge = (await user.snapshot()).pending_charge!;
  await f.postWebhook(JSON.stringify(await f.makeCharge(charge)));
  await next("CHARGE_PAID", performance.now());
  await user.client.chat.completions.create(chat);
  const completed = performance.now();
  await next("WORKING", completed);
  await next("THREAD_DONE", completed);
  const cursor = await next("BALANCE_LOW", completed);
  controller.abort();
  const resumed = await fetch(f.url + "/v1/events", { headers: { ...user.headers, "Last-Event-ID": cursor ?? "" },
    signal: AbortSignal.timeout(1000) });
  await fetch(f.url + "/v1/threads/notify", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify({ title: "PR listo" }),
  });
  for await (const frame of readSse(resumed.body!)) {
    const payload = eventSchema.parse(JSON.parse(frame.data));
    assert.equal(payload.type, "THREAD_DONE");
    assert.equal(payload.type === "THREAD_DONE" && payload.title, "PR listo");
    assert.ok(BigInt(frame.id!) > BigInt(cursor!));
    break;
  }
});

test("V-14 upstream timeout leaves the wallet intact and missing SSE usage bills the estimate", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  f.state.timeout = true;
  await assert.rejects(user.client.chat.completions.create(chat), (error: unknown) =>
    (error as { status: number; code?: string }).status === 503 &&
    (error as { code?: string }).code === "gpu_warming_up");
  assert.equal((await user.snapshot()).balance_mxn, "1.000000");
  assert.equal((await user.snapshot()).recent.length, 1);
  f.state.timeout = false;
  f.state.omitUsage = true;
  const input = { ...chat, stream: true };
  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
  assert.equal(response.status, 200);
  const frames = [];
  for await (const frame of readSse(response.body!)) frames.push(frame.data);
  const prompt = Buffer.byteLength(JSON.stringify(input)) + 256;
  const completion = Math.ceil("Listo desde el gateway.analizo{}".length / 3);
  assert.deepEqual(JSON.parse(frames.at(-2)!).usage, {
    prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion,
  });
  assert.equal(frames.at(-1), "[DONE]");
  const fx = 19_770_000n;
  const markup = 1_200_000n;
  const cost = quote(catalog(fx, markup)[0]!.price, prompt, completion, fx, markup).mxn;
  assert.equal((await user.snapshot()).balance_mxn, money(1_000_000n - cost));
  assert.equal((await user.snapshot()).recent.length, 2);
});

test("V-14b an upstream stream that ends without [DONE] after finish_reason and usage still completes and bills", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  const base = { id: "chatcmpl-mantle", object: "chat.completion.chunk", created: 0, model: "qwen" };
  const frames = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: { content: "Hola." }, finish_reason: "stop" }] },
    { ...base, choices: [], usage: { prompt_tokens: 17, completion_tokens: 4, total_tokens: 21 } },
  ];
  f.state.onChatCompletion = () => new Response(frames.map((value) => "data: " + JSON.stringify(value) + "\n\n").join(""),
    { status: 200, headers: { "Content-Type": "text/event-stream" } });
  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ...chat, stream: true, stream_options: { include_usage: true } }),
  });
  assert.equal(response.status, 200);
  const data: string[] = [];
  for await (const frame of readSse(response.body!)) data.push(frame.data);
  assert.ok(!data.some((value) => value.includes("upstream_stream_error")), "no debe emitir error");
  assert.deepEqual(JSON.parse(data.at(-2)!).usage, { prompt_tokens: 17, completion_tokens: 4, total_tokens: 21 });
  assert.equal(data.at(-1), "[DONE]");
  assert.equal((await user.snapshot()).recent.length, 2);
});

test("V-09 sends a heartbeat on an idle SSE connection", { ...opts, timeout: 32_000 }, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  const response = await fetch(f.url + "/v1/events", { headers: user.headers, signal: AbortSignal.timeout(29_000) });
  const reader = response.body!.getReader();
  try {
    const decoder = new TextDecoder();
    let buffer = "";
    do {
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buffer += decoder.decode(chunk.value);
    } while (!buffer.includes(": heartbeat"));
    assert.match(buffer, /: connected[\s\S]*: heartbeat/);
  } finally {
    await reader.cancel();
  }
});

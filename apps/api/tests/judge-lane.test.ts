import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import type { Usage } from "@refillmx/shared";
import { Hono } from "hono";
import { RoutedProvider } from "../src/adapters/routed-provider.js";
import { UpstreamHttp } from "../src/adapters/upstream.js";
import { ChatGateway } from "../src/application/chat.js";
import { InflightGate, releaseWhenDone } from "../src/domain/capacity.js";
import { catalog } from "../src/domain/catalog.js";
import { runtimeSystemPrompt } from "../src/domain/identity.js";
import { newVoucherCode } from "../src/domain/voucher.js";
import type { ChatRequest, LlmProvider, UsageLedger } from "../src/ports/services.js";
import { fixture, listen } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 20_000 };
const fx = 19_770_000n;
const markup = 1_200_000n;
const bedrock = {
  id: "qwen3-next-80b-a3b", upstream: "qwen.qwen3-next-80b-a3b-instruct", label: "Qwen3 Next 80B A3B",
  runtime: { hosting: "managed" as const, provider: "Amazon Bedrock", region: "us-east-2", gpu: undefined,
    servedBy: "Amazon Bedrock", visionEnabled: false },
  textOnly: true,
};

test("InflightGate: a cap for the public and per account, and every slot comes back", () => {
  const gate = new InflightGate(2, 1);
  const a = gate.tryAcquire("a");
  assert.ok(a);
  assert.equal(gate.tryAcquire("a"), null, "one per account");
  const b = gate.tryAcquire("b");
  assert.ok(b);
  assert.equal(gate.tryAcquire("c"), null, "the public lane is full");
  a(); a();
  assert.equal(gate.inFlight, 1, "release is idempotent");
  assert.ok(gate.tryAcquire("c"));
});

test("releaseWhenDone frees the slot when the body ends or the client goes away", async () => {
  let released = 0;
  const done = releaseWhenDone(new Response("hola"), () => released++);
  assert.equal(released, 0);
  assert.equal(await done.text(), "hola");
  assert.equal(released, 1);
  const stream = new ReadableStream({ pull: () => new Promise(() => undefined) });
  const cancelled = releaseWhenDone(new Response(stream), () => released++);
  await cancelled.body!.cancel();
  assert.equal(released, 2);
});

test("RoutedProvider sends each model to its own client", async () => {
  const seen: string[] = [];
  const client = (name: string): LlmProvider => ({ complete: async () => { seen.push(name); return new Response("{}"); } });
  const routed = new RoutedProvider(client("gpu"), new Map([["qwen.qwen3-next-80b-a3b-instruct", client("bedrock")]]));
  await routed.complete({} as ChatRequest, "Qwen/Qwen3.6-35B-A3B-FP8", 10);
  await routed.complete({} as ChatRequest, "qwen.qwen3-next-80b-a3b-instruct", 10);
  assert.deepEqual(seen, ["gpu", "bedrock"]);
});

test("the Bedrock client sends no vLLM-only fields", async () => {
  const bodies: Record<string, unknown>[] = [];
  const server = new Hono();
  server.post("/chat/completions", async (c) => {
    bodies.push(await c.req.json());
    return c.json({ id: "x", object: "chat.completion", created: 0, model: "m", choices: [] });
  });
  const upstream = await listen(server);
  try {
    const request: ChatRequest = { model: "m", messages: [{ role: "user", content: "hola" }] };
    await new UpstreamHttp(upstream.url, "k").complete(structuredClone(request), "m", 10);
    await new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false }).complete(structuredClone(request), "m", 10);
  } finally { upstream.close(); }
  assert.ok("chat_template_kwargs" in bodies[0]!);
  assert.ok(!("chat_template_kwargs" in bodies[1]!));
});

test("the second model knows it runs on Bedrock, not on the GPU, and reads only text", () => {
  const models = catalog(fx, markup, { secondaryModel: bedrock });
  const second = models[1]!;
  assert.equal(second.textOnly, true);
  const prompt = runtimeSystemPrompt(second, { provider: "AWS EC2", gpu: "NVIDIA L40S 48 GB", region: "us-east-2",
    ...second.runtime, searchEnabled: false }, false);
  assert.match(prompt, /Amazon Bedrock/);
  assert.match(prompt, /servicio administrado/);
  assert.match(prompt, /solo de texto/);
  assert.doesNotMatch(prompt, /L40S/);
  assert.doesNotMatch(prompt, /--language-model-only/);
});

test("a text-only model refuses images with a clear 400 before reserving anything", async () => {
  let reserved = 0;
  const ledger: UsageLedger = {
    reserve: async () => { reserved++; return null; }, emit: async () => undefined,
    release: async () => undefined, settle: async (_id, _a, _m, _u: Usage) => undefined,
  };
  const second = catalog(fx, markup, { secondaryModel: bedrock })[1]!;
  const gateway = new ChatGateway(ledger, { complete: async () => assert.fail("no upstream call") }, async () => null, fx, markup);
  const response = await gateway.run("acct", second, { model: second.public.id, messages: [{ role: "user", content: [
    { type: "text", text: "¿Qué ves?" }, { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
  ] }] } as ChatRequest);
  assert.equal(response.status, 400);
  assert.equal(((await response.json()) as { error: { code: string } }).error.code, "model_text_only");
  assert.equal(reserved, 0);
});

async function judgeKey(f: Awaited<ReturnType<typeof fixture>>) {
  const code = newVoucherCode();
  await f.store.createVouchers({ codes: [code.normalized], campaign: "jurado", amount: 20_000_000n, maxRedemptions: 1,
    expiresAt: new Date(Date.now() + 86_400_000) });
  const response = await fetch(f.url + "/v1/vouchers/redeem", {
    method: "POST", body: JSON.stringify({ code: code.display }),
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "192.0.2." + Math.floor(Math.random() * 250 + 1) },
  });
  assert.equal(response.status, 201);
  return { Authorization: "Bearer " + ((await response.json()) as { api_key: string }).api_key };
}

const ask = (f: { url: string }, headers: Record<string, string>, model = "qwen3.6-35b-a3b") =>
  fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "Hola" }] }),
  });

test("cold GPU: a judge is not switched to the second model, and neither is the public (both get an honest 503)", integration, async (t) => {
  const f = await fixture(true, undefined, undefined, { priorityCampaigns: ["jurado"] });
  t.after(f.close);
  f.state.onChatCompletion = (body) =>
    body.model === "Qwen/Qwen3.6-35B-A3B-FP8" ? Response.json({ error: "warming" }, { status: 503 }) : undefined;

  const judge = await judgeKey(f);
  const account = (await f.store.authenticate(judge.Authorization.slice(7)))!;
  const before = await f.store.spendableMicros(account);
  const waiting0 = await ask(f, judge);
  assert.equal(waiting0.status, 503);
  assert.equal(((await waiting0.json()) as { error: { code: string } }).error.code, "gpu_warming_up");
  // Only the requested model was called (the 503 with a body is retried twice), never the secondary.
  assert.ok(f.state.upstreamModels.length > 0);
  assert.ok(f.state.upstreamModels.every((m) => m === "Qwen/Qwen3.6-35B-A3B-FP8"), f.state.upstreamModels.join());
  assert.equal(await f.store.spendableMicros(account), before, "a failed answer is not charged");

  const user = await f.session();
  await f.seed(user.id, 10_000_000n);
  const waiting = await ask(f, user.headers);
  assert.equal(waiting.status, 503);
  const error = ((await waiting.json()) as { error: { code: string; alternative_model?: string } }).error;
  assert.equal(error.code, "gpu_warming_up");
  // The public is only told it may choose the other model itself.
  assert.equal(error.alternative_model, "qwen3.6-35b-a3b-pro");
});

test("a full public lane answers 429 gpu_busy, and a judge still gets in", integration, async (t) => {
  const f = await fixture(true, undefined, undefined,
    { priorityCampaigns: ["jurado"], publicGpuInflight: { total: 1, perAccount: 1 } });
  t.after(f.close);
  let open!: () => void;
  f.state.gate = new Promise<void>((resolve) => { open = resolve; });
  const first = await f.session();
  await f.seed(first.id, 10_000_000n);
  const second = await f.session();
  await f.seed(second.id, 10_000_000n);

  const holding = ask(f, first.headers);
  for (let i = 0; i < 40 && f.state.calls === 0; i++) await delay(25);
  const busy = await ask(f, second.headers);
  assert.equal(busy.status, 429);
  const error = ((await busy.json()) as { error: { code: string; alternative_model?: string } }).error;
  assert.equal(error.code, "gpu_busy");
  assert.equal(error.alternative_model, "qwen3.6-35b-a3b-pro");
  // The second model doesn't use the GPU's public slots.
  const judge = await judgeKey(f);
  const judged = ask(f, judge);
  const onSecond = ask(f, second.headers, "qwen3.6-35b-a3b-pro");
  open();
  assert.equal((await holding).status, 200);
  assert.equal((await judged).status, 200);
  assert.equal((await onSecond).status, 200);
  await (await holding).text().catch(() => undefined);
  // Once the first answer is sent, its slot is free for the next person.
  assert.equal((await ask(f, second.headers)).status, 200);
});

test("jurado: a cold GPU never transfers to Bedrock; explicit Bedrock selection still works", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, {
    priorityCampaigns: ["jurado"], secondaryModel: bedrock,
  });
  t.after(f.close);
  const judge = await judgeKey(f);
  const account = (await f.store.authenticate(judge.Authorization.slice(7)))!;
  const before = await f.store.spendableMicros(account);
  f.state.upstreamStatus = 503;
  const failed = await ask(f, judge);
  assert.equal(failed.status, 503);
  assert.equal(await f.store.spendableMicros(account), before);
  assert.ok(f.state.calls > 0);
  assert.ok(!f.state.upstreamModels.includes(bedrock.upstream));

  f.state.upstreamStatus = undefined;
  assert.equal((await ask(f, judge, bedrock.id)).status, 200);
  assert.equal(f.state.upstreamModels.at(-1), bedrock.upstream);
});

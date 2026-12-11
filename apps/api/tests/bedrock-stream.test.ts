import assert from "node:assert/strict";
import { test } from "node:test";
import type { Usage } from "@refillmx/shared";
import { Hono } from "hono";
import { UpstreamHttp } from "../src/adapters/upstream.js";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import type { ChatRequest, UsageLedger } from "../src/ports/services.js";
import { listen } from "./fixture.js";

// Dec 11 smoke test: through the production gateway, Bedrock (bedrock-mantle) answered chat and tool calls,
// but stream: true ended in upstream_stream_error with no usage. These tests pin the replayed stream.
const fx = 19_770_000n;
const markup = 1_200_000n;
const second = catalog(fx, markup, { secondaryModel: {
  id: "qwen3-next-80b-a3b", upstream: "qwen.qwen3-next-80b-a3b-instruct", label: "Qwen3 Next 80B A3B",
  runtime: { hosting: "managed", provider: "Amazon Bedrock", region: "us-east-2", servedBy: "Amazon Bedrock" },
  textOnly: true,
} })[1]!;
const usage = { prompt_tokens: 494, completion_tokens: 15, total_tokens: 509 };

/** A Bedrock stand-in whose normal answers work and whose native stream sends an error frame. */
async function fakeBedrock(reply: Record<string, unknown>) {
  const bodies: Record<string, unknown>[] = [];
  const server = new Hono();
  server.post("/chat/completions", async (c) => {
    const body = await c.req.json() as Record<string, unknown>;
    bodies.push(body);
    if (body.stream) {
      return new Response('data: {"error":{"message":"stream_options is not supported","type":"invalid_request_error"}}\n\n',
        { headers: { "Content-Type": "text/event-stream" } });
    }
    return c.json({ id: "chatcmpl-b", object: "chat.completion", created: 1, model: "qwen.qwen3-next-80b-a3b-instruct",
      usage, ...reply });
  });
  return { ...(await listen(server)), bodies };
}

const text = { choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Corro en Amazon Bedrock." } }] };

function recordingLedger() {
  const settled: Usage[] = [];
  let released = 0;
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined,
    release: async () => { released++; },
    settle: async (_id, _account, _model, used) => { settled.push(used); },
  };
  return { ledger, settled, released: () => released };
}

const ask = (extra: Partial<ChatRequest> = {}): ChatRequest =>
  ({ model: second.public.id, stream: true, messages: [{ role: "user", content: "¿Dónde corres?" }], ...extra } as ChatRequest);

async function frames(response: Response) {
  const raw = await response.text();
  return raw.split("\n\n").filter(Boolean).map((line) => line.replace(/^data: /, ""));
}

test("emulated stream: one normal Bedrock call, replayed as SSE with the provider's usage", async () => {
  const upstream = await fakeBedrock(text);
  const { ledger, settled } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false, emulateStream: true });
    const response = await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask());
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const out = await frames(response);
    assert.equal(out.at(-1), "[DONE]");
    const chunks = out.slice(0, -1).map((frame) => JSON.parse(frame));
    assert.equal(chunks[0].choices[0].delta.content, "Corro en Amazon Bedrock.");
    assert.equal(chunks[0].model, "qwen3-next-80b-a3b", "the client sees the public id");
    assert.equal(chunks[1].choices[0].finish_reason, "stop");
    assert.deepEqual(chunks.at(-1).choices, []);
    assert.equal(chunks.at(-1).usage.prompt_tokens, 494);
    assert.equal(chunks.at(-1).usage.completion_tokens, 15);
    assert.ok(!out.some((frame) => frame.includes("upstream_stream_error")));
  } finally { upstream.close(); }
  assert.equal(upstream.bodies.length, 1);
  assert.equal(upstream.bodies[0]!.stream, false);
  assert.ok(!("stream_options" in upstream.bodies[0]!), "no stream_options on the replayed call");
  assert.equal(settled.length, 1);
  assert.equal(settled[0]!.prompt_tokens, 494, "billed from Bedrock's own usage, not an estimate");
  assert.equal(settled[0]!.completion_tokens, 15);
});

test("emulated stream keeps tool calls, with the index a streaming client expects", async () => {
  const upstream = await fakeBedrock({ choices: [{ index: 0, finish_reason: "tool_calls", message: {
    role: "assistant", content: null,
    tool_calls: [{ id: "call_1", type: "function", function: { name: "hora_actual", arguments: '{"ciudad":"Monterrey"}' } }],
  } }] });
  const { ledger, settled } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false, emulateStream: true });
    const response = await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask({
      tools: [{ type: "function", function: { name: "hora_actual", parameters: { type: "object",
        properties: { ciudad: { type: "string" } } } } }],
    } as Partial<ChatRequest>));
    const chunks = (await frames(response)).slice(0, -1).map((frame) => JSON.parse(frame));
    const [call] = chunks[0].choices[0].delta.tool_calls;
    assert.equal(call.index, 0);
    assert.equal(call.id, "call_1");
    assert.equal(call.function.name, "hora_actual");
    assert.deepEqual(JSON.parse(call.function.arguments), { ciudad: "Monterrey" });
    assert.ok(!("content" in chunks[0].choices[0].delta), "a null content is left out");
    assert.equal(chunks[1].choices[0].finish_reason, "tool_calls");
  } finally { upstream.close(); }
  assert.equal(settled.length, 1);
});

test("emulated stream also serves /responses and /messages streaming clients", async () => {
  const upstream = await fakeBedrock(text);
  const { ledger, settled } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false, emulateStream: true });
    const gateway = new ChatGateway(ledger, client, async () => null, fx, markup);
    const responses = await (await gateway.runResponses("acct", second, ask())).text();
    assert.match(responses, /Corro en Amazon Bedrock/);
    assert.match(responses, /response\.completed/);
    const messages = await (await gateway.runMessages("acct", second, ask())).text();
    assert.match(messages, /Corro en Amazon Bedrock/);
    assert.match(messages, /message_stop/);
  } finally { upstream.close(); }
  assert.equal(settled.length, 2);
  assert.ok(settled.every((used) => used.prompt_tokens === 494 && used.completion_tokens === 15));
});

test("an upstream error answers as an error, not as a replayed stream", async () => {
  const server = new Hono();
  server.post("/chat/completions", (c) => c.json({ error: { message: "throttled" } }, 429));
  const upstream = await listen(server);
  const { ledger, settled, released } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false, emulateStream: true });
    const response = await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask());
    assert.ok(response.status >= 400);
  } finally { upstream.close(); }
  assert.equal(settled.length, 0);
  assert.equal(released(), 1, "the hold goes back");
});

test("native stream: a provider error frame is logged with its own message and nothing is billed", async (t) => {
  const upstream = await fakeBedrock(text);
  const logged = t.mock.method(console, "error", () => undefined);
  const { ledger, settled, released } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false });
    const response = await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask());
    const out = await frames(response);
    assert.match(out[0]!, /upstream_stream_error/);
    assert.equal(out.at(-1), "[DONE]");
  } finally { upstream.close(); }
  const lines = logged.mock.calls.map((call) => call.arguments.map(String).join(" "));
  assert.ok(lines.some((line) => /Stream del proveedor interrumpido/.test(line) && /stream_options is not supported/.test(line)),
    "the log names the provider's reason");
  assert.equal(settled.length, 0);
  assert.equal(released(), 1);
});

/** A native stream with the shapes OpenAI-compatible services send, as raw SSE text. */
async function nativeStream(raw: string) {
  const server = new Hono();
  server.post("/chat/completions", () => new Response(raw, { headers: { "Content-Type": "text/event-stream" } }));
  return listen(server);
}

const sse = (...frames: unknown[]) => frames.map((frame) =>
  "data: " + (typeof frame === "string" ? frame : JSON.stringify(frame)) + "\n\n").join("");

test("native stream: lenient with chunks that differ from OpenAI's and with a missing [DONE]", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const upstream = await nativeStream(sse(
    { id: "a", object: "chat.completion.chunk", model: null },                               // no choices at all
    { id: "a", model: null, choices: [{ index: 0, delta: { role: "assistant", content: null, reasoning: null } }],
      usage: null },
    { id: "a", choices: [{ index: 0, delta: { content: "Hola" }, logprobs: null }],
      usage: { prompt_tokens: 10, completion_tokens: null } },                                 // partial usage
    { id: "a", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { id: "a", choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12,
      prompt_tokens_details: { cached_tokens: 0 } } },
  ));                                                                                          // closes with no [DONE]
  const { ledger, settled } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false });
    const out = await frames(await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask()));
    assert.ok(!out.some((frame) => frame.includes("upstream_stream_error")), out.join("\n"));
    assert.ok(out.some((frame) => frame.includes('"content":"Hola"')));
    assert.equal(out.at(-1), "[DONE]");
    assert.equal(JSON.parse(out.at(-2)!).usage.completion_tokens, 2);
  } finally { upstream.close(); }
  assert.deepEqual(settled.map((used) => [used.prompt_tokens, used.completion_tokens]), [[10, 2]]);
});

test("native stream: a stream that dies before any usage is still an error, and the hold goes back", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const upstream = await nativeStream(sse({ id: "a", choices: [{ index: 0, delta: { role: "assistant" } }] }));
  const { ledger, settled, released } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false });
    const out = await frames(await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask()));
    assert.ok(out.some((frame) => frame.includes("upstream_stream_error")));
  } finally { upstream.close(); }
  assert.equal(settled.length, 0);
  assert.equal(released(), 1);
});

test("native stream: the exact sequence bedrock-mantle sent on Dec 11 (no [DONE], obfuscation field)", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const base = { id: "chatcmpl-m", object: "chat.completion.chunk", created: 1, model: "qwen.qwen3-next-80b-a3b-instruct" };
  const upstream = await nativeStream(sse(
    { ...base, obfuscation: "x1", choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] },
    { ...base, obfuscation: "x2", choices: [{ index: 0, delta: { content: "¡Hola!" }, finish_reason: "stop" }] },
    { ...base, obfuscation: "x3", choices: [], usage: { prompt_tokens: 17, completion_tokens: 4, total_tokens: 21 } },
  ));
  const { ledger, settled } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false });
    const gateway = new ChatGateway(ledger, client, async () => null, fx, markup);
    const out = await frames(await gateway.run("acct", second, ask()));
    assert.ok(!out.some((frame) => frame.includes("upstream_stream_error")), out.join("\n"));
    assert.ok(out.some((frame) => frame.includes("¡Hola!")));
    assert.equal(JSON.parse(out.at(-2)!).usage.total_tokens, 21);
    assert.equal(out.at(-1), "[DONE]");
    assert.match(await (await gateway.runResponses("acct", second, ask())).text(), /response\.completed/);
    assert.match(await (await gateway.runMessages("acct", second, ask())).text(), /message_stop/);
  } finally { upstream.close(); }
  assert.equal(settled.length, 3);
  assert.ok(settled.every((used) => used.prompt_tokens === 17 && used.completion_tokens === 4));
});

test("native stream: text but no usage and no [DONE] is still an error, and the delivered text is billed by estimate", async (t) => {
  t.mock.method(console, "error", () => undefined);
  const upstream = await nativeStream(sse(
    { id: "a", choices: [{ index: 0, delta: { content: "Hola mundo" }, finish_reason: "stop" }] },
  ));
  const { ledger, settled, released } = recordingLedger();
  try {
    const client = new UpstreamHttp(upstream.url, "k", undefined, { vllmExtras: false });
    const out = await frames(await new ChatGateway(ledger, client, async () => null, fx, markup).run("acct", second, ask()));
    assert.ok(out.some((frame) => frame.includes("Hola mundo")));
    assert.ok(out.some((frame) => frame.includes("upstream_stream_error")));
  } finally { upstream.close(); }
  assert.equal(released(), 0);
  assert.equal(settled.length, 1, "billing is never skipped once text went out");
  assert.equal(settled[0]!.completion_tokens, Math.ceil("Hola mundo".length / 3));
});

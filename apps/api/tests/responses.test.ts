import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { readSse } from "@refillmx/shared";
import { catalog } from "../src/domain/catalog.js";
import { money, quote } from "../src/domain/money.js";
import { fixture } from "./fixture.js";

const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 12_000 };
const fx = 19_770_000n;
const markup = 1_200_000n;
const expectedCost = quote(catalog(fx, markup)[0]!.price, 220, 100, fx, markup).mxn;

/** The gateway prepends its verified deployment-context system block; these asserts cover the translated client messages. */
const withoutRuntimeContext = (messages: Array<{ role: string; content: unknown }>) =>
  messages.filter((m) => !(m.role === "system" && typeof m.content === "string" && m.content.startsWith("clabe402:runtime-context")));

function sseResponse(frames: unknown[]) {
  const body = frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

test("POST /v1/responses plain text non-streaming translates request, ignores optional fields, and bills usage", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  const response = await user.client.responses.create({
    model: "qwen3.6-35b-a3b",
    instructions: "Responde en español.",
    input: "Hola RefillMX",
    max_output_tokens: 256,
    temperature: 0.2,
    store: false,
    previous_response_id: "resp_prev",
    include: ["reasoning.encrypted_content"],
    reasoning: { effort: "low" },
    parallel_tool_calls: true,
    prompt_cache_key: "codex-session-1",
    metadata: { source: "codex" },
  });

  assert.match(response.id, /^resp_/);
  assert.equal(response.object, "response");
  assert.equal(response.status, "completed");
  assert.equal(response.model, "qwen3.6-35b-a3b");
  assert.equal(response.output_text, "Listo desde el gateway.");
  assert.equal(response.output.length, 1);
  assert.equal(response.output[0]?.type, "message");
  if (response.output[0]?.type === "message") {
    assert.deepEqual(response.output[0].content, [
      { type: "output_text", text: "Listo desde el gateway.", annotations: [] },
    ]);
  }
  assert.equal(response.usage?.input_tokens, 220);
  assert.equal(response.usage?.output_tokens, 100);
  assert.equal(response.usage?.total_tokens, 320);

  assert.equal(f.state.upstreamBody.model, "Qwen/Qwen3.6-35B-A3B-FP8");
  assert.equal(f.state.upstreamBody.max_tokens, 256);
  assert.equal(f.state.upstreamBody.temperature, 0.2);
  assert.match((f.state.upstreamBody.messages as Array<{ content: string }>)[0]!.content, /^clabe402:runtime-context/);
  assert.deepEqual(withoutRuntimeContext(f.state.upstreamBody.messages as Array<{ role: string; content: unknown }>), [
    { role: "system", content: "Responde en español." },
    { role: "user", content: "Hola RefillMX" },
  ]);
  assert.equal((await user.snapshot()).balance_mxn, money(1_000_000n - expectedCost));
});

test("POST /v1/responses streaming emits ordered SSE events with increasing sequence_number and settles usage", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  f.state.onChatCompletion = (body) => {
    const base = { id: "chatcmpl-stream", object: "chat.completion.chunk", created: 0, model: body.model };
    return sseResponse([
      { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Hola " }, finish_reason: null }] },
      { ...base, choices: [{ index: 0, delta: { content: "Codex" }, finish_reason: "stop" }] },
      { ...base, choices: [], usage: { prompt_tokens: 220, completion_tokens: 100, total_tokens: 320 } },
    ]);
  };

  const res = await fetch(f.url + "/v1/responses", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", input: "Di hola", stream: true }),
  });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);

  const events: Array<{ event?: string; data: Record<string, unknown> }> = [];
  for await (const frame of readSse(res.body!)) {
    const parsed = JSON.parse(frame.data) as Record<string, unknown>;
    assert.equal(frame.event, parsed.type);
    events.push({ event: frame.event, data: parsed });
  }

  assert.deepEqual(events.map((e) => e.event), [
    "response.created",
    "response.in_progress",
    "response.output_item.added",
    "response.content_part.added",
    "response.output_text.delta",
    "response.output_text.delta",
    "response.output_text.done",
    "response.content_part.done",
    "response.output_item.done",
    "response.completed",
  ]);
  events.forEach((entry, index) => assert.equal(entry.data.sequence_number, index));
  assert.equal(events[4]?.data.delta, "Hola ");
  assert.equal(events[5]?.data.delta, "Codex");
  assert.equal(events[6]?.data.text, "Hola Codex");
  const completed = events.at(-1)!.data.response as {
    status: string;
    output_text: string;
    usage: { input_tokens: number; output_tokens: number; total_tokens: number };
  };
  assert.equal(completed.status, "completed");
  assert.equal(completed.output_text, "Hola Codex");
  assert.deepEqual(completed.usage, {
    input_tokens: 220,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: 100,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: 320,
  });

  // Also confirm compatibility with the official OpenAI SDK stream helper.
  const sdkStream = user.client.responses.stream({
    model: "qwen3.6-35b-a3b",
    input: "Di hola otra vez",
  });
  const final = await sdkStream.finalResponse();
  assert.equal(final.output_text, "Hola Codex");
  assert.equal((await user.snapshot()).balance_mxn, money(1_000_000n - expectedCost * 2n));
});

test("POST /v1/responses streaming tool call emits function_call events and maps hosted web_search to a server tool", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  f.state.onChatCompletion = (body) => {
    const base = { id: "chatcmpl-tool", object: "chat.completion.chunk", created: 0, model: body.model };
    return sseResponse([
      {
        ...base,
        choices: [{
          index: 0,
          delta: {
            role: "assistant",
            content: "",
            tool_calls: [{ index: 0, id: "call_read_1", type: "function", function: { name: "read_file", arguments: "{\"path\":" } }],
          },
          finish_reason: null,
        }],
      },
      {
        ...base,
        choices: [{
          index: 0,
          delta: {
            tool_calls: [{ index: 0, function: { arguments: "\"README.md\"}" } }],
          },
          finish_reason: "tool_calls",
        }],
      },
      { ...base, choices: [], usage: { prompt_tokens: 220, completion_tokens: 100, total_tokens: 320 } },
    ]);
  };

  const res = await fetch(f.url + "/v1/responses", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen3.6-35b-a3b",
      input: "Lee README.md",
      stream: true,
      tools: [
        { type: "web_search" },
        {
          type: "function",
          name: "read_file",
          description: "Lee un archivo",
          parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
          strict: true,
        },
      ],
      tool_choice: { type: "function", name: "read_file" },
    }),
  });
  assert.equal(res.status, 200);

  // The hosted web_search tool is mapped to the gateway-executed server tool; client tools pass through.
  assert.deepEqual((f.state.upstreamBody.tools as Array<{ function: { name: string } }>).map((tool) => tool.function.name),
    ["web_search", "web_fetch", "read_file"]);
  assert.deepEqual((f.state.upstreamBody.tools as unknown[])[2], {
    type: "function",
    function: {
      name: "read_file",
      description: "Lee un archivo",
      parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      strict: true,
    },
  });
  assert.deepEqual(f.state.upstreamBody.tool_choice, { type: "function", function: { name: "read_file" } });

  const events: Array<{ event?: string; data: Record<string, unknown> }> = [];
  for await (const frame of readSse(res.body!)) {
    const parsed = JSON.parse(frame.data) as Record<string, unknown>;
    assert.equal(frame.event, parsed.type);
    events.push({ event: frame.event, data: parsed });
  }

  assert.deepEqual(events.map((e) => e.event), [
    "response.created",
    "response.in_progress",
    "response.output_item.added",
    "response.function_call_arguments.delta",
    "response.function_call_arguments.delta",
    "response.function_call_arguments.done",
    "response.output_item.done",
    "response.completed",
  ]);
  events.forEach((entry, index) => assert.equal(entry.data.sequence_number, index));
  assert.equal((events[2]?.data.item as { type: string; call_id: string; name: string }).type, "function_call");
  assert.equal((events[2]?.data.item as { call_id: string }).call_id, "call_read_1");
  assert.equal(events[3]?.data.delta, "{\"path\":");
  assert.equal(events[4]?.data.delta, "\"README.md\"}");
  assert.equal(events[5]?.data.arguments, "{\"path\":\"README.md\"}");
  const doneItem = events[6]?.data.item as { call_id: string; name: string; arguments: string; status: string };
  assert.deepEqual({
    call_id: doneItem.call_id,
    name: doneItem.name,
    arguments: doneItem.arguments,
    status: doneItem.status,
  }, {
    call_id: "call_read_1",
    name: "read_file",
    arguments: "{\"path\":\"README.md\"}",
    status: "completed",
  });
  assert.equal((await user.snapshot()).balance_mxn, money(1_000_000n - expectedCost));
});

test("POST /v1/responses translates conversation history with function_call and function_call_output", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  const response = await user.client.responses.create({
    model: "qwen3.6-35b-a3b",
    instructions: "Usa herramientas cuando haga falta.",
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Lee package.json" }] },
      { type: "reasoning", id: "rs_ignore", summary: [] },
      { type: "function_call", call_id: "call_pkg", name: "read_file", arguments: "{\"path\":\"package.json\"}" },
      { type: "function_call_output", call_id: "call_pkg", output: "{\"name\":\"refillmx\"}" },
    ],
  });

  assert.equal(response.output_text, "Listo desde el gateway.");
  assert.deepEqual(withoutRuntimeContext(f.state.upstreamBody.messages as Array<{ role: string; content: unknown }>), [
    { role: "system", content: "Usa herramientas cuando haga falta." },
    { role: "user", content: "Lee package.json" },
    {
      role: "assistant",
      content: null,
      tool_calls: [{ id: "call_pkg", type: "function", function: { name: "read_file", arguments: "{\"path\":\"package.json\"}" } }],
    },
    { role: "tool", tool_call_id: "call_pkg", content: "{\"name\":\"refillmx\"}" },
  ]);
});

test("POST /v1/responses returns 402 OpenAI error with CoDi payment link when balance is insufficient", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 50_000n);

  const raw = await fetch(f.url + "/v1/responses", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", input: "Hola" }),
  });
  const body = await raw.json() as {
    error: { message: string; type: string; code: string; param: null; charge: { payment_url: string; qr_payload: string } };
  };

  assert.equal(raw.status, 402);
  assert.equal(body.error.type, "insufficient_quota");
  assert.equal(body.error.code, "payment_required");
  assert.equal(body.error.param, null);
  assert.match(body.error.charge.payment_url, /^https:\/\/refill\.example\/pay\/[0-9a-f-]+$/);
  assert.ok(body.error.message.includes(body.error.charge.payment_url));
  assert.equal(body.error.charge.qr_payload, "isolated-test-qr-fixture");
  assert.equal(f.state.calls, 0);
  assert.equal((await user.snapshot()).balance_mxn, "0.050000");
});

test("POST /v1/responses returns OpenAI-formatted errors for 401, 400, and 429", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  const unauth = await fetch(f.url + "/v1/responses", {
    method: "POST",
    headers: { Authorization: "Bearer sk-refill-invalid", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", input: "Hola" }),
  });
  const unauthBody = await unauth.json() as { error: { code: string; type: string; message: string; param: null } };
  assert.equal(unauth.status, 401);
  assert.equal(unauthBody.error.code, "invalid_api_key");
  assert.equal(unauthBody.error.type, "invalid_request_error");
  assert.equal(unauthBody.error.param, null);

  const overCap = await fetch(f.url + "/v1/responses", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", input: "Hola", max_output_tokens: 16_385 }),
  });
  const overCapBody = await overCap.json() as { error: { code: string; type: string; param: null } };
  assert.equal(overCap.status, 400);
  assert.equal(overCapBody.error.code, "invalid_request");
  assert.equal(overCapBody.error.type, "invalid_request_error");
  assert.equal(overCapBody.error.param, null);

  const bucketTime = Date.now() + 600_000_000;
  t.mock.method(Date, "now", () => bucketTime);
  const randomIp = "2001:db8::" + randomBytes(8).toString("hex").match(/.{4}/g)!.join(":");
  const ipHeaders = { ...user.headers, "Content-Type": "application/json", "X-Forwarded-For": randomIp };
  for (let i = 0; i < 30; i++) {
    const ok = await fetch(f.url + "/v1/responses", {
      method: "POST",
      headers: ipHeaders,
      body: JSON.stringify({ model: "qwen3.6-35b-a3b", input: "Hola" }),
    });
    assert.equal(ok.status, 200);
  }
  const limited = await fetch(f.url + "/v1/responses", {
    method: "POST",
    headers: ipHeaders,
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", input: "Hola" }),
  });
  const limitedBody = await limited.json() as { error: { code: string; type: string; message: string; param: null } };
  assert.equal(limited.status, 429);
  assert.equal(limitedBody.error.code, "rate_limit");
  assert.equal(limitedBody.error.type, "rate_limit_error");
  assert.equal(limitedBody.error.param, null);
});

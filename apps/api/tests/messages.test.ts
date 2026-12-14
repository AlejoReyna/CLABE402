import assert from "node:assert/strict";
import { test } from "node:test";
import { readSse } from "@refillmx/shared";
import { messagesToChat, createMessagesInput, nativeMaxUsesOf, webSearchShortcutQuery } from "../src/domain/messages.js";
import { webToolUnitMxn } from "../src/domain/money.js";
import { fixture } from "./fixture.js";

const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 15_000 };

function sseResponse(frames: unknown[]) {
  const body = frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

// The shape Claude Code sends (trimmed): system blocks, beta fields, a tool round trip, thinking from an earlier turn.
const claudeCodeBody = {
  model: "qwen3.6-35b-a3b",
  max_tokens: 32000,
  system: [{ type: "text", text: "Eres Claude Code.", cache_control: { type: "ephemeral" } }],
  thinking: { type: "adaptive", display: "omitted" },
  context_management: { edits: [{ type: "clear_thinking_20251015", keep: "all" }] },
  output_config: { effort: "high" },
  metadata: { user_id: "{}" },
  tools: [
    { name: "Bash", description: "Corre un comando", input_schema: { type: "object", properties: { command: { type: "string" } } },
      strict: true, defer_loading: false },
    { type: "web_search_20250305", name: "web_search", max_uses: 3 },
  ],
  messages: [
    { role: "user", content: [{ type: "text", text: "saluda con bash", cache_control: { type: "ephemeral" } }] },
    { role: "assistant", content: [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "text", text: "Voy." },
      { type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "echo hola" } },
    ] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: "hola" }] },
      { type: "text", text: "<system-reminder>sigue</system-reminder>" }] },
    { role: "system", content: "Recordatorio a media conversación." },
  ],
};

test("messagesToChat maps Claude Code's request to chat completions and drops what vLLM can't use", () => {
  const chat = messagesToChat(createMessagesInput(2048).parse(claudeCodeBody));
  assert.equal(chat.max_tokens, 2048);
  assert.deepEqual(chat.messages.map((m) => m.role), ["system", "user", "assistant", "tool", "user", "user"]);
  assert.equal(chat.messages[0]!.content, "Eres Claude Code.");
  assert.deepEqual(chat.messages[2]!.tool_calls, [{ id: "toolu_1", type: "function", function: { name: "Bash", arguments: "{\"command\":\"echo hola\"}" } }]);
  assert.equal(chat.messages[2]!.content, "Voy.");
  assert.deepEqual(chat.messages[3], { role: "tool", tool_call_id: "toolu_1", content: "hola" });
  assert.deepEqual(chat.tools?.map((tool) => tool.function.name), ["Bash", "web_search", "web_fetch"]);
  assert.equal(JSON.stringify(chat).includes("thinking"), false);
});

test("POST /v1/messages streams text and a tool call in Anthropic SSE and bills usage", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  const base = { id: "c", object: "chat.completion.chunk", created: 0, model: "Qwen/Qwen3.6-35B-A3B-FP8" };
  f.state.onChatCompletion = () => sseResponse([
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Voy a correr " }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: { content: "un comando." }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_9", type: "function", function: { name: "Bash", arguments: "{\"command\":" } }] }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: " \"ls\"}" } }] }, finish_reason: "tool_calls" }] },
    { ...base, choices: [], usage: { prompt_tokens: 300, completion_tokens: 40, total_tokens: 340 } },
  ]);
  const response = await fetch(f.url + "/v1/messages", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json", "anthropic-version": "2023-06-01", "anthropic-beta": "x" },
    body: JSON.stringify({ ...claudeCodeBody, model: "claude-haiku-4-5", stream: true }),
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const events: { event?: string; data: Record<string, unknown> }[] = [];
  for await (const frame of readSse(response.body!)) events.push({ event: frame.event, data: JSON.parse(frame.data) });
  assert.deepEqual(events.map((e) => e.event), [
    "message_start", "content_block_start", "content_block_delta", "content_block_delta", "content_block_stop",
    "content_block_start", "content_block_delta", "content_block_stop", "message_delta", "message_stop",
  ]);
  assert.equal((events[0]!.data.message as { model: string }).model, "qwen3.6-35b-a3b", "unknown Claude ids run on the open model");
  assert.deepEqual(events[5]!.data.content_block, { type: "tool_use", id: "call_9", name: "Bash", input: {} });
  assert.deepEqual(events[6]!.data.delta, { type: "input_json_delta", partial_json: "{\"command\":\"ls\"}" });
  assert.deepEqual(events[8]!.data.delta, { stop_reason: "tool_use", stop_sequence: null });
  assert.deepEqual(events[8]!.data.usage, { input_tokens: 300, output_tokens: 40 });
  const upstream = f.state.upstreamBody as { max_tokens: number; tools: unknown[] };
  assert.equal(upstream.max_tokens, 16_384);
  // Bash pasa intacta; la búsqueda nativa se mapea a las herramientas del servidor.
  assert.equal(upstream.tools.length, 3);
  const snapshot = await user.snapshot();
  assert.ok(Number(snapshot.balance_mxn) < 5, "the request was billed");
});

test("POST /v1/messages non-streaming returns an Anthropic message", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  const response = await fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", max_tokens: 100, messages: [{ role: "user", content: "hola" }] }),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(body.type, "message");
  assert.deepEqual(body.content, [{ type: "text", text: "Listo desde el gateway." }]);
  assert.equal(body.stop_reason, "end_turn");
  assert.deepEqual(body.usage, { input_tokens: 220, output_tokens: 100 });
});

test("POST /v1/messages errors use Anthropic's shape: 402 billing with the recharge command, 529 while the GPU boots", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const user = await f.session();
  const send = () => fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", max_tokens: 100, stream: true, messages: [{ role: "user", content: "hola" }] }),
  });
  const broke = await send();
  assert.equal(broke.status, 402);
  const error = await broke.json() as { type: string; error: { type: string; message: string } };
  assert.equal(error.type, "error");
  assert.equal(error.error.type, "billing_error");
  assert.match(error.error.message, /!clabe402 recargar/);

  await f.seed(user.id, 5_000_000n);
  f.state.upstreamStatus = 503;
  const warming = await send();
  assert.equal(warming.status, 529);
  assert.equal(warming.headers.get("retry-after"), "20");
  assert.equal((await warming.json() as { error: { type: string } }).error.type, "overloaded_error");

  const invalid = await fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify({ model: "x" }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json() as { error: { type: string } }).error.type, "invalid_request_error");
});

test("detección nativa: max_uses y atajo de Claude Code", () => {
  const parsed = createMessagesInput(2048).parse({
    model: "qwen3.6-35b-a3b", max_tokens: 100,
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }],
    messages: [{ role: "user", content: [{ type: "text", text: "Perform a web search for the query: clima CDMX hoy" }] }],
  });
  assert.equal(nativeMaxUsesOf(parsed), 2);
  assert.equal(webSearchShortcutQuery(parsed), "clima CDMX hoy");
  const conBash = createMessagesInput(2048).parse(claudeCodeBody);
  assert.equal(webSearchShortcutQuery(conBash), undefined, "con Bash no hay atajo");
  assert.equal(nativeMaxUsesOf(conBash), 3);
});

const shortcutBody = {
  model: "qwen3.6-35b-a3b", max_tokens: 100,
  tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 2 }],
  messages: [{ role: "user", content: [{ type: "text", text: "Perform a web search for the query: clima CDMX hoy" }] }],
};

function countingWeb(fail = false) {
  const queries: string[] = [];
  const provider = {
    async search(query: string) {
      queries.push(query);
      if (fail) throw new Error("Tavily caído");
      return [{ title: "Clima hoy", url: "https://example.com/clima", snippet: "Soleado" }];
    },
    async fetch(url: string) { return { url, text: "x" }; },
  };
  return { provider, queries };
}

test("T6 atajo sin stream: bloques nativos srvtoolu_, usage 0, cobra solo la búsqueda y no llama al modelo", opts, async (t) => {
  const { provider, queries } = countingWeb();
  const f = await fixture(false, undefined, undefined, {
    webSearch: provider, harness: { webToolPriceUsdMicros: 8_000n },
  });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  const before = Number((await user.snapshot()).balance_mxn);
  const response = await fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify(shortcutBody),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as {
    content: Array<Record<string, unknown>>; usage: { input_tokens: number; output_tokens: number };
  };
  assert.equal(f.state.calls, 0, "el atajo no llamó al modelo");
  assert.deepEqual(queries, ["clima CDMX hoy"]);
  const [use, result, text] = body.content as Array<Record<string, any>>;
  assert.equal(use!.type, "server_tool_use");
  assert.ok(String(use!.id).startsWith("srvtoolu_"));
  assert.deepEqual(use!.input, { query: "clima CDMX hoy" });
  assert.equal(result!.type, "web_search_tool_result");
  assert.equal(result!.tool_use_id, use!.id);
  assert.equal(result!.content[0].type, "web_search_result");
  assert.equal(result!.content[0].url, "https://example.com/clima");
  assert.equal(text!.type, "text");
  assert.match(text!.text, /Clima hoy/);
  assert.deepEqual(body.usage, { input_tokens: 0, output_tokens: 0 });
  const unit = webToolUnitMxn(8_000n, 19_770_000n, 1_200_000n);
  const after = Number((await user.snapshot()).balance_mxn);
  assert.ok(Math.abs((before - after) * 1_000_000 - Number(unit)) < 1, `cobro exacto de una búsqueda: ${before} -> ${after}`);
});

test("T6 atajo con stream: eventos Anthropic válidos con los bloques nativos primero", opts, async (t) => {
  const { provider } = countingWeb();
  const f = await fixture(false, undefined, undefined, {
    webSearch: provider, harness: { webToolPriceUsdMicros: 8_000n },
  });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  const response = await fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ...shortcutBody, stream: true }),
  });
  assert.equal(response.status, 200);
  assert.equal(f.state.calls, 0);
  const events: { event?: string; data: Record<string, any> }[] = [];
  for await (const frame of readSse(response.body!)) events.push({ event: frame.event, data: JSON.parse(frame.data) });
  assert.deepEqual(events.map((e) => e.event), [
    "message_start",
    "content_block_start", "content_block_delta", "content_block_stop",
    "content_block_start", "content_block_stop",
    "content_block_start", "content_block_delta", "content_block_stop",
    "message_delta", "message_stop",
  ]);
  assert.equal(events[1]!.data.content_block.type, "server_tool_use");
  assert.ok(String(events[1]!.data.content_block.id).startsWith("srvtoolu_"));
  assert.equal(events[4]!.data.content_block.type, "web_search_tool_result");
  assert.equal(events[9]!.data.usage.input_tokens, 0);
  assert.equal(events[9]!.data.usage.output_tokens, 0);
});

test("T6 atajo cuando Tavily falla: bloque de error unavailable", opts, async (t) => {
  const { provider } = countingWeb(true);
  const f = await fixture(false, undefined, undefined, {
    webSearch: provider, harness: { webToolPriceUsdMicros: 8_000n },
  });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  const response = await fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify(shortcutBody),
  });
  assert.equal(response.status, 200);
  const body = await response.json() as { content: Array<Record<string, any>> };
  assert.deepEqual(body.content[1]!.content, { type: "web_search_tool_result_error", error_code: "unavailable" });
});

test("T6 loop normal: antepone el par nativo a la respuesta y Bash sigue pasando intacta", opts, async (t) => {
  const { provider, queries } = countingWeb();
  const f = await fixture(false, undefined, undefined, {
    webSearch: provider, harness: { webToolPriceUsdMicros: 8_000n },
  });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  f.state.onChatCompletion = (body) => {
    const messages = body.messages as Array<{ role: string }>;
    if (!messages.some((m) => m.role === "tool")) {
      return Response.json({
        choices: [{
          index: 0, finish_reason: "tool_calls",
          message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "peso dólar hoy" }) } }] },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    return Response.json({
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "El dólar está estable." } }],
      usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
    });
  };
  const response = await fetch(f.url + "/v1/messages", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen3.6-35b-a3b", max_tokens: 100,
      tools: [
        { name: "Bash", description: "Corre un comando", input_schema: { type: "object", properties: { command: { type: "string" } } } },
        { type: "web_search_20250305", name: "web_search", max_uses: 3 },
      ],
      messages: [{ role: "user", content: "¿a cómo está el dólar?" }],
    }),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(queries, ["peso dólar hoy"]);
  const names = (f.state.upstreamBody.tools as Array<{ function: { name: string } }>).map((tool) => tool.function.name);
  assert.ok(names.includes("Bash"), "Bash intacta en el upstream");
  const body = await response.json() as { content: Array<Record<string, any>> };
  assert.equal(body.content[0]!.type, "server_tool_use");
  assert.ok(String(body.content[0]!.id).startsWith("srvtoolu_"));
  assert.equal(body.content[1]!.type, "web_search_tool_result");
  assert.equal(body.content[2]!.type, "text");
  assert.equal(body.content[2]!.text, "El dólar está estable.");
});

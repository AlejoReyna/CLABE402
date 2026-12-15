import assert from "node:assert/strict";
import { test } from "node:test";
import type { Usage } from "@refillmx/shared";
import { ChatGateway } from "../src/application/chat.js";
import { HttpWebSearch } from "../src/adapters/web-search.js";
import { createChatInput } from "../src/domain/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { RUNTIME_CONTEXT_MARKER, runtimeSystemPrompt, withRuntimeContext } from "../src/domain/identity.js";
import { createMessagesInput, messagesToChat } from "../src/domain/messages.js";
import { createResponsesInput, toChatRequest } from "../src/domain/responses.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const model = catalog(fx, markup)[0]!;
const runtime = {
  provider: "AWS EC2", gpu: "NVIDIA L40S 48 GB", region: "us-east-2",
  visionEnabled: false, searchEnabled: true, now: new Date("2026-12-10T12:00:00Z"),
};

function ledger(settled: Usage[]) {
  const store: UsageLedger = {
    reserve: async () => null,
    emit: async () => undefined,
    release: async () => undefined,
    settle: async (_id, _account, _model, usage) => { settled.push(usage); },
  };
  return store;
}

function sequenceProvider(replies: Array<Record<string, unknown>>, seen: ChatRequest[]): LlmProvider {
  let call = 0;
  return {
    async complete(request) {
      seen.push(structuredClone(request));
      const reply = replies[Math.min(call++, replies.length - 1)]!;
      return Response.json({
        id: "chatcmpl-test", object: "chat.completion", created: 0, model: "Qwen/Qwen3.6-35B-A3B-FP8",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        ...reply,
      });
    },
  };
}

const webSearch: WebSearchProvider = {
  async search(query) {
    return [{ title: "Resultado para " + query, url: "https://example.com/fuente", snippet: "Un resumen." }];
  },
  async fetch(url) {
    return { url, title: "Página", text: "Contenido de la página." };
  },
};

function gateway(provider: LlmProvider, settled: Usage[], withSearch = true) {
  return new ChatGateway(ledger(settled), provider, async () => null, fx, markup, 100_000n, runtime,
    withSearch ? webSearch : undefined);
}

test("runtime context: the model is told it is Qwen3.6 on the AWS GPU, with no direct internet", async () => {
  const seen: ChatRequest[] = [];
  const settled: Usage[] = [];
  const request: ChatRequest = {
    model: model.public.id,
    messages: [
      { role: "system", content: "Eres un asistente útil." },
      { role: "user", content: "¿Quién eres y en qué GPU corres? ¿Tienes internet?" },
    ],
  };
  const response = await gateway(sequenceProvider([], seen), settled).run("acct", model, request);
  assert.equal(response.status, 200);
  const upstream = seen[0]!;
  assert.equal(upstream.messages[0]!.role, "system");
  const injected = upstream.messages[0]!.content as string;
  assert.match(injected, new RegExp(RUNTIME_CONTEXT_MARKER));
  assert.match(injected, /Qwen\/Qwen3\.6-35B-A3B-FP8/);
  assert.match(injected, /qwen3\.6-35b-a3b/);
  assert.match(injected, /No eres Qwen-VL/);
  assert.match(injected, /AWS EC2/);
  assert.match(injected, /NVIDIA L40S 48 GB/);
  assert.match(injected, /us-east-2/);
  assert.match(injected, /La visión NO está habilitada/);
  assert.match(injected, /NO tienes acceso a internet en esta solicitud/);
  assert.match(injected, /2026-12-10T12:00:00/);
  // Client system prompt and user turn survive, shifted by one.
  assert.deepEqual(upstream.messages[1], request.messages[0]);
  assert.deepEqual(upstream.messages[2], request.messages[1]);
  // The caller's own request object is not mutated.
  assert.equal(request.messages.length, 2);
});

test("runtime context: a Gemma extra gets a Google identity line, not the Qwen boilerplate", async () => {
  const gemma = catalog(fx, markup, { extraModels: [{ id: "gemma-4-26b", upstream: "nvidia/Gemma-4-26B-A4B-NVFP4", label: "Mini · Gemma 4 26B" }] })[1]!;
  const seen: ChatRequest[] = [];
  await gateway(sequenceProvider([], seen), []).run("acct", gemma, { model: gemma.public.id, messages: [{ role: "user", content: "¿Quién eres?" }] });
  const injected = seen[0]!.messages[0]!.content as string;
  assert.match(injected, /familia Gemma desarrollado por Google/);
  assert.doesNotMatch(injected, /Tongyi \(Alibaba\)/);
});

test("runtime context is not duplicated when the request already carries it", async () => {
  const seen: ChatRequest[] = [];
  const request: ChatRequest = {
    model: model.public.id,
    messages: [
      { role: "system", content: RUNTIME_CONTEXT_MARKER + " contexto previo" },
      { role: "user", content: "Hola" },
    ],
  };
  await gateway(sequenceProvider([], seen), []).run("acct", model, request);
  assert.equal(seen[0]!.messages.length, 2);
});

test("server web_search tool loop: result goes back as tool message and usage is aggregated once", async () => {
  const seen: ChatRequest[] = [];
  const settled: Usage[] = [];
  const provider = sequenceProvider([
    {
      choices: [{
        index: 0, finish_reason: "tool_calls",
        message: {
          role: "assistant", content: null,
          tool_calls: [{ id: "call_1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima CDMX hoy" }) } }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
    {
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Según la búsqueda, llueve." } }],
      usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
    },
  ], seen);
  const request: ChatRequest = {
    model: model.public.id,
    messages: [{ role: "user", content: "¿Qué tiempo hace hoy? Busca en internet." }],
    tools: serverToolDefinitions,
  };
  const response = await gateway(provider, settled).run("acct", model, request);
  assert.equal(response.status, 200);
  const body = await response.json() as { choices: Array<{ message: { content: string } }>; usage: Usage };
  assert.equal(body.choices[0]!.message.content, "Según la búsqueda, llueve.");
  assert.deepEqual(body.usage, { prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 });
  assert.deepEqual(settled, [{ prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 }]);
  assert.equal(seen.length, 2);
  const toolRound = seen[1]!;
  // Identity now says internet is available through the tools of this request.
  assert.match(toolRound.messages[0]!.content as string, /El acceso a internet SÍ está disponible/);
  const toolMessage = toolRound.messages.at(-1)!;
  assert.equal(toolMessage.role, "tool");
  assert.equal(toolMessage.tool_call_id, "call_1");
  assert.match(toolMessage.content as string, /https:\/\/example\.com\/fuente/);
  const assistantTurn = toolRound.messages.at(-2)!;
  assert.equal(assistantTurn.role, "assistant");
  assert.equal(assistantTurn.tool_calls?.[0]?.function.name, "web_search");
});

test("server web tools over streaming: final answer is re-emitted as SSE with aggregated usage", async () => {
  const seen: ChatRequest[] = [];
  const settled: Usage[] = [];
  const provider = sequenceProvider([
    {
      choices: [{
        index: 0, finish_reason: "tool_calls",
        message: {
          role: "assistant", content: null,
          tool_calls: [{ id: "call_9", type: "function", function: { name: "web_fetch", arguments: JSON.stringify({ url: "https://example.com" }) } }],
        },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
    {
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Respuesta final." } }],
      usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
    },
  ], seen);
  const request: ChatRequest = {
    model: model.public.id, stream: true,
    messages: [{ role: "user", content: "Lee example.com" }],
    tools: serverToolDefinitions,
  };
  const response = await gateway(provider, settled).run("acct", model, request);
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /Respuesta final/);
  assert.match(text, /"prompt_tokens":30/);
  assert.match(text, /\[DONE\]/);
  assert.deepEqual(settled, [{ prompt_tokens: 30, completion_tokens: 12, total_tokens: 42 }]);
});

test("client tools pass through untouched: no server loop, one upstream call", async () => {
  const seen: ChatRequest[] = [];
  const provider = sequenceProvider([{
    choices: [{
      index: 0, finish_reason: "tool_calls",
      message: {
        role: "assistant", content: null,
        tool_calls: [{ id: "call_c", type: "function", function: { name: "shell", arguments: "{}" } }],
      },
    }],
  }], seen);
  const request: ChatRequest = {
    model: model.public.id,
    messages: [{ role: "user", content: "Corre ls" }],
    tools: [{ type: "function", function: { name: "shell", parameters: { type: "object" } } }],
  };
  const response = await gateway(provider, []).run("acct", model, request);
  const body = await response.json() as { choices: Array<{ message: { tool_calls?: Array<{ function: { name: string } }> } }> };
  assert.equal(body.choices[0]!.message.tool_calls?.[0]?.function.name, "shell");
  assert.equal(seen.length, 1);
  assert.match(seen[0]!.messages[0]!.content as string, /trae sus propias herramientas/);
});

test("chat schema accepts data/https images and rejects http or non-image data URLs", () => {
  const input = createChatInput();
  const base = { model: "qwen3.6-35b-a3b" };
  const withImage = (url: string) => input.safeParse({
    ...base, messages: [{ role: "user", content: [{ type: "image_url", image_url: { url } }, { type: "text", text: "¿qué es?" }] }],
  });
  assert.equal(withImage("data:image/jpeg;base64,/9j/4AAQ").success, true);
  assert.equal(withImage("https://example.com/foto.png").success, true);
  assert.equal(withImage("http://example.com/foto.png").success, false);
  assert.equal(withImage("data:text/plain;base64,aG9sYQ==").success, false);
  assert.equal(withImage("data:image/svg+xml;base64,PHN2Zz4=").success, false);
});

test("Responses input_image and hosted web_search survive translation to chat", () => {
  const parsed = createResponsesInput().parse({
    model: "qwen3.6-35b-a3b",
    tools: [{ type: "web_search" }],
    input: [{
      type: "message", role: "user",
      content: [
        { type: "input_image", image_url: "https://example.com/a.png" },
        { type: "input_text", text: "¿qué ves?" },
      ],
    }],
  });
  const chat = toChatRequest(parsed);
  assert.deepEqual(chat.messages[0]!.content, [
    { type: "image_url", image_url: { url: "https://example.com/a.png" } },
    { type: "text", text: "¿qué ves?" },
  ]);
  assert.deepEqual(chat.tools?.map((t) => t.function.name), ["web_search", "web_fetch"]);
});

test("Anthropic base64 image blocks become chat image_url parts (not placeholders)", () => {
  const parsed = createMessagesInput().parse({
    model: "qwen3.6-35b-a3b", max_tokens: 100,
    messages: [{
      role: "user",
      content: [
        { type: "text", text: "mira esto" },
        { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
      ],
    }],
  });
  const chat = messagesToChat(parsed);
  assert.deepEqual(chat.messages[0]!.content, [
    { type: "text", text: "mira esto" },
    { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
  ]);
});

test("web_fetch rejects non-https and private hosts before any network call", async () => {
  const web = new HttpWebSearch();
  await assert.rejects(web.fetch("http://example.com"), /HTTPS/);
  await assert.rejects(web.fetch("https://127.0.0.1/admin"), /IP no pública/);
  await assert.rejects(web.fetch("https://localhost/admin"), /no público/);
  await assert.rejects(web.fetch("https://169.254.169.254/latest/meta-data/"), /IP no pública/);
});

test("runtime identity matches model family: Gemma reports Google, Qwen reports Tongyi", () => {
  const gemmaPrompt = runtimeSystemPrompt(
    { public: { id: "gemma-4-26b", label: "Mini - Gemma 4 26B" }, upstream: "nvidia/Gemma-4-26B-A4B-NVFP4" },
    { provider: "Google Cloud Run", gpu: "NVIDIA RTX PRO 6000 (1/2) 48 GB", region: "us-central1" },
    false,
  );
  assert.match(gemmaPrompt, /familia Gemma desarrollado por Google/);
  assert.doesNotMatch(gemmaPrompt, /Tongyi|Alibaba/);

  const qwenPrompt = runtimeSystemPrompt(
    { public: { id: "qwen3.6-35b-a3b", label: "Qwen 3.6" }, upstream: "Qwen/Qwen3.6-35B-A3B-FP8" },
    runtime,
    false,
  );
  assert.match(qwenPrompt, /Tongyi \(Alibaba\)/);
});


test("with web tools the prompt asks to search time-sensitive facts before answering, and dates the request", () => {
  const prompt = runtimeSystemPrompt(
    { public: { id: "gemma-4-26b" }, upstream: "nvidia/Gemma-4-26B-A4B-NVFP4" },
    { searchEnabled: true, now: new Date("2026-12-14T12:00:00Z") },
    true,
  );
  assert.match(prompt, /antes de contestar, invoca web_search/);
  assert.match(prompt, /aunque creas saberlo/);
  assert.match(prompt, /2026-12-14T12:00:00\.000Z/);
});

test("an agent with its own tools is not told it has no internet", () => {
  const model = { public: { id: "gemma-4-26b" }, upstream: "nvidia/Gemma-4-26B-A4B-NVFP4" };
  const ask = (name: string) => withRuntimeContext(
    { model: "gemma-4-26b", messages: [{ role: "user" as const, content: "hola" }],
      tools: [{ type: "function" as const, function: { name, parameters: {} } }] },
    model, { searchEnabled: true },
  ).messages[0]!.content as string;
  assert.match(ask("WebSearch"), /trae sus propias herramientas/);
  assert.doesNotMatch(ask("WebSearch"), /NO tienes acceso a internet/);
  assert.match(ask("calculate"), /NO tienes acceso a internet/);
});

test("the runtime prompt tells every model it sees the earlier messages of the thread, and nothing beyond them", () => {
  for (const model of [
    { public: { id: "gemma-4-26b" }, upstream: "nvidia/Gemma-4-26B-A4B-NVFP4" },
    { public: { id: "qwen3-1.7b" }, upstream: "Qwen/Qwen3-1.7B" },
  ]) {
    const prompt = runtimeSystemPrompt(model, {}, false);
    assert.match(prompt, /SÍ ves los mensajes anteriores que vienen en esta solicitud/);
    assert.match(prompt, /no ves otros hilos ni sesiones anteriores/);
  }
});

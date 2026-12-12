import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const model = catalog(fx, 1_200_000n)[0]!;

const web: WebSearchProvider = {
  async search() { return [{ title: "Clima hoy", url: "https://example.com/clima", snippet: "Soleado" }]; },
  async fetch(url) { return { url, text: "x" }; },
};

function sse(frames: unknown[]): Response {
  const body = frames.map((f) => "data: " + JSON.stringify(f) + "\n\n").join("") + "data: [DONE]\n\n";
  return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const base = { id: "c1", object: "chat.completion.chunk", created: 0, model: "m" };

function harness(provider: LlmProvider) {
  const settled: Array<{ usage: { prompt_tokens: number; completion_tokens: number }; web?: unknown }> = [];
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async (_id, _a, _m, usage, _mxn, _usd, _s, webTools) => { settled.push({ usage, web: webTools }); },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web, { sleep: async () => undefined });
  return { gateway, settled };
}

const ask = (): ChatRequest => ({
  model: model.public.id, stream: true,
  messages: [{ role: "user", content: "hola" }],
  tools: serverToolDefinitions,
});

function contentFrames(text: string): string[] {
  const frames: string[] = [];
  for (const raw of text.split("\n\n")) {
    for (const line of raw.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const chunk = JSON.parse(data);
        if (chunk.choices?.[0]?.delta?.content) frames.push(chunk.choices[0].delta.content);
      } catch { /* clabe402 events */ }
    }
  }
  return frames;
}

test("F3 sin herramientas: el texto llega en varios frames (token por token), no sintetizado al final", async () => {
  const provider: LlmProvider = {
    async complete() {
      return sse([
        { ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { content: "Ho" }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { content: "la" }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { content: " mundo" }, finish_reason: "stop" }] },
        { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 } },
      ]);
    },
  };
  const { gateway, settled } = harness(provider);
  const response = await gateway.run("a", model, ask(), {});
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.deepEqual(contentFrames(text), ["Ho", "la", " mundo"]);
  assert.equal(settled.length, 1, "una sola liquidación");
  assert.deepEqual(settled[0]!.usage, { prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 });
});

function toolCallNames(text: string): string[] {
  const names: string[] = [];
  for (const raw of text.split("\n\n")) {
    for (const line of raw.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const chunk = JSON.parse(data);
        for (const tc of chunk.choices?.[0]?.delta?.tool_calls ?? []) {
          if (tc.function?.name) names.push(tc.function.name);
        }
      } catch { /* events */ }
    }
  }
  return names;
}

test("G2 preámbulo + web_search: se ejecuta en el gateway, no llega tool_calls del servidor y hay respuesta final", async () => {
  let call = 0;
  const provider: LlmProvider = {
    async complete() {
      call++;
      if (call === 1) {
        return sse([
          { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "Voy a buscar eso." }, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "web_search", arguments: "{\"query\":\"clima\"}" } }] }, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
          { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
        ]);
      }
      return sse([
        { ...base, choices: [{ index: 0, delta: { content: "Soleado." }, finish_reason: "stop" }] },
        { ...base, choices: [], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } },
      ]);
    },
  };
  const { gateway, settled } = harness(provider);
  const response = await gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.equal(call, 2, "hubo segunda ronda tras ejecutar la búsqueda");
  assert.deepEqual(contentFrames(text), ["Voy a buscar eso.", "Soleado."], "preámbulo visible (opción a) y respuesta final");
  assert.deepEqual(toolCallNames(text), [], "ningún tool_calls de herramienta del servidor llega al cliente");
  const finishes = text.split("\n").filter((line) => line.startsWith("data: {"))
    .flatMap((line) => (JSON.parse(line.slice(6)) as { choices?: Array<{ finish_reason?: string | null }> }).choices ?? [])
    .map((choice) => choice.finish_reason).filter(Boolean);
  assert.deepEqual(finishes, ["stop"], "un solo finish_reason: el de la ronda final");
  assert.match(text, /"type":"tool_start","name":"web_search"/);
  assert.equal(settled.length, 1);
  assert.deepEqual(settled[0]!.usage, { prompt_tokens: 30, completion_tokens: 10, total_tokens: 40 });
});

test("G2 una ronda con solo herramientas del cliente se reenvía tal cual", async () => {
  let call = 0;
  const provider: LlmProvider = {
    async complete() {
      call++;
      return sse([
        { ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "cb", type: "function", function: { name: "Bash", arguments: "{\"command\":\"ls\"}" } }] }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        { ...base, choices: [], usage: { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 } },
      ]);
    },
  };
  const { gateway, settled } = harness(provider);
  const request: ChatRequest = {
    ...ask(),
    tools: [
      { type: "function", function: { name: "Bash", parameters: { type: "object" } } },
      ...serverToolDefinitions,
    ],
  };
  const response = await gateway.run("a", model, request, {});
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.equal(call, 1, "sin segunda ronda: es del cliente");
  assert.deepEqual(toolCallNames(text), ["Bash"]);
  assert.equal(settled.length, 1);
  assert.deepEqual(settled[0]!.usage, { prompt_tokens: 12, completion_tokens: 6, total_tokens: 18 });
});

test("F3 con herramientas y eventos: tool_start, texto en vivo, sources y una sola liquidación agregada", async () => {
  let call = 0;
  const provider: LlmProvider = {
    async complete(request) {
      call++;
      if (call === 1) {
        assert.equal(request.stream, true, "la ronda de herramientas también se pide en streaming");
        return sse([
          { ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "web_search", arguments: "{\"query\":\"clima\"}" } }] }, finish_reason: null }] },
          { ...base, choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
          { ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
        ]);
      }
      return sse([
        { ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { content: "Solea" }, finish_reason: null }] },
        { ...base, choices: [{ index: 0, delta: { content: "do hoy." }, finish_reason: "stop" }] },
        { ...base, choices: [], usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24 } },
      ]);
    },
  };
  const { gateway, settled } = harness(provider);
  const response = await gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /"type":"tool_start","name":"web_search"/);
  assert.deepEqual(contentFrames(text), ["Solea", "do hoy."]);
  assert.match(text, /"type":"sources"/);
  assert.ok(text.indexOf('"type":"sources"') < text.indexOf("[DONE]"));
  assert.equal(settled.length, 1);
  assert.deepEqual(settled[0]!.usage, { prompt_tokens: 30, completion_tokens: 9, total_tokens: 39 }, "uso agregado de ambas rondas");
  assert.equal((settled[0]!.web as { webToolCalls: number }).webToolCalls, 1);
});

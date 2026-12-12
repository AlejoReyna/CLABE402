import assert from "node:assert/strict";
import { test } from "node:test";
import type { Usage } from "@refillmx/shared";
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

const ask = (): ChatRequest => ({
  model: model.public.id, stream: true,
  messages: [{ role: "user", content: "hola" }],
  tools: serverToolDefinitions,
});

function sse(frames: unknown[], delayMs = 0): Response {
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (const frame of frames) {
        if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
        controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify(frame) + "\n\n"));
      }
      controller.enqueue(new TextEncoder().encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  id: "x", object: "chat.completion.chunk", created: 0, model: "m",
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const usageFrame = (p: number, c: number) => ({
  id: "x", object: "chat.completion.chunk", created: 0, model: "m", choices: [],
  usage: { prompt_tokens: p, completion_tokens: c, total_tokens: p + c },
});

function harness(provider: LlmProvider) {
  const settled: Array<{ usage: Usage; web?: { webToolCalls: number } }> = [];
  let releases = 0;
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined,
    release: async () => { releases++; },
    settle: async (_id, _a, _m, usage, _mxn, _usd, _s, webTools) => { settled.push({ usage, web: webTools }); },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web, { sleep: async () => undefined });
  return { gateway, settled, releases: () => releases };
}

async function readUntil(body: ReadableStream<Uint8Array>, needle: string) {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  let text = "";
  while (!text.includes(needle)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
  }
  return { reader, text };
}

test("G1 leer el texto completo y cancelar antes de liquidar cobra lo generado, no $0 ni el total", async () => {
  const provider: LlmProvider = {
    async complete() {
      return sse([
        chunk({ content: "Respuesta " }),
        chunk({ content: "completa y útil." }),
        chunk({}, "stop"),
        usageFrame(500, 1500),
      ], 80);
    },
  };
  const { gateway, settled, releases } = harness(provider);
  const response = await gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  const { reader, text } = await readUntil(response.body!, "útil");
  assert.match(text, /completa y útil/);
  assert.equal(gateway.cancelStream(streamId, "a"), true);
  await reader.cancel().catch(() => undefined);
  for (let i = 0; i < 200 && settled.length === 0 && releases() === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled.length, 1, "una liquidación, no liberación gratis");
  assert.ok(settled[0]!.usage.completion_tokens > 0, "cobra tokens ya generados");
  assert.ok(settled[0]!.usage.completion_tokens < 1500, "nunca el uso completo que reportaría el proveedor");
  assert.equal(releases(), 0);
});

test("G1 cancelar antes del primer token libera la reserva", async () => {
  let releaseGate: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => { releaseGate = () => resolve(undefined as void); });
  const provider: LlmProvider = {
    async complete() {
      await gate;
      return sse([chunk({ content: "tarde" }, "stop"), usageFrame(500, 1500)]);
    },
  };
  const { gateway, settled, releases } = harness(provider);
  const response = await gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  assert.equal(gateway.cancelStream(streamId, "a"), true);
  releaseGate();
  await response.text().catch(() => "");
  for (let i = 0; i < 200 && releases() === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled.length, 0);
  assert.equal(releases(), 1);
});

test("G1 cancelar tras una ronda de web_search sin texto cobra la búsqueda y los tokens de esa ronda", async () => {
  let releaseFinal: () => void = () => undefined;
  const finalGate = new Promise<void>((resolve) => { releaseFinal = () => resolve(undefined as void); });
  let call = 0;
  const provider: LlmProvider = {
    async complete() {
      call++;
      if (call === 1) {
        return sse([
          chunk({ tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "web_search", arguments: "{\"query\":\"clima\"}" } }] }),
          chunk({}, "tool_calls"),
          usageFrame(10, 5),
        ]);
      }
      await finalGate;
      return sse([chunk({ content: "Soleado." }, "stop"), usageFrame(20, 900)]);
    },
  };
  const { gateway, settled, releases } = harness(provider);
  const response = await gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  const { reader } = await readUntil(response.body!, "tool_start");
  assert.equal(gateway.cancelStream(streamId, "a"), true);
  assert.equal(gateway.cancelStream(streamId, "a"), true, "segundo cancel: no-op");
  await reader.cancel().catch(() => undefined);
  releaseFinal();
  for (let i = 0; i < 200 && settled.length === 0 && releases() === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled.length, 1, "una sola liquidación");
  assert.equal(settled[0]!.web?.webToolCalls, 1, "la búsqueda ejecutada se cobra");
  assert.ok(settled[0]!.usage.completion_tokens > 0, "y los tokens ya producidos");
  assert.ok(settled[0]!.usage.completion_tokens < 900);
  assert.equal(releases(), 0);
});

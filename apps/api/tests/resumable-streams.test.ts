import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatGateway, ResumableStreams } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import { fixture } from "./fixture.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const model = catalog(fx, 1_200_000n)[0]!;
const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 20_000 };

const web: WebSearchProvider = {
  async search() { return [{ title: "Clima hoy", url: "https://example.com/clima", snippet: "Soleado" }]; },
  async fetch(url) { return { url, text: "x" }; },
};

async function readFrames(body: ReadableStream<Uint8Array>, until: (text: string) => boolean, timeoutMs = 5_000) {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
  let text = "";
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && !until(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += value;
  }
  return { reader, text };
}

test("T8 desconexión a mitad: el upstream no se aborta, se reanuda sin duplicar y cobra una vez", async () => {
  let releaseFinal: () => void = () => undefined;
  const finalGate = new Promise<void>((resolve) => { releaseFinal = () => resolve(undefined as void); });
  let providerSignal: AbortSignal | undefined;
  let call = 0;
  const provider: LlmProvider = {
    async complete(_request, _model, _max, signal) {
      providerSignal = signal;
      call++;
      if (call === 1) {
        return Response.json({
          choices: [{
            index: 0, finish_reason: "tool_calls",
            message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima" }) } }] },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      }
      await finalGate;
      return Response.json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Soleado hoy." } }],
        usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
      });
    },
  };
  let settles = 0;
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async () => { settles++; },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web);
  const request: ChatRequest = {
    model: model.public.id, stream: true,
    messages: [{ role: "user", content: "¿clima?" }],
    tools: serverToolDefinitions,
  };
  const response = await gateway.run("acct-1", model, request, { clabe402Events: true, liveEligible: true });
  assert.equal(response.status, 200);
  const streamId = response.headers.get("X-Clabe402-Stream-Id");
  assert.ok(streamId, "la respuesta anuncia su stream id");
  const first = await readFrames(response.body!, (t) => t.includes("tool_start"));
  assert.match(first.text, /tool_start/);
  await first.reader.cancel(); // el chat se desconecta a mitad
  assert.equal(providerSignal?.aborted, false, "el upstream no se abortó al desconectar");
  releaseFinal();
  for (let i = 0; i < 100 && settles === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(settles, 1, "cobro exactamente una vez");
  assert.equal(gateway.resumeStream(streamId!, "otra-cuenta", 0), null, "otra cuenta no puede leerlo");
  const resumed = gateway.resumeStream(streamId!, "acct-1", 1)!;
  const rest = await resumed.text();
  assert.match(rest, /Soleado hoy/);
  assert.match(rest, /\[DONE\]/);
  assert.equal((rest.match(/Soleado hoy/g) ?? []).length, 1, "sin duplicar texto");
  assert.equal(gateway.resumeStream("no-existe", "acct-1", 0), null);
});

test("F4 límites: expulsa la respuesta más vieja al pasar el máximo", () => {
  const store = new ResumableStreams(60_000, 2, 1_024, () => 1_000);
  const a = store.create("acct");
  store.create("acct");
  const c = store.create("acct");
  assert.equal(store.get(a.id), undefined, "la más vieja fue expulsada");
  assert.ok(store.get(c.id));
});

test("F4 TTL: cuenta desde el último frame, no desde la creación", () => {
  let now = 0;
  const store = new ResumableStreams(300_000, 200, 1_024, () => now);
  const encoder = new TextEncoder();
  const record = store.create("acct");
  now = 240_000; // 4 min después: llega un frame
  store.append(record, "data: hola\n\n", encoder);
  now = 360_000; // 6 min desde la creación, 2 min desde el último frame: sigue viva
  assert.ok(store.get(record.id));
  now = 240_000 + 300_001; // 5 min desde el último frame: expiró
  assert.equal(store.get(record.id), undefined);
});

test("F4 corte por tamaño: reanudar devuelve 410 stream_not_resumable, no un hueco silencioso", async () => {
  const provider: LlmProvider = {
    async complete() {
      return Response.json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "x".repeat(5_000) } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    },
  };
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async () => undefined,
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web, { resumableMaxBytes: 300 });
  const response = await gateway.run("acct-1", model, {
    model: model.public.id, stream: true,
    messages: [{ role: "user", content: "hola" }],
    tools: serverToolDefinitions,
  }, { clabe402Events: true, liveEligible: true });
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  await response.text();
  const resumed = gateway.resumeStream(streamId, "acct-1", 0);
  assert.ok(resumed);
  assert.equal(resumed.status, 410);
  assert.match(await resumed.text(), /stream_not_resumable/);
});

test("F2/G1 cancelar: aborta el upstream y cobra lo ya generado, nunca el uso completo del proveedor", async () => {
  let releaseFinal: () => void = () => undefined;
  const finalGate = new Promise<void>((resolve) => { releaseFinal = () => resolve(undefined as void); });
  let providerSignal: AbortSignal | undefined;
  let call = 0;
  const provider: LlmProvider = {
    async complete(_request, _model, _max, signal) {
      providerSignal = signal;
      call++;
      await finalGate; // el proveedor termina igual aunque lo aborten: reportaría uso completo
      return Response.json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "respuesta completa que nadie pidió" } }],
        usage: { prompt_tokens: 100, completion_tokens: 2000, total_tokens: 2100 },
      });
    },
  };
  let settles = 0;
  let releases = 0;
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined,
    release: async () => { releases++; },
    settle: async () => { settles++; },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web);
  const request: ChatRequest = {
    model: model.public.id, stream: true,
    messages: [{ role: "user", content: "hola" }],
    tools: serverToolDefinitions,
  };
  const response = await gateway.run("acct-1", model, request, { clabe402Events: true, liveEligible: true });
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  assert.ok(streamId);
  // Esperar a que el productor haya entrado al proveedor.
  for (let i = 0; i < 100 && call === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(gateway.cancelStream(streamId, "otra-cuenta"), false, "otra cuenta no puede cancelar");
  assert.equal(providerSignal?.aborted, false);
  assert.equal(gateway.cancelStream(streamId, "acct-1"), true);
  assert.equal(providerSignal?.aborted, true, "el proveedor recibió el abort");
  releaseFinal();
  for (let i = 0; i < 100 && settles === 0 && releases === 0; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(settles, 1, "cobra lo ya generado (estimación), nunca gratis");
  assert.equal(releases, 0);
  assert.equal(gateway.resumeStream(streamId, "acct-1", 0), null, "una respuesta detenida no se reanuda");
  assert.equal(gateway.cancelStream(streamId, "acct-1"), true, "cancelar de nuevo es no-op");
  assert.equal(settles, 1);
  assert.equal(releases, 0);
});

test("F2 cancelar después de terminar no hace nada (sin doble cobro)", async () => {
  const provider: LlmProvider = {
    async complete() {
      return Response.json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "listo" } }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    },
  };
  let settles = 0;
  let releases = 0;
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined,
    release: async () => { releases++; },
    settle: async () => { settles++; },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web);
  const response = await gateway.run("acct-1", model, {
    model: model.public.id, stream: true,
    messages: [{ role: "user", content: "hola" }],
    tools: serverToolDefinitions,
  }, { clabe402Events: true, liveEligible: true });
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  await response.text();
  assert.equal(settles, 1);
  assert.equal(gateway.cancelStream(streamId, "acct-1"), true);
  assert.equal(settles, 1, "sin segundo cobro");
  assert.equal(releases, 0);
});

test("T8 HTTP: GET /v1/chat/streams/:id solo para el dueño (404 para otra cuenta)", opts, async (t) => {
  const f = await fixture(false, undefined, undefined, { webSearch: web, harness: { webToolPriceUsdMicros: 8_000n } });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  let releaseFinal: () => void = () => undefined;
  const finalGate = new Promise<void>((resolve) => { releaseFinal = () => resolve(undefined as void); });
  f.state.onChatCompletion = (body) => {
    const messages = body.messages as Array<{ role: string }>;
    if (!messages.some((m) => m.role === "tool")) {
      return Response.json({
        choices: [{
          index: 0, finish_reason: "tool_calls",
          message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima" }) } }] },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    const encoder = new TextEncoder();
    const gated = new ReadableStream<Uint8Array>({
      async start(controller) {
        await finalGate;
        controller.enqueue(encoder.encode(JSON.stringify({
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Soleado hoy." } }],
          usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
        })));
        controller.close();
      },
    });
    return new Response(gated, { headers: { "Content-Type": "application/json" } });
  };
  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json", "X-Clabe402-Events": "1" },
    body: JSON.stringify({
      model: "qwen3.6-35b-a3b", stream: true,
      messages: [{ role: "user", content: "¿clima?" }],
      tools: serverToolDefinitions,
    }),
  });
  assert.equal(response.status, 200);
  const streamId = response.headers.get("X-Clabe402-Stream-Id");
  assert.ok(streamId);
  const first = await readFrames(response.body!, (t) => t.includes("tool_start"));
  assert.match(first.text, /tool_start/);
  await first.reader.cancel();
  releaseFinal();
  const other = await f.session();
  const forbidden = await fetch(`${f.url}/v1/chat/streams/${streamId}?after=1`, { headers: other.headers });
  assert.equal(forbidden.status, 404);
  const resumed = await fetch(`${f.url}/v1/chat/streams/${streamId}?after=1`, { headers: user.headers });
  assert.equal(resumed.status, 200);
  const rest = await resumed.text();
  assert.match(rest, /Soleado hoy/);
  assert.match(rest, /\[DONE\]/);
  const { rows } = await f.store.pool.query(
    "SELECT count(*) AS n FROM ledger_entries WHERE account_id = $1 AND type = 'USAGE_LLM'", [user.id]);
  assert.equal(Number(rows[0].n), 1, "un solo cargo en el ledger");
});

test("F2 HTTP: POST /v1/chat/streams/:id/cancel solo para el dueño (404 para otra cuenta)", opts, async (t) => {
  const f = await fixture(false, undefined, undefined, { webSearch: web, harness: { webToolPriceUsdMicros: 8_000n } });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 5_000_000n);
  let releaseFinal: () => void = () => undefined;
  const finalGate = new Promise<void>((resolve) => { releaseFinal = () => resolve(undefined as void); });
  f.state.onChatCompletion = (body) => {
    const messages = body.messages as Array<{ role: string }>;
    if (!messages.some((m) => m.role === "tool")) {
      return Response.json({
        choices: [{
          index: 0, finish_reason: "tool_calls",
          message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima" }) } }] },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    const encoder = new TextEncoder();
    const gated = new ReadableStream<Uint8Array>({
      async start(controller) {
        await finalGate;
        controller.enqueue(encoder.encode(JSON.stringify({
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Soleado hoy." } }],
          usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
        })));
        controller.close();
      },
    });
    return new Response(gated, { headers: { "Content-Type": "application/json" } });
  };
  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json", "X-Clabe402-Events": "1" },
    body: JSON.stringify({
      model: "qwen3.6-35b-a3b", stream: true,
      messages: [{ role: "user", content: "¿clima?" }],
      tools: serverToolDefinitions,
    }),
  });
  assert.equal(response.status, 200);
  const streamId = response.headers.get("X-Clabe402-Stream-Id")!;
  const other = await f.session();
  const forbidden = await fetch(`${f.url}/v1/chat/streams/${streamId}/cancel`, { method: "POST", headers: other.headers });
  assert.equal(forbidden.status, 404);
  const cancelled = await fetch(`${f.url}/v1/chat/streams/${streamId}/cancel`, { method: "POST", headers: user.headers });
  assert.equal(cancelled.status, 200);
  releaseFinal();
  await response.text().catch(() => "");
  const { rows } = await f.store.pool.query(
    "SELECT count(*) AS n FROM ledger_entries WHERE account_id = $1 AND type = 'USAGE_LLM'", [user.id]);
  assert.equal(Number(rows[0].n), 1, "G1: cancelado cobra lo ya generado (la búsqueda y la estimación), una sola vez");
  const resume = await fetch(`${f.url}/v1/chat/streams/${streamId}?after=0`, { headers: user.headers });
  assert.equal(resume.status, 404, "una respuesta detenida no se reanuda");
});

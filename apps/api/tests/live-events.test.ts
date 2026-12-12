import assert from "node:assert/strict";
import { test } from "node:test";
import OpenAI from "openai";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import { fixture } from "./fixture.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const model = catalog(fx, markup)[0]!;
const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 20_000 };

function replies(): Array<Record<string, unknown>> {
  return [
    {
      choices: [{
        index: 0, finish_reason: "tool_calls",
        message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima CDMX" }) } }] },
      }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    },
    {
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Soleado según la fuente." } }],
      usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
    },
  ];
}

function unitGateway() {
  let call = 0;
  const seq = replies();
  const provider: LlmProvider = {
    async complete() {
      const reply = seq[Math.min(call++, seq.length - 1)]!;
      return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", ...reply });
    },
  };
  const web: WebSearchProvider = {
    async search() { return [{ title: "Clima hoy", url: "https://example.com/clima", snippet: "Soleado" }]; },
    async fetch(url) { return { url, title: "Página", text: "x" }; },
  };
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async () => undefined,
  };
  return new ChatGateway(ledger, provider, async () => null, fx, markup, 100_000n,
    { searchEnabled: true }, web);
}

const ask = (stream: boolean): ChatRequest => ({
  model: model.public.id, stream,
  messages: [{ role: "user", content: "¿clima hoy?" }],
  tools: serverToolDefinitions,
});

test("T5 con X-Clabe402-Events: tool_start, sources y luego los frames normales", async () => {
  const response = await unitGateway().run("acct", model, ask(true),
    { clabe402Events: true, liveEligible: true });
  assert.equal(response.status, 200);
  const text = await response.text();
  const start = text.indexOf('"type":"tool_start"');
  const sources = text.indexOf('"type":"sources"');
  const answer = text.indexOf("Soleado según la fuente.");
  assert.ok(start > -1, "frame tool_start presente");
  // F3: la ronda final se transmite en vivo, así que el contenido llega antes que sources,
  // que se emite al cerrar (antes del usage y de [DONE]).
  assert.ok(answer > start, "la respuesta va después de tool_start");
  assert.ok(sources > start, "sources después de tool_start");
  assert.ok(sources < text.indexOf("[DONE]"), "sources antes de [DONE]");
  assert.match(text, /"query":"clima CDMX"/);
  assert.match(text, /"url":"https:\/\/example\.com\/clima"/);
  assert.match(text, /\[DONE\]/);
});

test("Actividad: cada tool_start se cierra con un tool_end del mismo id, sin el resultado de la herramienta", async () => {
  const response = await unitGateway().run("acct", model, ask(true),
    { clabe402Events: true, liveEligible: true });
  const events = (await response.text()).split("\n")
    .filter((line) => line.startsWith("data: {") && line.includes("clabe402.event"))
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);
  const start = events.find((e) => e.type === "tool_start");
  const end = events.find((e) => e.type === "tool_end");
  assert.ok(start && end, "tool_start y tool_end presentes");
  assert.equal(end.id, start.id);
  assert.equal(end.name, "web_search");
  assert.equal(end.ok, true);
  assert.equal(end.results, 1);
  assert.equal(end.live, true);
  assert.equal(typeof end.ms, "number");
  assert.ok(events.indexOf(end) < events.findIndex((e) => e.type === "sources"), "tool_end antes de sources");
  assert.ok(!JSON.stringify(end).includes("Soleado"), "tool_end no lleva el contenido del resultado");
});

test("T5 sin cabecera: comportamiento idéntico al actual, sin frames clabe402", async () => {
  const response = await unitGateway().run("acct", model, ask(true), {});
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.ok(!text.includes("clabe402.event"));
  assert.match(text, /Soleado según la fuente/);
  assert.match(text, /\[DONE\]/);
});

test("T5 cliente oficial openai en streaming sin cabecera: chunks válidos y sin eventos extra", opts, async (t) => {
  const web: WebSearchProvider = {
    async search() { return [{ title: "Clima hoy", url: "https://example.com/clima", snippet: "Soleado" }]; },
    async fetch(url) { return { url, text: "x" }; },
  };
  const f = await fixture(false, undefined, undefined, {
    webSearch: web, harness: { webToolPriceUsdMicros: 8_000n },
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
          message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima" }) } }] },
        }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    }
    return Response.json({
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Soleado." } }],
      usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
    });
  };
  const stream = await user.client.chat.completions.create({
    model: "qwen3.6-35b-a3b", stream: true,
    messages: [{ role: "user", content: "¿clima?" }],
    tools: serverToolDefinitions as never,
  });
  let text = "";
  for await (const chunk of stream) {
    assert.notEqual((chunk as { object?: string }).object, "clabe402.event");
    text += chunk.choices[0]?.delta?.content ?? "";
  }
  assert.equal(text, "Soleado.");
});

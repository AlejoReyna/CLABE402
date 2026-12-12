import assert from "node:assert/strict";
import { test } from "node:test";
import type { Usage } from "@refillmx/shared";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions, WEB_TOOL_LIMIT_NOTICE } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const model = catalog(fx, markup)[0]!;

function toolReply(id: string, name: string, args: Record<string, unknown>) {
  return {
    choices: [{
      index: 0, finish_reason: "tool_calls",
      message: { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function finalReply(text: string) {
  return {
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function harness(replies: Array<Record<string, unknown>>, searches: string[], max = 5) {
  const seen: ChatRequest[] = [];
  let call = 0;
  const provider: LlmProvider = {
    async complete(request) {
      seen.push(structuredClone(request));
      const reply = replies[Math.min(call++, replies.length - 1)]!;
      return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", ...reply });
    },
  };
  const web: WebSearchProvider = {
    async search(query) {
      searches.push(query);
      return [{ title: "T " + query, url: "https://example.com/" + encodeURIComponent(query), snippet: "S" }];
    },
    async fetch(url) { return { url, text: "contenido" }; },
  };
  const settled: Usage[] = [];
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async (_id, _a, _m, usage) => { settled.push(usage); },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, markup, 100_000n,
    { searchEnabled: true }, web, { webSearchMaxPerRequest: max });
  return { gateway, seen, settled };
}

const ask = (): ChatRequest => ({
  model: model.public.id,
  messages: [{ role: "user", content: "busca" }],
  tools: serverToolDefinitions,
});

test("T3 tope: la tercera búsqueda distinta no se ejecuta y el modelo recibe el aviso", async () => {
  const searches: string[] = [];
  const { gateway, seen } = harness([
    toolReply("c1", "web_search", { query: "uno" }),
    toolReply("c2", "web_search", { query: "dos" }),
    toolReply("c3", "web_search", { query: "tres" }),
    finalReply("con lo que hay"),
  ], searches, 2);
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 200);
  assert.deepEqual(searches, ["uno", "dos"]);
  const toolMessages = seen.at(-1)!.messages.filter((m) => m.role === "tool");
  assert.ok(toolMessages.some((m) => String(m.content).includes("max_uses_exceeded")));
  assert.ok(String(toolMessages.at(-1)!.content).includes(WEB_TOOL_LIMIT_NOTICE.slice(0, 40)));
});

test("T3 duplicado: repetir la misma llamada devuelve el resultado previo sin ejecutar", async () => {
  const searches: string[] = [];
  const { gateway, seen } = harness([
    toolReply("c1", "web_search", { query: "Clima CDMX" }),
    toolReply("c2", "web_search", { query: "  clima   cdmx " }),
    finalReply("soleado"),
  ], searches);
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 200);
  assert.deepEqual(searches, ["Clima CDMX"]);
  const secondResult = seen.at(-1)!.messages.filter((m) => m.role === "tool").at(-1)!;
  assert.match(String(secondResult.content), /example\.com/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { money, quote, webToolUnitMxn } from "../src/domain/money.js";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import { fixture } from "./fixture.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const model = catalog(fx, markup)[0]!;
const PRICE_USD = 8_000n;
const unit = webToolUnitMxn(PRICE_USD, fx, markup);

const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 20_000 };

function toolReply(id: string, query: string) {
  return {
    choices: [{
      index: 0, finish_reason: "tool_calls",
      message: { role: "assistant", content: null, tool_calls: [{ id, type: "function", function: { name: "web_search", arguments: JSON.stringify({ query }) } }] },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}
const finalReply = {
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "listo" } }],
  usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
};

import type { Usage } from "@refillmx/shared";
type SettleCall = { usage: Usage; mxn: bigint; usd: bigint; web?: { webToolCalls: number; webToolCostMxn: bigint } };

function unitHarness(replies: Array<Record<string, unknown>>, web: WebSearchProvider, reserveEstimate?: bigint[]) {
  let call = 0;
  const provider: LlmProvider = {
    async complete() {
      const reply = replies[Math.min(call++, replies.length - 1)]!;
      return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", ...reply });
    },
  };
  const settled: SettleCall[] = [];
  const ledger: UsageLedger = {
    reserve: async (_id, _a, estimate) => { reserveEstimate?.push(estimate); return null; },
    emit: async () => undefined, release: async () => undefined,
    settle: async (_id, _a, _m, usage, mxn, usd, _session, webTools) => {
      settled.push({ usage, mxn, usd, web: webTools });
    },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, markup, 100_000n,
    { searchEnabled: true }, web, { webToolPriceUsdMicros: PRICE_USD, webSearchMaxPerRequest: 5 });
  return { gateway, settled };
}

const ask = (): ChatRequest => ({
  model: model.public.id,
  messages: [{ role: "user", content: "busca" }],
  tools: serverToolDefinitions,
});

const plainWeb = (counter: string[]): WebSearchProvider => ({
  async search(query) { counter.push(query); return [{ title: "T", url: "https://example.com", snippet: "S" }]; },
  async fetch(url) { return { url, text: "x" }; },
});

test("T4 liquidación: baja exactamente tokens + N búsquedas ejecutadas, en un solo settle", async () => {
  const searches: string[] = [];
  const { gateway, settled } = unitHarness(
    [toolReply("c1", "uno"), toolReply("c2", "dos"), finalReply], plainWeb(searches));
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 200);
  assert.equal(settled.length, 1);
  const tokenMxn = quote(model.price, 10 + 10 + 20, 5 + 5 + 7, fx, markup).mxn;
  assert.equal(settled[0]!.mxn, tokenMxn + 2n * unit);
  assert.equal(settled[0]!.web?.webToolCalls, 2);
  assert.equal(settled[0]!.web?.webToolCostMxn, 2n * unit);
  assert.ok(unit > 0n);
});

test("T4 caché y duplicados no cobran", async () => {
  const searches: string[] = [];
  const web: WebSearchProvider = {
    async search(query) { searches.push(query); return [{ title: "T", url: "https://example.com", snippet: "S" }]; },
    async searchDetailed(query) {
      searches.push(query);
      // La segunda consulta distinta sale de caché del proveedor: no se cobra.
      return { results: [{ title: "T", url: "https://example.com", snippet: "S" }], charged: query !== "cache" };
    },
    async fetch(url) { return { url, text: "x" }; },
  };
  const { gateway, settled } = unitHarness(
    [toolReply("c1", "uno"), toolReply("c2", "uno"), toolReply("c3", "cache"), finalReply], web);
  await gateway.run("acct", model, ask());
  assert.equal(settled[0]!.web?.webToolCalls, 1, "solo la primera ejecución real cobra");
});

test("T4 reserva de peor caso: 402 si el saldo no cubre tokens + max×precio, sin llamar al upstream", async () => {
  const estimates: bigint[] = [];
  const searches: string[] = [];
  const first = unitHarness([toolReply("c1", "uno"), finalReply], plainWeb(searches), estimates);
  await first.gateway.run("acct", model, ask());
  const required = estimates[0]!;
  assert.ok(required > 0n);

  let upstreamCalls = 0;
  const provider: LlmProvider = {
    async complete() { upstreamCalls++; return Response.json({}); },
  };
  const ledger: UsageLedger = {
    reserve: async () => required - 1n, // saldo insuficiente por un micro
    emit: async () => undefined, release: async () => undefined,
    settle: async () => assert.fail("no debe liquidar"),
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, markup, 100_000n,
    { searchEnabled: true }, plainWeb(searches), { webToolPriceUsdMicros: PRICE_USD, webSearchMaxPerRequest: 5 });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 402);
  assert.equal(upstreamCalls, 0);
});

test("T4/V-05 integración: concurrencia con búsquedas nunca deja saldo negativo y cobra una vez por petición", opts, async (t) => {
  const searches: string[] = [];
  const web: WebSearchProvider = {
    async search(query) { searches.push(query); return [{ title: "T", url: "https://example.com", snippet: "S" }]; },
    async fetch(url) { return { url, text: "x" }; },
  };
  const f = await fixture(false, undefined, undefined, { webSearch: web, harness: { webToolPriceUsdMicros: PRICE_USD } });
  t.after(f.close);
  const user = await f.session();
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
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "soleado" } }],
      usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
    });
  };
  // Saldo para cubrir exactamente UNA reserva de peor caso (tokens predichos + 5×precio).
  const input = { model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "busca el clima" }], tools: serverToolDefinitions };
  const promptBudget = Buffer.byteLength(JSON.stringify(input)) * 2 + 512;
  const predicted = quote(model.price, promptBudget, 1024, fx, markup).mxn;
  const required = (predicted > 100_000n ? predicted : 100_000n) + 5n * unit;
  await f.seed(user.id, required);
  const send = () => fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const responses = await Promise.all([send(), send(), send(), send(), send()]);
  const statuses = responses.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 200).length, 1, JSON.stringify(statuses));
  assert.equal(statuses.filter((s) => s === 402).length, 4);
  const snapshot = await user.snapshot();
  assert.ok(Number(snapshot.balance_mxn) >= 0, "sin saldo negativo");
  const tokenMxn = quote(model.price, 30, 12, fx, markup).mxn;
  assert.equal(snapshot.balance_mxn, money(required - (tokenMxn + unit)));
  const { rows } = await f.store.pool.query<{ metadata_json: Record<string, unknown>; amount_micros: string }>(
    "SELECT metadata_json, amount_micros FROM ledger_entries WHERE account_id = $1 AND type = 'USAGE_LLM'", [user.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.metadata_json.web_tool_calls, 1);
  assert.ok(BigInt(rows[0]!.amount_micros) === -(tokenMxn + unit));
});

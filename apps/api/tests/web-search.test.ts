import assert from "node:assert/strict";
import { test } from "node:test";
import { HttpWebSearch } from "../src/adapters/web-search.js";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger } from "../src/ports/services.js";
import type { Usage } from "@refillmx/shared";

const KEY = "test-key-no-real";

function fakeFetch(calls: Array<{ url: string; init: RequestInit }>, kind: "search" | "extract") {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    calls.push({ url: href, init: init ?? {} });
    if (kind === "search") {
      return Response.json({
        results: [
          { title: "Uno", url: "https://example.com/uno", content: "resumen uno" },
          { title: "Dos", url: "https://example.com/dos", content: "resumen dos" },
        ],
      });
    }
    return Response.json({ results: [{ url: href, raw_content: "Texto extraído de la página." }], failed_results: [] });
  }) as typeof fetch;
}

test("Tavily search: POST correcto con Authorization Bearer y cuerpo, mapea resultados", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const web = new HttpWebSearch({ apiKey: KEY, fetchFn: fakeFetch(calls, "search") });
  const results = await web.search("clima CDMX", 2);
  assert.equal(results.length, 2);
  assert.deepEqual(results[0], { title: "Uno", url: "https://example.com/uno", snippet: "resumen uno" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.tavily.com/search");
  const headers = (calls[0]!.init.headers ?? {}) as Record<string, string>;
  assert.equal(headers.Authorization, "Bearer " + KEY);
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), { query: "clima CDMX", max_results: 2, search_depth: "basic" });
});

test("Tavily extract: POST a /extract con urls y devuelve texto", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const web = new HttpWebSearch({ apiKey: KEY, fetchFn: fakeFetch(calls, "extract") });
  const page = await web.fetch("https://example.com/articulo");
  assert.equal(page.text, "Texto extraído de la página.");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, "https://api.tavily.com/extract");
  const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
  assert.deepEqual(body.urls, ["https://example.com/articulo"]);
});

test("caché busca/extrae: segundo llamado no pega a Tavily y charged=false; expira a los 15 min", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let now = 1_000_000;
  const web = new HttpWebSearch({ apiKey: KEY, fetchFn: fakeFetch(calls, "search"), now: () => now });
  const first = await web.searchDetailed("Clima  CDMX", 5);
  const second = await web.searchDetailed("clima cdmx", 5);
  assert.equal(first.charged, true);
  assert.equal(second.charged, false);
  assert.equal(calls.length, 1);
  now += 15 * 60_000 + 1;
  const third = await web.searchDetailed("clima cdmx", 5);
  assert.equal(third.charged, true);
  assert.equal(calls.length, 2);
});

test("caché expulsa la entrada más vieja al pasar de 128", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const web = new HttpWebSearch({ apiKey: KEY, fetchFn: fakeFetch(calls, "search"), cacheMaxEntries: 2 });
  await web.searchDetailed("q1", 1);
  await web.searchDetailed("q2", 1);
  await web.searchDetailed("q3", 1);
  const again = await web.searchDetailed("q1", 1);
  assert.equal(again.charged, true, "q1 fue expulsada");
  assert.equal(calls.length, 4);
});

test("sin llave: HttpWebSearch.enabled=false y search/fetch lanzan sin fetchFn", async () => {
  const web = new HttpWebSearch();
  assert.equal(web.enabled, false);
  await assert.rejects(web.search("x"), /WEB_SEARCH_API_KEY/);
  await assert.rejects(web.fetch("https://example.com"), /WEB_SEARCH_API_KEY/);
});

test("fetch valida barato antes de Tavily: http, longitud, localhost e IP privada literal", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const web = new HttpWebSearch({ apiKey: KEY, fetchFn: fakeFetch(calls, "extract") });
  await assert.rejects(web.fetch("http://example.com"), /HTTPS/);
  await assert.rejects(web.fetch("https://example.com/" + "a".repeat(2_010)), /larga/);
  await assert.rejects(web.fetch("https://localhost/admin"), /no público/);
  await assert.rejects(web.fetch("https://127.0.0.1/admin"), /IP no pública/);
  await assert.rejects(web.fetch("https://169.254.169.254/latest"), /IP no pública/);
  assert.equal(calls.length, 0);
});

test("sin proveedor web el gateway no anuncia internet aunque el cliente declare herramientas", async () => {
  const fx = 19_770_000n;
  const model = catalog(fx, 1_200_000n)[0]!;
  const seen: ChatRequest[] = [];
  const provider: LlmProvider = {
    async complete(request) {
      seen.push(structuredClone(request));
      return Response.json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    },
  };
  const settled: Usage[] = [];
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async (_id, _a, _m, usage) => { settled.push(usage); },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, undefined);
  const response = await gateway.run("acct", model, {
    model: model.public.id,
    messages: [{ role: "user", content: "busca el clima" }],
    tools: serverToolDefinitions,
  });
  assert.equal(response.status, 200);
  assert.match(seen[0]!.messages[0]!.content as string, /NO tienes acceso a internet/);
  assert.equal(seen.length, 1, "sin proveedor no hay loop de herramientas");
});

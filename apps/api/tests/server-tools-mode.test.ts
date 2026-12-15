import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatGateway, prefetchQuery } from "../src/application/chat.js";
import { catalog, type ServerToolsMode } from "../src/domain/catalog.js";
import { webToolUnitMxn } from "../src/domain/money.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const base = catalog(fx, markup)[0]!;

function withMode(mode: ServerToolsMode) {
  return { ...base, serverTools: mode };
}

test("catálogo: server_tools por modelo, loop por defecto y expuesto en /v1/models", () => {
  const models = catalog(fx, markup, {
    extraModels: [
      { id: "prefetch-model", upstream: "m1", serverTools: "prefetch" },
      { id: "off-model", upstream: "m2", serverTools: "off" },
      { id: "loop-model", upstream: "m3" },
    ],
  });
  assert.equal(models[0]!.public.server_tools, "loop");
  assert.equal(models[0]!.serverTools, "loop");
  assert.equal(models[1]!.public.server_tools, "prefetch");
  assert.equal(models[2]!.public.server_tools, "off");
  assert.equal(models[3]!.public.server_tools, "loop");
});

function harness(replies: Array<Record<string, unknown>>, searches: string[]) {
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
      return [{ title: "Fuente", url: "https://example.com/fuente", snippet: "Dato fresco" }];
    },
    async fetch(url) { return { url, text: "x" }; },
  };
  const settled: Array<{ web?: { webToolCalls: number; webToolCostMxn: bigint } }> = [];
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async (_id, _a, _m, _u, _mxn, _usd, _s, webTools) => { settled.push({ web: webTools }); },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, markup, 100_000n,
    { searchEnabled: true }, web, { webToolPriceUsdMicros: 8_000n });
  return { gateway, seen, settled };
}

const finalReply = {
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Según la fuente, 21°C." } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

test("T7 prefetch: busca con el último mensaje del usuario, antepone resultados y cobra una búsqueda", async () => {
  const searches: string[] = [];
  const { gateway, seen, settled } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("prefetch"), {
    model: base.public.id,
    messages: [{ role: "user", content: "¿clima en CDMX hoy?" }],
    clabe402_web: true,
  } as ChatRequest);
  assert.equal(response.status, 200);
  assert.deepEqual(searches, ["¿clima en CDMX hoy?"]);
  assert.equal(seen.length, 1, "una sola llamada al modelo (sin loop)");
  const upstream = seen[0]!;
  assert.ok(!JSON.stringify(upstream).includes("clabe402_web"), "clabe402_web no llega al upstream");
  const prefetch = upstream.messages.find((m) => String(m.content).includes("Resultados de búsqueda web"));
  assert.ok(prefetch, "los resultados van antepuestos como mensaje de sistema");
  assert.match(String(prefetch!.content), /example\.com\/fuente/);
  assert.equal(settled[0]!.web?.webToolCalls, 1);
  assert.equal(settled[0]!.web?.webToolCostMxn, webToolUnitMxn(8_000n, fx, markup));
});

test("F5 prefetch: un solo system en la posición 0 y la query va recortada, sin código ni secretos", async () => {
  const longText = "¿Cómo va el clima? " + "palabra ".repeat(400) +
    "\n```python\nprint('secreto-en-codigo')\n```\nMi llave es sk-imaginario1234567890 y sigue el texto ".repeat(3);
  const searches: string[] = [];
  const { gateway, seen } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("prefetch"), {
    model: base.public.id,
    messages: [
      { role: "system", content: "Eres amable." },
      { role: "user", content: longText },
    ],
    clabe402_web: true,
  } as ChatRequest);
  assert.equal(response.status, 200);
  assert.equal(searches.length, 1);
  const query = searches[0]!;
  assert.ok(query.length <= 300, `query de ${query.length} caracteres`);
  assert.ok(!query.includes("```"), "sin bloques de código");
  assert.ok(!query.includes("secreto-en-codigo"));
  assert.ok(!query.includes("sk-imaginario1234567890"), "sin el secreto");
  assert.ok(!query.includes("[secreto oculto]") || query.length <= 300);
  const systems = seen[0]!.messages.map((m, i) => ({ role: m.role, i })).filter((m) => m.role === "system" || m.role === "developer");
  assert.equal(systems.length, 1, "un solo mensaje system");
  assert.equal(systems[0]!.i, 0, "el system va primero");
  const first = String(seen[0]!.messages[0]!.content);
  assert.ok(first.includes("Resultados de búsqueda web"), "los resultados se anexan al primer system");
});

test("F5 prefetchQuery: quita fences, redacta y corta en límite de palabra", () => {
  assert.equal(prefetchQuery("hola\n```js\nx()\n```\nmundo"), "hola mundo");
  assert.equal(prefetchQuery("```\ntodo código"), "");
  assert.ok(!prefetchQuery("usa sk-imaginario1234567890 para entrar").includes("sk-imaginario"));
  const long = prefetchQuery("palabra ".repeat(200));
  assert.ok(long.length <= 300);
  assert.ok(!long.endsWith("palab"), "corte en palabra completa");
});

test("F5 prefetch sin texto útil tras limpiar: no busca ni cobra", async () => {
  const searches: string[] = [];
  const { gateway, settled } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("prefetch"), {
    model: base.public.id,
    messages: [{ role: "user", content: "```python\nprint(1)\n```" }],
    clabe402_web: true,
  } as ChatRequest);
  assert.equal(response.status, 200);
  assert.deepEqual(searches, []);
  assert.equal(settled[0]!.web, undefined);
});

test("T7 loop: sin prefetch implícito si el modelo responde sin señalar vacío", async () => {
  const searches: string[] = [];
  const { gateway, seen, settled } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("loop"), {
    model: base.public.id,
    messages: [{ role: "user", content: "¿Cómo están los Tigres UANL en 2026?" }],
    tools: serverToolDefinitions,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(searches, []);
  assert.equal(seen.length, 1, "una sola llamada sin búsqueda anticipada");
  assert.ok(seen[0]!.messages.every((m) => !String(m.content).includes("Resultados de búsqueda")));
  assert.equal(settled[0]!.web, undefined);
});

test("T7 loop: búsqueda implícita cuando el razonamiento señala vacío y no hubo web_search", async () => {
  const gapReply = {
    choices: [{
      index: 0, finish_reason: "stop",
      message: {
        role: "assistant",
        content: "No tengo datos actualizados del torneo.",
        reasoning_content: "La temporada 2026 es posterior a mi entrenamiento; no dispongo de resultados.",
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  const searches: string[] = [];
  const { gateway, seen, settled } = harness([gapReply, finalReply], searches);
  const response = await gateway.run("acct", withMode("loop"), {
    model: base.public.id,
    messages: [{ role: "user", content: "¿Cómo están los Tigres UANL en 2026?" }],
    tools: serverToolDefinitions,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(searches, ["¿Cómo están los Tigres UANL en 2026?"]);
  assert.equal(seen.length, 2, "segunda ronda tras inyectar resultados");
  assert.match(String(seen[1]!.messages[0]!.content), /Resultados de búsqueda web/);
  assert.equal(settled[0]!.web?.webToolCalls, 1);
});

test("T7 loop: sin búsqueda implícita si el modelo ya llamó web_search", async () => {
  const toolReply = {
    choices: [{
      index: 0, finish_reason: "tool_calls",
      message: {
        role: "assistant", content: null,
        tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "Tigres UANL 2026" }) } }],
      },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  const searches: string[] = [];
  const { gateway, seen, settled } = harness([toolReply, finalReply], searches);
  await gateway.run("acct", withMode("loop"), {
    model: base.public.id,
    messages: [{ role: "user", content: "¿Cómo están los Tigres UANL en 2026?" }],
    tools: serverToolDefinitions,
  });
  assert.deepEqual(searches, ["Tigres UANL 2026"]);
  assert.equal(seen.length, 2);
  assert.ok(!String(seen[0]!.messages[0]!.content).includes("Resultados de búsqueda web obtenidos por el gateway"));
  assert.equal(settled[0]!.web?.webToolCalls, 1);
});

test("T7 loop sin herramientas web: no prefetch implícito", async () => {
  const searches: string[] = [];
  const { gateway, seen, settled } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("loop"), {
    model: base.public.id,
    messages: [{ role: "user", content: "¿clima en CDMX hoy?" }],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(searches, []);
  assert.ok(seen[0]!.messages.every((m) => !String(m.content).includes("Resultados de búsqueda")));
  assert.equal(settled[0]!.web, undefined);
});

test("T7 prefetch sin toggle: no busca y responde directo", async () => {
  const searches: string[] = [];
  const { gateway, seen, settled } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("prefetch"), {
    model: base.public.id,
    messages: [{ role: "user", content: "hola" }],
  });
  assert.equal(response.status, 200);
  assert.deepEqual(searches, []);
  assert.equal(settled[0]!.web, undefined);
  assert.ok(seen[0]!.messages.every((m) => !String(m.content).includes("Resultados de búsqueda")));
});

test("T7 prefetch en vivo: emite tool_start y sources como en T5", async () => {
  const searches: string[] = [];
  const { gateway } = harness([finalReply], searches);
  const response = await gateway.run("acct", withMode("prefetch"), {
    model: base.public.id, stream: true,
    messages: [{ role: "user", content: "¿clima?" }],
    clabe402_web: true,
  } as ChatRequest, { clabe402Events: true, liveEligible: true, clabe402Web: true });
  assert.equal(response.status, 200);
  const text = await response.text();
  assert.match(text, /"type":"tool_start","name":"web_search","query":"¿clima\?"/);
  assert.match(text, /"type":"sources"/);
  assert.match(text, /21°C/);
});

test("T7 off: no ejecuta web aunque el cliente declare las herramientas y las quita del upstream", async () => {
  const searches: string[] = [];
  const toolReply = {
    choices: [{
      index: 0, finish_reason: "tool_calls",
      message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "x" }) } }] },
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
  const { gateway, seen } = harness([toolReply], searches);
  const response = await gateway.run("acct", withMode("off"), {
    model: base.public.id,
    messages: [{ role: "user", content: "busca algo" }],
    tools: serverToolDefinitions,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(searches, []);
  assert.equal(seen.length, 1, "sin loop: la llamada pasa tal cual como tool call del cliente");
  const names = (seen[0]!.tools ?? []).map((t) => t.function.name);
  assert.ok(!names.includes("web_search") && !names.includes("web_fetch"), "web fuera del upstream");
  assert.ok(names.includes("calculate"), "las gratuitas sí quedan");
  assert.match(seen[0]!.messages[0]!.content as string, /NO tienes acceso a internet/);
});

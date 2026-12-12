import assert from "node:assert/strict";
import { test } from "node:test";
import { calculate } from "../src/domain/calculator.js";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { executeServerToolDetailed, serverToolDefinitions } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

test("calculate precedencia y paréntesis", () => {
  assert.equal(calculate("2 + 3 * 4"), 14);
  assert.equal(calculate("(2 + 3) * 4"), 20);
  assert.equal(calculate("10 - 2 - 3"), 5);
  assert.equal(calculate("100 / 10 / 2"), 5);
  assert.equal(calculate("2 * -3"), -6);
  assert.equal(calculate("-2^2"), -4);
});

test("calculate potencia asociativa a la derecha", () => {
  assert.equal(calculate("2^3^2"), 512); // 2^(3^2), no (2^3)^2=64
  assert.equal(calculate("2^-2"), 0.25);
});

test("calculate funciones, decimales y módulo", () => {
  assert.equal(calculate("sqrt(16)"), 4);
  assert.equal(calculate("abs(-5)"), 5);
  assert.equal(calculate("round(2.6)"), 3);
  assert.equal(calculate("floor(2.9)"), 2);
  assert.equal(calculate("ceil(2.1)"), 3);
  assert.equal(calculate("min(3, 1, 2)"), 1);
  assert.equal(calculate("max(3, 1, 2)"), 3);
  assert.ok(Math.abs(calculate("log(1000)") - 3) < 1e-9);
  assert.ok(Math.abs(calculate("ln(exp(2))") - 2) < 1e-9);
  assert.ok(Math.abs(calculate("1.5 * 2 + .5") - 3.5) < 1e-9);
  assert.equal(calculate("10 % 3"), 1);
});

test("calculate errores claros", () => {
  assert.throws(() => calculate("1/0"), /División entre cero/);
  assert.throws(() => calculate("5%0"), /cero/);
  assert.throws(() => calculate("sqrt(-1) + x"), /no soportada|negativo/);
  assert.throws(() => calculate("2 +"), /número/);
  assert.throws(() => calculate("(2+3"), /paréntesis/);
  assert.throws(() => calculate("2 + 3)"), /Sobran/);
  assert.throws(() => calculate("1".repeat(201)), /200 caracteres/);
});

test("calculate entradas maliciosas no ejecutan código", () => {
  for (const bad of ["constructor", "process.exit()", "__proto__", "globalThis", "sqrt.constructor", "eval(1)", "1;2", "[1,2][0]"]) {
    assert.throws(() => calculate(bad), Error, bad);
  }
});

test("current_time: ISO local, UTC y día en español con reloj fijo", async () => {
  const now = new Date("2026-12-10T18:30:00Z"); // jueves; CDMX (UTC-6) 12:30
  const exec = await executeServerToolDetailed(undefined, "current_time", "{}", { now });
  const body = JSON.parse(exec.text) as Record<string, string>;
  assert.equal(body.timezone, "America/Mexico_City");
  assert.equal(body.local_iso, "2026-12-10T12:30:00");
  assert.equal(body.utc_iso, "2026-12-10T18:30:00.000Z");
  assert.equal(body.weekday, "jueves");
  assert.equal(exec.charged, false);
  const madrid = await executeServerToolDetailed(undefined, "current_time",
    JSON.stringify({ timezone: "Europe/Madrid" }), { now });
  assert.match(madrid.text, /"timezone":"Europe\/Madrid"/);
});

test("current_time zona inválida: error claro, sin ejecutar", async () => {
  const exec = await executeServerToolDetailed(undefined, "current_time",
    JSON.stringify({ timezone: "Marte/Olimpo" }));
  assert.match(exec.text, /Zona horaria inválida/);
  assert.equal(exec.failed, true);
});

const webNever: WebSearchProvider = {
  async search() { throw new Error("no debe buscar"); },
  async fetch() { throw new Error("no debe leer"); },
};

test("calculate vía herramienta: resultado JSON y gratis", async () => {
  const exec = await executeServerToolDetailed(webNever, "calculate",
    JSON.stringify({ expression: "sqrt(144) + 2^3" }));
  assert.deepEqual(JSON.parse(exec.text), { expression: "sqrt(144) + 2^3", result: 20 });
  assert.equal(exec.charged, false);
  assert.equal(exec.webExecuted, false);
});

test("loop: calculate funciona sin proveedor web y no cuenta en el tope de búsqueda", async () => {
  const fx = 19_770_000n;
  const model = catalog(fx, 1_200_000n)[0]!;
  const seen: ChatRequest[] = [];
  let call = 0;
  const replies: Array<Record<string, unknown>> = [
    {
      choices: [{
        index: 0, finish_reason: "tool_calls",
        message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "calculate", arguments: JSON.stringify({ expression: "15*1.16" }) } }] },
      }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    },
    {
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Son 17.4." } }],
      usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
    },
  ];
  const provider: LlmProvider = {
    async complete(request) {
      seen.push(structuredClone(request));
      return Response.json({ id: "c", object: "chat.completion", created: 0, model: "m", ...replies[Math.min(call++, 1)]! });
    },
  };
  const settled: Array<{ mxn: bigint; web?: unknown }> = [];
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined,
    settle: async (_id, _a, _m, _u, mxn, _usd, _s, web) => { settled.push({ mxn, web }); },
  };
  // Sin proveedor web (undefined): calculate igual corre.
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n, {}, undefined);
  const response = await gateway.run("acct", model, {
    model: model.public.id,
    messages: [{ role: "user", content: "¿cuánto es 15 con IVA?" }],
    tools: serverToolDefinitions,
  });
  assert.equal(response.status, 200);
  assert.equal(seen.length, 2, "hubo loop aunque no haya Tavily");
  assert.match(String(seen[1]!.messages.at(-1)!.content), /17\.4/);
  assert.equal(settled[0]!.web, undefined, "calculate no cobra");
});

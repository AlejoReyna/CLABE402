import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { catalog } from "../src/domain/catalog.js";
import { SCALE, quote, webToolUnitMxn } from "../src/domain/money.js";
import { RECHARGES_MXN, TYPICAL_MIX, publicPricing, tokensForAmount } from "../src/domain/pricing.js";
import { fixture } from "./fixture.js";

const fx = 19_770_000n;
const markup = 1_200_000n;

type Pricing = ReturnType<typeof publicPricing>;

let env: Awaited<ReturnType<typeof fixture>>;
let gated: Awaited<ReturnType<typeof fixture>>;
before(async () => {
  env = await fixture(true);
  gated = await fixture(false, undefined, undefined, { inviteRequired: true });
});
after(async () => {
  await env.close();
  await gated.close();
});

test("tokens por recarga: la cifra es la más grande que el cobro real deja pagar con ese monto", () => {
  const prices = [
    { input: 400_000n, output: 1_200_000n },
    { input: 150_000n, output: 4_800_000n },
    { input: 1_200_000n, output: 3_600_000n },
  ];
  for (const price of prices) {
    for (const amount of [...RECHARGES_MXN, 0.5, 7, 123]) {
      const micros = BigInt(Math.round(amount * 1_000_000));
      const r = tokensForAmount(price, micros, fx, markup);
      assert.equal(r.input_tokens / TYPICAL_MIX.input, r.output_tokens / TYPICAL_MIX.output);
      assert.ok(quote(price, r.input_tokens, r.output_tokens, fx, markup).mxn <= micros, "no se pasa del monto");
      assert.ok(quote(price, r.input_tokens + TYPICAL_MIX.input, r.output_tokens + TYPICAL_MIX.output, fx, markup).mxn > micros);
      assert.ok(quote(price, 0, r.output_only_tokens, fx, markup).mxn <= micros);
      assert.ok(quote(price, 0, r.output_only_tokens + 1, fx, markup).mxn > micros);
    }
  }
});

test("sin modelos administrados: Bedrock no aparece; la GPU de EC2 dice cuánto cuesta y cuándo se paga sola", () => {
  const models = catalog(fx, markup, {
    secondaryModel: { id: "qwen3-next-80b-a3b", upstream: "qwen.qwen3-next-80b-a3b", runtime: { hosting: "managed" } },
    extraModels: [{ id: "gemma-4", upstream: "google/gemma-4", runtime: { hosting: "dedicated", provider: "Google Cloud Run" } }],
  });
  const body = publicPricing(models, fx, markup, 8_000n);
  assert.deepEqual(body.models.map((m) => m.id), ["qwen3.6-35b-a3b", "gemma-4"]);
  assert.doesNotMatch(JSON.stringify(body), /bedrock|qwen3-next/i);
  const [gpu, gemma] = body.models;
  assert.deepEqual(gpu!.cost, {
    kind: "gpu_hour", instance: "g6e.xlarge", region: "us-east-2", usd_per_hour: "1.861", mxn_per_hour: "36.791970",
    break_even_output_tokens_per_hour: 1_292_361, break_even_output_tokens_per_second: 359,
  });
  assert.equal(gemma!.cost, undefined, "sin costo publicado no se inventa uno");
  assert.equal(gemma!.served_on, "Google Cloud Run");
  assert.deepEqual(gpu!.mxn_per_million, { input: "9.489600", output: "28.468800" });
  assert.equal(gpu!.recharges.find((r) => r.amount_mxn === 20)!.tokens, 1_405_044);
  assert.equal(body.web_tool.mxn_per_call, "0.189792");
  assert.equal(body.web_tool.mxn_per_call, (Number(webToolUnitMxn(8_000n, fx, markup)) / 1e6).toFixed(6));
  assert.match(body.rounding, /redondeado/);
  assert.ok(body.sources.every((s) => s.url.startsWith("https://aws.amazon.com/")));
});

test("GET /v1/public/pricing es público aunque el sitio pida voucher, y no pide llave", async () => {
  const response = await fetch(gated.url + "/v1/public/pricing");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control") ?? "", /max-age=300/);
  const body = await response.json() as Pricing;
  assert.deepEqual(body.recharges_mxn, [10, 20, 50]);
  assert.equal((await fetch(gated.url + "/v1/models")).status, 401);
});

test("los precios publicados son los de /v1/models, y gastar los tokens de una recarga cuesta lo que dice", async () => {
  const pricing = await (await fetch(env.url + "/v1/public/pricing")).json() as Pricing;
  const { id, headers, snapshot } = await env.session();
  const listed = await (await fetch(env.url + "/v1/models", { headers })).json() as {
    data: { id: string; pricing_mxn_per_million: { input: string; output: string } }[];
  };
  for (const model of pricing.models) {
    const twin = listed.data.find((m) => m.id === model.id);
    assert.ok(twin, model.id);
    assert.deepEqual(model.mxn_per_million, twin.pricing_mxn_per_million);
  }

  const gpu = pricing.models[0]!;
  const promised = gpu.recharges.find((r) => r.amount_mxn === 20)!;
  await env.seed(id, 20n * SCALE);
  env.state.onChatCompletion = (body) => body.stream ? undefined : Response.json({
    id: "chatcmpl-pricing", object: "chat.completion", created: 0, model: body.model,
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: promised.input_tokens, completion_tokens: promised.output_tokens, total_tokens: promised.tokens },
  });
  try {
    const response = await fetch(env.url + "/v1/chat/completions", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ model: gpu.id, messages: [{ role: "user", content: "hola" }], max_tokens: 16 }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    await response.text();
  } finally {
    env.state.onChatCompletion = undefined;
  }
  const after = await snapshot();
  const left = BigInt(Math.round(Number(after.balance_mxn) * 1_000_000));
  const price = { input: 400_000n, output: 1_200_000n };
  assert.equal(20n * SCALE - left, quote(price, promised.input_tokens, promised.output_tokens, fx, markup).mxn);
  assert.ok(left >= 0n, "la recarga alcanza");
  assert.ok(left < quote(price, TYPICAL_MIX.input, TYPICAL_MIX.output, fx, markup).mxn + 1n);
});

test("la portada (/) muestra la sección de tokens por recarga solo con datos del endpoint", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../../ui/acceso.html", import.meta.url), "utf8");
  const script = await readFile(new URL("../../ui/src/acceso/pricing.ts", import.meta.url), "utf8");
  const section = html.indexOf('<section id="recarga"');
  assert.ok(section > html.indexOf('aria-label="Métodos de acceso anticipado"'), "va después de las tarjetas de acceso");
  assert.ok(section < html.indexOf('<main id="apps-view"'), "dentro de la vista de acceso");
  assert.match(html.slice(section, section + 120), /hidden/, "oculta hasta tener datos");
  assert.match(script, /fetch\("\/v1\/public\/pricing"/);
  assert.match(html, /Cómo lo calculamos/);
  assert.doesNotMatch(html.slice(section), /\d[\d.,]*\s*(millones|mil)\b/);
  assert.doesNotMatch(script, /\d+\.\d{2}\s*(MXN|por millón)/);
});

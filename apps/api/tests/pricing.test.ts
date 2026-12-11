import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { catalog } from "../src/domain/catalog.js";
import { SCALE, quote } from "../src/domain/money.js";
import { DEFAULT_COST_BASIS, RECHARGES_MXN, TYPICAL_MIX, publicPricing, tokensForAmount } from "../src/domain/pricing.js";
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
      // One more mix unit (3 in + 1 out) no longer fits.
      assert.ok(quote(price, r.input_tokens + TYPICAL_MIX.input, r.output_tokens + TYPICAL_MIX.output, fx, markup).mxn > micros);
      assert.ok(quote(price, 0, r.output_only_tokens, fx, markup).mxn <= micros);
      assert.ok(quote(price, 0, r.output_only_tokens + 1, fx, markup).mxn > micros);
    }
  }
});

test("el costo de AWS: la GPU dice cuántos tokens por segundo la pagan y Bedrock su margen por token", () => {
  const models = catalog(fx, markup, {
    secondaryModel: { id: "qwen3-next-80b-a3b", upstream: "qwen.qwen3-next-80b-a3b", inputUsd: "0.40", outputUsd: "1.20",
      runtime: { hosting: "managed" } },
  });
  const body = publicPricing(models, fx, markup, DEFAULT_COST_BASIS);
  const [gpu, bedrock] = body.models;
  assert.equal(gpu!.hosting, "dedicated");
  assert.deepEqual(gpu!.cost, {
    kind: "gpu_hour", instance: "g6e.xlarge", region: "us-east-2", usd_per_hour: "1.861", mxn_per_hour: "36.791970",
    break_even_output_tokens_per_hour: 1_292_361, break_even_output_tokens_per_second: 359,
    idle_minutes: 10, cold_start_minutes: 2.5, mxn_per_unused_start: "7.664994",
  });
  assert.equal(bedrock!.hosting, "managed");
  assert.deepEqual(bedrock!.cost, {
    kind: "per_token", usd_per_million: { input: "0.15", output: "1.20" },
    mxn_per_million: { input: "2.965500", output: "23.724000" }, margin_percent: { input: 220, output: 20 },
  });
  assert.equal(gpu!.recharges.find((r) => r.amount_mxn === 20)!.tokens, 1_405_044);
  assert.ok(body.sources.every((s) => s.url.startsWith("https://aws.amazon.com/")));
});

test("GET /v1/public/pricing es público aunque el sitio pida voucher, y no pide llave", async () => {
  const response = await fetch(gated.url + "/v1/public/pricing");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Cache-Control") ?? "", /max-age=300/);
  const body = await response.json() as Pricing;
  assert.deepEqual(body.recharges_mxn, [10, 20, 50]);
  // The rest of /v1/ stays closed.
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

  // Spend exactly what the landing promises for a 20 MXN recharge on the GPU model, in one request.
  const gpu = pricing.models[0]!;
  const promised = gpu.recharges.find((r) => r.amount_mxn === 20)!;
  await env.seed(id, 20n * SCALE);
  env.state.onChatCompletion = (body) => body.stream ? undefined : Response.json({
    id: "chatcmpl-pricing", object: "chat.completion", created: 0, model: body.model,
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: promised.input_tokens, completion_tokens: promised.output_tokens,
      total_tokens: promised.tokens },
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
  // What is left over is less than one more mix unit of tokens.
  assert.ok(left < quote(price, TYPICAL_MIX.input, TYPICAL_MIX.output, fx, markup).mxn + 1n);
});

test("la portada muestra la sección de tokens por recarga solo con datos del endpoint", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../../ui/public/home.html", import.meta.url), "utf8");
  const section = html.indexOf('<section id="recarga"');
  assert.ok(section > html.indexOf('<section id="sec2"') && section < html.indexOf('<section id="paso3"'),
    "va justo después de la segunda sección");
  assert.match(html.slice(section, section + 120), /hidden>/, "oculta hasta tener datos");
  assert.match(html, /fetch\("\/v1\/public\/pricing"/);
  assert.match(html, /Cómo lo calculamos/);
  // No token figure is hard-coded in the page.
  assert.doesNotMatch(html.slice(section), /\d[\d.,]*\s*(millones de tokens|mil tokens)/);
});

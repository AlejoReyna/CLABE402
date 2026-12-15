import assert from "node:assert/strict";
import { test } from "node:test";
import { config } from "../src/config.js";
import { chatCatalog, chatPresentation } from "../src/domain/chat-catalog.js";
import { modelIdentityLine } from "../src/domain/identity.js";
import { catalog } from "../src/domain/catalog.js";
import { CONTEXT_ANSWER_RESERVE, estimatePromptTokens, fitsContext } from "../src/domain/model-routing.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const baseEnv = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  PEY_API_KEY: "k",
  PEY_WEBHOOK_SECRET: "whsec_" + Buffer.alloc(24, 1).toString("base64"),
  UPSTREAM_LLM_BASE_URL: "https://gpu.example.com/v1",
  UPSTREAM_LLM_API_KEY: "k",
};
const nemotron = {
  id: "nemotron-3.5-super", label: "Pro · Nemotron 3.5 Super", upstream: "nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-NVFP4",
  baseUrl: "https://nemotron-abc-uc.a.run.app/v1", apiKey: "s1", inputUsd: "0.80", outputUsd: "2.40", maxContext: 65536,
  provider: "Google Cloud Run", gpu: "NVIDIA RTX PRO 6000 96 GB", region: "us-central1",
};
const gemma = {
  id: "gemma-4-26b", label: "Mini · Gemma 4 26B", upstream: "google/gemma-4-26b-a4b-it", baseUrl: "https://gemma-abc-uc.a.run.app/v1",
  apiKey: "s2", inputUsd: "0.20", outputUsd: "0.60", vision: true,
};

test("UPSTREAM_EXTRA_MODELS is optional and parses a JSON list", () => {
  assert.deepEqual(config(baseEnv).UPSTREAM_EXTRA_MODELS, []);
  const parsed = config({ ...baseEnv, UPSTREAM_EXTRA_MODELS: JSON.stringify([nemotron, gemma]) }).UPSTREAM_EXTRA_MODELS;
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.maxContext, 65536);
  assert.equal(parsed[0]!.vision, false, "vision is off unless declared");
  assert.equal(parsed[1]!.vision, true);
});

test("a bad UPSTREAM_EXTRA_MODELS stops the gateway instead of serving a half catalog", () => {
  assert.throws(() => config({ ...baseEnv, UPSTREAM_EXTRA_MODELS: "{no es json" }), /UPSTREAM_EXTRA_MODELS/);
  assert.throws(() => config({ ...baseEnv, UPSTREAM_EXTRA_MODELS: JSON.stringify([{ ...gemma, baseUrl: "http://x" }]) }),
    /UPSTREAM_EXTRA_MODELS/);
});

test("extra models join the catalog after the primary, with their own price, context and identity", () => {
  const models = catalog(fx, markup, {
    extraModels: [
      { ...nemotron, textOnly: true, runtime: { hosting: "dedicated", provider: "Google Cloud Run", gpu: nemotron.gpu, region: "us-central1" } },
      { ...gemma, textOnly: false },
    ],
  });
  assert.deepEqual(models.map((m) => m.public.id), ["qwen3.6-35b-a3b", "nemotron-3.5-super", "gemma-4-26b"]);
  const pro = models[1]!;
  assert.equal(pro.maxContext, 65536);
  assert.equal(pro.public.context_length, 65536);
  assert.equal(pro.textOnly, true);
  assert.equal(pro.runtime?.provider, "Google Cloud Run");
  assert.ok(Number(models[1]!.public.pricing_mxn_per_million.output) > Number(models[0]!.public.pricing_mxn_per_million.output));
  assert.ok(Number(models[2]!.public.pricing_mxn_per_million.output) < Number(models[0]!.public.pricing_mxn_per_million.output));
  assert.equal(models[0]!.maxContext, undefined);
});

test("chat catalog and identity cover Gemma and Qwen extras without commercial tier labels on the wire", () => {
  const models = catalog(fx, markup, { extraModels: [
    { ...gemma, textOnly: false, runtime: { hosting: "dedicated", provider: "Google Cloud Run", region: "us-central1" } },
    { id: "qwen3-1.7b", upstream: "Qwen/Qwen3-1.7B", label: "Nano · Qwen3 1.7B", inputUsd: "0.08", outputUsd: "0.24", maxContext: 16_384 },
  ] });
  const list = chatCatalog(models, { visible: ["gemma-4-26b", "qwen3-1.7b"], default: "gemma-4-26b" }, 2048);
  assert.equal(list.default, "gemma-4-26b");
  assert.equal(list.data.length, 2);
  assert.equal(chatPresentation({ upstream: gemma.upstream, public: { id: gemma.id, label: gemma.label! } }).name, "Gemma 4");
  assert.match(modelIdentityLine(models[1]!, "vLLM"), /modelo Gemma de pesos abiertos de Google/);
  assert.match(modelIdentityLine({ public: { id: "qwen3-1.7b" }, upstream: "Qwen/Qwen3-1.7B" }, "vLLM"), /Tongyi \(Alibaba\)/);
  assert.doesNotMatch(JSON.stringify(list.data), /Mini|Nano/);
});

test("fitsContext keeps room for the answer and counts images as 1k tokens, not their base64", () => {
  const small = { messages: [{ role: "user", content: "hola" }] };
  assert.ok(fitsContext(small, 65536));
  assert.ok(fitsContext(small, undefined), "no limit declared = always fits");
  const long = { messages: [{ role: "user", content: "x".repeat(3.5 * (65536 - CONTEXT_ANSWER_RESERVE) + 100) }] };
  assert.equal(fitsContext(long, 65536), false);
  const image = { messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64," + "A".repeat(4_000_000) } }] }] };
  assert.ok(estimatePromptTokens(image) < 2000);
});

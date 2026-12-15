import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatGateway } from "../src/application/chat.js";
import { config } from "../src/config.js";
import { catalog } from "../src/domain/catalog.js";
import {
  CONVERSATION_MEMORY_LINE, DEFAULT_PROJECT_ABOUT, modelIdentityLine, projectAboutLine, runtimeSystemPrompt,
} from "../src/domain/identity.js";
import type { ChatRequest, LlmProvider, UsageLedger } from "../src/ports/services.js";

const fx = 19_770_000n;
const markup = 1_200_000n;
const model = catalog(fx, markup)[0]!;
const gemma = catalog(fx, markup, { extraModels: [{ id: "gemma-4-26b", upstream: "nvidia/Gemma-4-26B-A4B-NVFP4", label: "Mini · Gemma 4 26B" }] })[1]!;
const runtime = { provider: "Google Cloud Run", searchEnabled: false, now: new Date("2026-12-15T12:00:00Z") };
const baseEnv = {
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  PEY_API_KEY: "k",
  PEY_WEBHOOK_SECRET: "whsec_" + Buffer.alloc(24, 1).toString("base64"),
  UPSTREAM_LLM_BASE_URL: "https://gpu.example.com/v1",
  UPSTREAM_LLM_API_KEY: "k",
};

test("default project text: what Clabe402 solves, how it is paid, the hackathon and its creator, without an age", () => {
  const prompt = runtimeSystemPrompt(gemma, runtime, false);
  assert.match(prompt, /Sobre Clabe402/);
  assert.match(prompt, /tarjeta internacional y cargos en dólares/);
  assert.match(prompt, /CoDi/);
  assert.match(prompt, /MXN/);
  assert.match(prompt, /Hackatón México 2026 de pey/);
  assert.match(prompt, /Alexis Alberto Reyna Sánchez/);
  assert.match(prompt, /https:\/\/github\.com\/AlejoReyna/);
  assert.doesNotMatch(prompt, /\baños\b/);
  assert.match(prompt, /di que no lo sabes en vez de inventarlo/);
  // Billed on every request, and the 1.7B model loses the thread with long prompts: stay near 150 words.
  const words = DEFAULT_PROJECT_ABOUT.split(/\s+/).filter(Boolean).length;
  assert.ok(words >= 100 && words <= 170, `DEFAULT_PROJECT_ABOUT tiene ${words} palabras`);
});

test("the project paragraph comes after identity and conversation memory, and does not replace them", () => {
  for (const each of [model, gemma]) {
    const lines = runtimeSystemPrompt(each, runtime, false).split("\n");
    const identity = lines.indexOf(modelIdentityLine(each, "vLLM"));
    const memory = lines.indexOf(CONVERSATION_MEMORY_LINE);
    const about = lines.findIndex((line) => line.startsWith("Sobre Clabe402"));
    assert.ok(identity > 0 && memory > identity && about === memory + 1, `orden: ${identity}, ${memory}, ${about}`);
    // Asked "who are you", the model still names itself, not the service.
    assert.match(lines[about]!, /si te preguntan quién eres, sigue respondiendo con tu identidad de modelo/);
  }
});

test("PROJECT_ABOUT replaces the default text; blank falls back to it", () => {
  const custom = "Clabe402 es una prueba con texto propio.";
  const prompt = runtimeSystemPrompt(gemma, { ...runtime, about: custom }, false);
  assert.match(prompt, /Clabe402 es una prueba con texto propio\./);
  assert.ok(!prompt.includes(DEFAULT_PROJECT_ABOUT));
  assert.ok(projectAboutLine("   ").includes(DEFAULT_PROJECT_ABOUT));
  assert.ok(projectAboutLine(undefined).includes(DEFAULT_PROJECT_ABOUT));

  assert.equal(config(baseEnv).PROJECT_ABOUT, undefined);
  assert.equal(config({ ...baseEnv, PROJECT_ABOUT: "  " }).PROJECT_ABOUT, undefined);
  assert.equal(config({ ...baseEnv, PROJECT_ABOUT: ` ${custom} ` }).PROJECT_ABOUT, custom);
  assert.throws(() => config({ ...baseEnv, PROJECT_ABOUT: "x".repeat(2001) }), /PROJECT_ABOUT/);
});

test("every catalog model gets the gateway's PROJECT_ABOUT, including extras with their own runtime", async () => {
  const seen: ChatRequest[] = [];
  const provider: LlmProvider = {
    async complete(request) {
      seen.push(structuredClone(request));
      return Response.json({
        id: "x", object: "chat.completion", created: 0, model: request.model,
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "ok" } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      });
    },
  };
  const ledger: UsageLedger = {
    reserve: async () => null, emit: async () => undefined, release: async () => undefined, settle: async () => undefined,
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, markup, 100_000n,
    { ...runtime, about: "Texto de PROJECT_ABOUT para la prueba." });
  for (const each of [model, gemma]) {
    await gateway.run("acct", each, { model: each.public.id, messages: [{ role: "user", content: "¿Qué es Clabe402?" }] });
  }
  assert.equal(seen.length, 2);
  for (const request of seen) assert.match(request.messages[0]!.content as string, /Texto de PROJECT_ABOUT para la prueba\./);
});

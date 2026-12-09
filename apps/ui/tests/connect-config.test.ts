// Run: pnpm --filter api exec tsx --test ../ui/tests/connect-config.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clients, ConfigConflict, copyText, installerCommand, MARK_END, MARK_START, mergeContinue, mergeEnv, mergeKimi,
  mergeOpencode, planWrites, previewText, type ConnectContext,
} from "../src/connect-config";

const key = "sk-refill-" + "a".repeat(40);
const ctx: ConnectContext = {
  baseUrl: "https://refill.example/v1", apiKey: key, model: "qwen3.6-35b-a3b", modelLabel: "Qwen 3.6 35B A3B",
  maxOutput: 2048, context: 16384,
};

test("preview never shows the key; copy text always carries it", () => {
  for (const client of clients) {
    assert.ok(!previewText(client.id, ctx).includes(key), client.id);
    assert.ok(copyText(client.id, ctx).includes(key), client.id);
    assert.ok(copyText(client.id, ctx).includes(ctx.baseUrl), client.id);
  }
  assert.ok(!installerCommand("https://refill.example").includes("sk-"));
});

test("Kimi Code: new file sets default model; rewrite replaces only Kubo's block", () => {
  const fresh = mergeKimi(null, ctx);
  assert.match(fresh, /^default_model = "refillmx\/qwen3\.6-35b-a3b"/);
  assert.match(fresh, /type = "openai"/);
  const mine = '# mío\ndefault_model = "otro/m"\n\n[providers.otro]\ntype = "kimi"\n';
  const merged = mergeKimi(mine, ctx);
  assert.ok(merged.startsWith(mine.trimEnd()), "keeps the user's file untouched on top");
  assert.equal(merged.split(MARK_START).length, 2);
  const again = mergeKimi(merged, { ...ctx, apiKey: key.replace(/a/g, "b") });
  assert.equal(again.split(MARK_START).length, 2, "no duplicated block");
  assert.ok(!again.includes(key) && again.includes(MARK_END));
  assert.match(mergeKimi("[providers.x]\n", ctx), /^default_model = /, "adds default_model before tables when missing");
  assert.throws(() => mergeKimi("[providers.refillmx]\ntype = \"openai\"\n", ctx), ConfigConflict);
});

test("opencode: merges plain JSON, keeps the key out of opencode.json, refuses JSONC", () => {
  const merged = JSON.parse(mergeOpencode('{"theme":"x","model":"a/b","provider":{"otro":{}}}', ctx));
  assert.equal(merged.theme, "x");
  assert.equal(merged.model, "a/b", "does not steal the user's default model");
  assert.ok(merged.provider.otro);
  assert.equal(merged.provider.refillmx.options.apiKey, "{file:~/.config/refillmx/api-key}");
  assert.equal(merged.provider.refillmx.models["qwen3.6-35b-a3b"].limit.output, 2048);
  assert.throws(() => mergeOpencode('{ // comentario\n "a": 1 }', ctx), ConfigConflict);
  const plan = planWrites("opencode", ctx, () => null);
  assert.deepEqual(plan.map((step) => step.target), ["opencode-key", "opencode"]);
  assert.ok(!plan[1]!.content.includes(key));
});

test("Continue: writes its own file, never overwrites the user's; .env keeps other lines", () => {
  assert.ok(mergeContinue(null, ctx).includes("${{ secrets.REFILLMX_API_KEY }}"));
  assert.ok(!mergeContinue(null, ctx).includes(key));
  assert.equal(mergeContinue(mergeContinue(null, ctx), ctx), mergeContinue(null, ctx));
  assert.throws(() => mergeContinue("name: mío\nmodels: []\n", ctx), ConfigConflict);
  assert.equal(mergeEnv("A=1\nREFILLMX_API_KEY=old\n", "REFILLMX_API_KEY", "new"), "A=1\nREFILLMX_API_KEY=new\n");
  assert.equal(mergeEnv(null, "REFILLMX_API_KEY", "new"), "REFILLMX_API_KEY=new\n");
});

test("apps without a config file cannot be auto-written", () => {
  assert.throws(() => planWrites("cursor", ctx, () => null), ConfigConflict);
});

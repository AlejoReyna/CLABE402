import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatInput } from "../src/domain/chat.js";
import { fixture } from "./fixture.js";

const opts = { skip: !process.env.TEST_DATABASE_URL, timeout: 12_000 };
const input = { model: "qwen3.6-35b-a3b", messages: [{ role: "user" as const, content: "Hola" }] };

test("accepts prompt_cache_key from coding agents (Kimi Code 2.9 sends it on every request)", () => {
  assert.equal(createChatInput().safeParse({ ...input, prompt_cache_key: "session_24ee32ff" }).success, true);
  assert.equal(createChatInput().safeParse({ ...input, prompt_cache_key: "x".repeat(257) }).success, false);
});

test("/v1/models tells clients the output cap and prompt_cache_key is not forwarded upstream", opts, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const models = await (await fetch(f.url + "/v1/models")).json() as { data: { id: string; max_output_tokens: number }[] };
  assert.equal(models.data[0]?.max_output_tokens, 16_384);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, max_tokens: 16_384, prompt_cache_key: "session_x" }),
  });
  assert.equal(response.status, 200);
  assert.equal(f.state.upstreamBody.prompt_cache_key, undefined);
});

test("Gemma advertises its configured context and honours 4K defaults and 16K explicit budgets", opts, async (t) => {
  const model = "gemma-4-26b";
  const f = await fixture(false, undefined, undefined, {
    extraModels: [{ id: model, upstream: model, maxContext: 131_072 }],
    chatModels: { visible: [model] },
  });
  t.after(f.close);
  const catalog = await (await fetch(f.url + "/v1/public/chat-models")).json();
  assert.equal(catalog.data[0].context_length, 131_072);
  assert.equal(catalog.data[0].max_output_tokens, 16_384);
  const user = await f.session();
  await f.seed(user.id, 20_000_000n);
  for (const [path, request, expected] of [
    ["chat/completions", { model, messages: input.messages }, 4_096],
    ["responses", { model, input: "x".repeat(405_000) }, 4_096],
    ["responses", { model, input: "Hola", max_output_tokens: 16_384 }, 16_384],
    ["messages", { model, messages: input.messages, max_tokens: 32_000 }, 16_384],
  ] as const) {
    const res = await fetch(f.url + "/v1/" + path, {
      method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
    assert.equal(res.status, 200, await res.text());
    assert.equal(f.state.upstreamBody.max_tokens, expected);
  }
  const long = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content: "x".repeat(420_000) }], max_tokens: 16_384 }),
  });
  assert.equal(long.status, 400);
  assert.equal((await long.json()).error.code, "context_length_exceeded");
});

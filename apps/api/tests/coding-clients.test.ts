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
  assert.equal(models.data[0]?.max_output_tokens, 2048);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);
  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({ ...input, max_tokens: 2048, prompt_cache_key: "session_x" }),
  });
  assert.equal(response.status, 200);
  assert.equal(f.state.upstreamBody.prompt_cache_key, undefined);
});

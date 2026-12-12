import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 20_000 };
const bedrock = {
  id: "qwen3-next-80b-a3b", upstream: "qwen.qwen3-next-80b-a3b-instruct", label: "Qwen3 Next 80B A3B",
  runtime: { hosting: "managed" as const, provider: "Amazon Bedrock", region: "us-east-2", gpu: undefined,
    servedBy: "Amazon Bedrock", visionEnabled: false },
  textOnly: true,
};
const gemma = { id: "gemma-4-26b", upstream: "nvidia/Gemma-4-26B-A4B-NVFP4",
  runtime: { hosting: "dedicated" as const, provider: "Google Cloud Run", gpu: "RTX PRO 6000" } };
const catalogOptions = { secondaryModel: bedrock, extraModels: [gemma] };
const gpuOff = async () => ({ state: "off" as const, since: null, normal_seconds: 150, checked_at: new Date().toISOString() });
const messages = [{ role: "user", content: "Hola" }];

// Straight from the store: /v1/demo/session has a shared global limit that the whole suite already uses up.
async function account(f: Awaited<ReturnType<typeof fixture>>) {
  const session = await f.store.createSession();
  const id = (await f.store.authenticate(session.api_key))!;
  return { id, headers: { Authorization: "Bearer " + session.api_key } };
}

async function trialAccount(f: Awaited<ReturnType<typeof fixture>>) {
  const trial = await account(f);
  await f.seed(trial.id, 20_000_000n);
  await f.store.pool.query("UPDATE accounts SET trial_method='voucher' WHERE id=$1", [trial.id]);
  return trial;
}
const post = (f: { url: string }, path: string, headers: Record<string, string>, body: unknown) =>
  fetch(f.url + "/v1/" + path, { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("trial: Gemma reaches the Gemma upstream on all three APIs with the GPU off; a Gemma cold start is not charged", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, { ...catalogOptions, gpuStatus: gpuOff });
  t.after(f.close);
  const trial = await trialAccount(f);
  for (const [path, body] of [
    ["chat/completions", { messages }], ["responses", { input: "Hola" }], ["messages", { messages, max_tokens: 128 }],
  ] as const) {
    const res = await post(f, path, trial.headers, { model: "gemma-4-26b", ...body });
    assert.equal(res.status, 200, path + " " + await res.text());
  }
  assert.deepEqual(f.state.upstreamModels, Array(3).fill(gemma.upstream));
  await gemmaColdStartIsNotCharged(f, trial);
});

// Gemma 503/504 (Cloud Run cold start) is an honest 503 gpu_warming_up, only Gemma is tried and nothing is charged.
async function gemmaColdStartIsNotCharged(f: Awaited<ReturnType<typeof fixture>>, account: { id: string; headers: Record<string, string> }) {
  const before = await f.store.spendableMicros(account.id);
  for (const status of [503, 504]) {
    f.state.upstreamStatus = status;
    f.state.upstreamModels.length = 0;
    const res = await post(f, "chat/completions", account.headers, { model: "gemma-4-26b", messages });
    assert.equal(res.status, 503);
    assert.equal(((await res.json()) as { error: { code: string } }).error.code, "gpu_warming_up");
    assert.ok(f.state.upstreamModels.length > 0);
    assert.ok(f.state.upstreamModels.every((m) => m === gemma.upstream), "no other model was tried");
  }
  f.state.upstreamStatus = undefined;
  assert.equal(await f.store.spendableMicros(account.id), before);
}

test("trial: with the AWS GPU off, Qwen is a 503 gpu_paused and nothing is substituted or charged", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, { ...catalogOptions, gpuStatus: gpuOff });
  t.after(f.close);
  const trial = await trialAccount(f);
  const before = await f.store.spendableMicros(trial.id);
  for (const [path, body] of [
    ["chat/completions", { messages }], ["responses", { input: "Hola" }], ["messages", { messages, max_tokens: 128 }],
  ] as const) {
    const res = await post(f, path, trial.headers, { model: "qwen3.6-35b-a3b", ...body });
    assert.equal(res.status, 503, path);
    assert.equal(f.state.calls, 0);
  }
  assert.equal(await f.store.spendableMicros(trial.id), before);
  // Bedrock still works when the person asks for it by id.
  assert.equal((await post(f, "chat/completions", trial.headers, { model: bedrock.id, messages })).status, 200);
  assert.equal(f.state.upstreamModels.at(-1), bedrock.upstream);
});

test("auto_saver never switches a requested model or goes to Bedrock; a Gemma cold start on a regular account is not charged", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, { ...catalogOptions });
  t.after(f.close);
  const user = await account(f);
  await f.seed(user.id, 20_000_000n);
  await f.store.updateRouting(user.id, "auto_saver");
  const long = [{ role: "user", content: "Diseña la arquitectura de un sistema. " + "x".repeat(9000) }];
  const asked = async (model: string) => {
    const res = await post(f, "chat/completions", user.headers, { model, messages: long });
    assert.equal(res.status, 200, model + await res.text());
    return f.state.upstreamModels.at(-1);
  };
  assert.equal(await asked("gemma-4-26b"), gemma.upstream);
  assert.equal(await asked(bedrock.id), bedrock.upstream);
  // The default model stays on the default model: a managed secondary is not an automatic target.
  assert.equal(await asked("qwen3.6-35b-a3b"), "Qwen/Qwen3.6-35B-A3B-FP8");
  await gemmaColdStartIsNotCharged(f, user);
});

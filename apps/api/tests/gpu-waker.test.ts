import { test } from "node:test";
import assert from "node:assert/strict";
import { Ec2GpuWaker, WakingProvider } from "../src/adapters/gpu-waker.js";

function fakeVllm(up: () => boolean) {
  const calls = { complete: 0, warmup: 0 };
  return {
    calls,
    async complete() {
      calls.complete++;
      return new Response("{}", { status: up() ? 200 : 503 });
    },
    async warmup() {
      calls.warmup++;
      return up();
    },
  };
}

test("con la GPU apagada contesta 503 al momento y la prende, sin llamar al chat", async () => {
  const vllm = fakeVllm(() => false);
  let wakes = 0;
  const provider = new WakingProvider(vllm, { wake: () => { wakes++; } });
  const response = await provider.complete({ model: "x", messages: [] } as never, "x", 10);
  assert.equal(response.status, 503);
  assert.equal(wakes, 1);
  assert.equal(vllm.calls.complete, 0);
});

test("con la GPU prendida sondea una vez y luego va directo mientras haya respuestas recientes", async () => {
  const vllm = fakeVllm(() => true);
  let clock = 0;
  const provider = new WakingProvider(vllm, { wake: () => assert.fail("no debe prender") }, 3000, 60_000, () => clock);
  clock = 100_000;
  assert.equal((await provider.complete({} as never, "x", 10)).status, 200);
  clock += 10_000;
  assert.equal((await provider.complete({} as never, "x", 10)).status, 200);
  assert.equal(vllm.calls.warmup, 1);
  clock += 120_000;
  await provider.complete({} as never, "x", 10);
  assert.equal(vllm.calls.warmup, 2);
});

test("/v1/warmup (abrir la app) prende la GPU si no responde", async () => {
  let wakes = 0;
  const provider = new WakingProvider(fakeVllm(() => false), { wake: () => { wakes++; } });
  assert.equal(await provider.warmup(), false);
  assert.equal(wakes, 1);
});

test("Ec2GpuWaker manda StartInstances a lo más una vez cada 30 s", async () => {
  const sent: unknown[] = [];
  let clock = 1_000_000;
  const waker = new Ec2GpuWaker("i-0123456789abcdef0", "us-east-2", undefined,
    { send: async (command) => { sent.push(command.input); return {}; } }, 30_000, () => clock);
  waker.wake(); waker.wake();
  clock += 31_000; waker.wake();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[0], { InstanceIds: ["i-0123456789abcdef0"] });
});

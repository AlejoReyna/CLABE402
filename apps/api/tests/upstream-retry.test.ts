import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import type { ChatRequest, LlmProvider, UsageLedger } from "../src/ports/services.js";

const fx = 19_770_000n;
const model = catalog(fx, 1_200_000n)[0]!;

const okBody = {
  id: "c", object: "chat.completion", created: 0, model: "m",
  choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "listo" } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
};

function harness(complete: LlmProvider["complete"]) {
  const sleeps: number[] = [];
  const events: string[] = [];
  const provider: LlmProvider = { complete };
  const ledger: UsageLedger = {
    reserve: async () => { events.push("reserve"); return null; },
    emit: async () => undefined,
    release: async () => { events.push("release"); },
    settle: async () => { events.push("settle"); },
  };
  const gateway = new ChatGateway(ledger, provider, async () => null, fx, 1_200_000n, 100_000n, {}, undefined,
    { sleep: async (ms) => { sleeps.push(ms); } });
  return { gateway, sleeps, events };
}

const ask = (): ChatRequest => ({ model: model.public.id, messages: [{ role: "user", content: "hola" }] });

test("T13 éxito al segundo intento tras un 503, con una sola reserva y liquidación", async () => {
  let calls = 0;
  const { gateway, sleeps, events } = harness(async () => {
    calls++;
    return calls === 1 ? Response.json({ error: "boot" }, { status: 503 }) : Response.json(okBody);
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [500]);
  assert.deepEqual(events, ["reserve", "settle"]);
});

test("T13 reset de conexión antes del primer byte reintenta (500 ms, 1 s)", async () => {
  let calls = 0;
  const { gateway, sleeps, events } = harness(async () => {
    calls++;
    if (calls < 3) throw new TypeError("fetch failed");
    return Response.json(okBody);
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 200);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1_000]);
  assert.deepEqual(events, ["reserve", "settle"]);
});

test("T13 sin reintento en 400: una llamada, libera la reserva y no cobra", async () => {
  let calls = 0;
  const { gateway, sleeps, events } = harness(async () => {
    calls++;
    return Response.json({ error: "bad" }, { status: 400 });
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 502);
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
  assert.deepEqual(events, ["reserve", "release"]);
});

test("T13 si fallan todos los intentos no hay cobro (V-14)", async () => {
  let calls = 0;
  const { gateway, sleeps, events } = harness(async () => {
    calls++;
    throw new TypeError("fetch failed");
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 502);
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [500, 1_000]);
  assert.deepEqual(events, ["reserve", "release"]);
});

test("F6 TimeoutError no se reintenta: una sola llamada y error inmediato", async () => {
  let calls = 0;
  const { gateway, sleeps, events } = harness(async () => {
    calls++;
    const error = new Error("The operation timed out");
    error.name = "TimeoutError";
    throw error;
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
  assert.equal(response.status, 503, "el timeout se mapea al error de siempre (warmingUp)");
  assert.deepEqual(events, ["reserve", "release"]);
});

test("F6 AbortError ajeno tampoco se reintenta", async () => {
  let calls = 0;
  const { gateway, sleeps } = harness(async () => {
    calls++;
    const error = new Error("aborted");
    error.name = "AbortError";
    throw error;
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
  assert.equal(response.status, 503);
});

test("F6 ECONNREFUSED sí se reintenta (error de conexión)", async () => {
  let calls = 0;
  const { gateway, sleeps, events } = harness(async () => {
    calls++;
    if (calls === 1) throw new Error("connect ECONNREFUSED 127.0.0.1:8000");
    return Response.json(okBody);
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 200);
  assert.equal(calls, 2);
  assert.deepEqual(sleeps, [500]);
  assert.deepEqual(events, ["reserve", "settle"]);
});

test("T13 el 503 vacío de GPU encendiéndose (warmup) no se reintenta", async () => {
  let calls = 0;
  const { gateway, sleeps } = harness(async () => {
    calls++;
    return new Response(null, { status: 503 });
  });
  const response = await gateway.run("acct", model, ask());
  assert.equal(response.status, 503);
  assert.equal(calls, 1);
  assert.deepEqual(sleeps, []);
});

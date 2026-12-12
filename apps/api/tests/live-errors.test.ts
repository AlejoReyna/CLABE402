import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatGateway } from "../src/application/chat.js";
import { catalog } from "../src/domain/catalog.js";
import { serverToolDefinitions } from "../src/domain/web-tools.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../src/ports/services.js";

const fx = 19_770_000n;
const model = catalog(fx, 1_200_000n)[0]!;
const web: WebSearchProvider = {
  async search() { return []; },
  async fetch(url) { return { url, text: "x" }; },
};

function harness(complete: LlmProvider["complete"]) {
  const events: string[] = [];
  const ledger: UsageLedger = {
    reserve: async () => { events.push("reserve"); return null; },
    emit: async () => undefined,
    release: async () => { events.push("release"); },
    settle: async () => { events.push("settle"); },
  };
  const gateway = new ChatGateway(ledger, { complete }, async () => null, fx, 1_200_000n, 100_000n,
    { searchEnabled: true }, web, { sleep: async () => undefined });
  return { gateway, events };
}

const ask = (): ChatRequest => ({
  model: model.public.id, stream: true,
  messages: [{ role: "user", content: "hola" }],
  tools: serverToolDefinitions,
});

test("F1 503 sin cuerpo (GPU arrancando): con eventos llega gpu_warming_up con el mismo mensaje que sin eventos", async () => {
  const dead = async () => new Response(null, { status: 503 });
  const plain = await harness(dead).gateway.run("a", model, ask(), {});
  const plainBody = await plain.clone().json() as { error: { code: string; message: string } };
  assert.equal(plain.status, 503);
  assert.equal(plainBody.error.code, "gpu_warming_up");

  const liveHarness = harness(dead);
  const live = await liveHarness.gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  assert.equal(live.status, 200);
  const text = await live.text();
  assert.match(text, /"code":"gpu_warming_up"/);
  assert.ok(text.includes(plainBody.error.message), "mismo mensaje que la ruta sin eventos");
  assert.deepEqual(liveHarness.events, ["reserve", "release"], "reserva liberada, sin cobro");
});

test("F1 timeout: con eventos el código coincide con el de la ruta sin eventos", async () => {
  const slow = async () => {
    const error = new Error("timed out");
    error.name = "TimeoutError";
    throw error;
  };
  const plainHarness = harness(slow);
  const plain = await plainHarness.gateway.run("a", model, ask(), {});
  const plainBody = await plain.clone().json() as { error: { code: string; message: string } };

  const liveHarness = harness(slow);
  const live = await liveHarness.gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  const text = await live.text();
  assert.ok(text.includes(`"code":"${plainBody.error.code}"`), `esperado ${plainBody.error.code} en: ${text.slice(0, 300)}`);
  assert.ok(text.includes(plainBody.error.message));
  assert.deepEqual(liveHarness.events, ["reserve", "release"]);
  assert.deepEqual(plainHarness.events, ["reserve", "release"]);
});

test("F1 error genérico del upstream: mismo code upstream_error con y sin eventos", async () => {
  const bad = async () => Response.json({ error: "boom" }, { status: 400 });
  const plain = await harness(bad).gateway.run("a", model, ask(), {});
  const plainBody = await plain.clone().json() as { error: { code: string; message: string } };
  assert.equal(plainBody.error.code, "upstream_error");

  const liveHarness = harness(bad);
  const live = await liveHarness.gateway.run("a", model, ask(), { clabe402Events: true, liveEligible: true });
  const text = await live.text();
  assert.ok(text.includes(`"code":"${plainBody.error.code}"`));
  assert.ok(text.includes(plainBody.error.message));
  assert.deepEqual(liveHarness.events, ["reserve", "release"]);
});

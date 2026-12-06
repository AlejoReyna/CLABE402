import assert from "node:assert/strict";
import { test } from "node:test";
import { modelRoutingStrategy } from "../src/domain/model-routing.js";
import { fixture } from "./fixture.js";

test("V-15 model routing preserves manual choice and routes cleanly with 1 or 2 models", () => {
  const primary = "qwen3.6-35b-a3b";
  const secondary = "qwen3.6-35b-a3b-pro";
  const routine = { model: secondary, messages: [{ role: "user", content: "Resume el cambio." }] } as const;
  const design = { model: primary, messages: [{ role: "user", content: "Diseña la arquitectura del gateway." }] } as const;
  assert.equal(modelRoutingStrategy("manual", primary).select({ ...routine, messages: [...routine.messages] }), secondary);
  assert.equal(modelRoutingStrategy("auto_saver", primary, secondary).select({ ...routine, messages: [...routine.messages] }), primary);
  assert.equal(modelRoutingStrategy("auto_saver", primary, secondary).select({ ...design, messages: [...design.messages] }), secondary);
  assert.equal(modelRoutingStrategy("auto_saver", primary).select({ ...design, messages: [...design.messages] }), primary);
  assert.equal(modelRoutingStrategy("auto_saver", primary, secondary).select({
    model: primary, messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(2100) }] }],
  }), secondary);
});

test("V-15 account routing is persisted and used by the gateway",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture(true);
    t.after(f.close);
    const { client, id, headers, snapshot } = await f.session();
    await f.seed(id, 10_000_000n);
    assert.equal((await snapshot()).routing_mode, "manual");
    const result = await fetch(f.url + "/v1/account/routing", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ routing_mode: "auto_saver" }),
    });
    assert.equal(result.status, 200);
    assert.equal((await snapshot()).routing_mode, "auto_saver");
    const reply = await client.chat.completions.create({
      model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "Diseña la arquitectura del gateway." }],
    });
    assert.equal(reply.model, "qwen3.6-35b-a3b-pro");
    assert.equal(f.state.upstreamBody.model, "Qwen/Qwen3.6-35B-A3B-Pro");
  });

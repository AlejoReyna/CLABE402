import assert from "node:assert/strict";
import { test } from "node:test";
import { modelRoutingStrategy } from "../src/domain/model-routing.js";
import { fixture } from "./fixture.js";

test("V-15 model routing preserves manual choice and gates automatic K3 on availability", () => {
  const routine = { model: "kimi-k3", messages: [{ role: "user", content: "Resume el cambio." }] } as const;
  const design = { model: "kimi-k2.6", messages: [{ role: "user", content: "Diseña la arquitectura del gateway." }] } as const;
  assert.equal(modelRoutingStrategy("manual", false).select({ ...routine, messages: [...routine.messages] }), "kimi-k3");
  assert.equal(modelRoutingStrategy("auto_saver", true).select({ ...routine, messages: [...routine.messages] }), "kimi-k2.6");
  assert.equal(modelRoutingStrategy("auto_saver", true).select({ ...design, messages: [...design.messages] }), "kimi-k3");
  assert.equal(modelRoutingStrategy("auto_saver", false).select({ ...design, messages: [...design.messages] }), "kimi-k2.6");
  assert.equal(modelRoutingStrategy("auto_saver", true).select({
    model: "kimi-k2.6", messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(2100) }] }],
  }), "kimi-k3");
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
      model: "kimi-k2.6", messages: [{ role: "user", content: "Diseña la arquitectura del gateway." }],
    });
    assert.equal(reply.model, "kimi-k3");
    assert.equal(f.state.upstreamBody.model, "kimi-k3");
  });

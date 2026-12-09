import assert from "node:assert/strict";
import { test } from "node:test";
import { usageTodaySchema } from "@refillmx/shared";
import { fixture } from "./fixture.js";

test("usage/today groups today's spend by model and email save answers 501 for now",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const user = await f.session();
    const empty = usageTodaySchema.parse(await (await fetch(f.url + "/v1/account/usage/today", { headers: user.headers })).json());
    assert.deepEqual(empty, { total_mxn: "0.000000", models: [] });

    await f.seed(user.id, 20_000_000n);
    for (let i = 0; i < 2; i++) {
      await user.client.chat.completions.create({ model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "hola" }] });
    }
    const today = usageTodaySchema.parse(await (await fetch(f.url + "/v1/account/usage/today", { headers: user.headers })).json());
    assert.equal(today.models.length, 1);
    assert.equal(today.models[0]!.model, "qwen3.6-35b-a3b");
    assert.equal(today.models[0]!.requests, 2);
    assert.equal(today.models[0]!.completion_tokens, 200);
    assert.equal(today.total_mxn, today.models[0]!.cost_mxn);
    assert.ok(Number(today.total_mxn) > 0);

    const other = await f.session();
    const isolated = usageTodaySchema.parse(await (await fetch(f.url + "/v1/account/usage/today", { headers: other.headers })).json());
    assert.equal(isolated.models.length, 0);

    const email = await fetch(f.url + "/v1/account/email", { method: "POST", headers: user.headers });
    assert.equal(email.status, 501);
    assert.equal((await email.json()).error.code, "email_not_available");
    assert.equal((await fetch(f.url + "/v1/account/usage/today")).status, 401);
  });

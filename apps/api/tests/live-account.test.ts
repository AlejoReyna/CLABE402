import assert from "node:assert/strict";
import { test } from "node:test";
import { decimal, money } from "../src/domain/money.js";
import { fixture } from "./fixture.js";

test("live account events carry model, reservation and tokens; snapshot exposes recent usage stats",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const account = await f.session();
    const empty = await account.snapshot();
    assert.deepEqual(empty.usage_stats, { samples: 0, avg_cost_mxn: "0.000000", last: null });

    await f.seed(account.id, 20_000_000n);
    const input = { model: "qwen3.6-35b-a3b", messages: [{ role: "user" as const, content: "Hola" }] };
    await account.client.chat.completions.create(input);
    await account.client.chat.completions.create({ ...input, stream: true }).then(async (stream) => {
      for await (const _chunk of stream) { /* drain */ }
    });

    const events = (await f.store.events(account.id, "0")).map(({ payload }) => payload);
    const working = events.filter((event) => event.type === "WORKING");
    assert.equal(working.length, 2);
    for (const event of working) {
      assert.equal(event.model, "qwen3.6-35b-a3b");
      assert.ok(decimal(event.reserved_mxn!) > 0n);
    }
    const done = events.filter((event) => event.type === "THREAD_DONE");
    assert.equal(done.length, 2);
    for (const event of done) {
      assert.equal(event.model, "qwen3.6-35b-a3b");
      assert.equal(event.prompt_tokens, 220);
      assert.equal(event.completion_tokens, 100);
    }

    const stats = (await account.snapshot()).usage_stats!;
    const cost = decimal(done[0]!.cost_mxn!);
    assert.equal(stats.samples, 2);
    assert.equal(stats.avg_cost_mxn, money((cost + decimal(done[1]!.cost_mxn!)) / 2n));
    assert.equal(stats.last?.model, "qwen3.6-35b-a3b");
    assert.equal(stats.last?.prompt_tokens, 220);
    assert.equal(stats.last?.completion_tokens, 100);
    assert.equal(stats.last?.cost_mxn, done[1]!.cost_mxn);
  });

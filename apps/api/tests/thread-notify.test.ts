import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { decimal, money } from "../src/domain/money.js";
import { fixture } from "./fixture.js";

test("thread hook totals exact settled usage for the requested account and session",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const account = await f.session();
    const other = await f.session();
    const session = randomUUID();
    const unrelated = randomUUID();
    const input = { model: "qwen3.6-35b-a3b", messages: [{ role: "user" as const, content: "Hola" }] };
    const run = (client: typeof account.client, id: string) =>
      client.chat.completions.create(input, { headers: { "X-RefillMX-Session": id } });
    const started = new Date().toISOString();
    await f.seed(account.id, 20_000_000n);
    await f.seed(other.id, 20_000_000n);
    await run(account.client, session);
    await run(account.client, unrelated);
    await run(account.client, session);
    await run(other.client, session);
    f.state.timeout = true;
    await assert.rejects(run(account.client, session), { status: 503 });

    const usage = (await f.store.events(account.id, "0")).map(({ payload }) => payload)
      .filter((event) => event.type === "THREAD_DONE");
    assert.equal(usage.length, 3);
    const one = decimal(usage[0]!.cost_mxn!);

    const notify = async (options: object) => {
      const response = await fetch(f.url + "/v1/threads/notify", {
        method: "POST", headers: { ...account.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Trabajo terminado", ...options }),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    assert.deepEqual(await notify({ session_id: session }), { ok: true, cost_mxn: money(2n * one) });
    assert.deepEqual((await f.store.events(account.id, "0")).at(-1)?.payload, {
      type: "THREAD_DONE", title: "Trabajo terminado", balance_mxn: (await account.snapshot()).balance_mxn,
      cost_mxn: money(2n * one),
    });
    assert.deepEqual(await notify({ started_at: started }), { ok: true, cost_mxn: money(3n * one) });
    assert.deepEqual(await notify({}), { ok: true, cost_mxn: money(one) });
  });

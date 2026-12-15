import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fixture } from "./fixture.js";

test("chat threads are saved per account: listed, replaced only by newer copies, deleted, never shared",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const alice = await f.session();
    const bob = await f.session();
    const call = (who: typeof alice, method: string, path: string, body?: unknown) => fetch(f.url + "/v1/chat/threads" + path, {
      method, headers: { ...who.headers, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const list = async (who: typeof alice) => {
      const response = await call(who, "GET", "");
      assert.equal(response.status, 200);
      return ((await response.json()) as { data: Array<{ id: string; title: string; updatedAt: number; messages: unknown[] }> }).data;
    };
    const id = randomUUID();
    const at = Date.now() - 10_000;
    const thread = (title: string, updatedAt: number) => ({
      title, updatedAt,
      messages: [
        { id: "m1", role: "user", text: "Me llamo Alexis", at, imageCount: 1 },
        { id: "m2", role: "assistant", text: "Hola, Alexis", at, model: "gemma-4-26b", inTokens: 900, outTokens: 12, costMxn: 0.005,
          sources: [{ title: "Ejemplo", url: "https://example.com" }], activity: { steps: [] } },
      ],
    });

    assert.deepEqual(await list(alice), []);
    assert.equal((await call(alice, "PUT", "/" + id, thread("Presentación", at))).status, 200);
    const [saved] = await list(alice);
    assert.equal(saved?.id, id);
    assert.equal(saved?.title, "Presentación");
    assert.equal(saved?.updatedAt, at);
    assert.equal(saved?.messages.length, 2);
    assert.deepEqual(saved?.messages[0], { id: "m1", role: "user", text: "Me llamo Alexis", at, imageCount: 1 });

    // An older copy (another tab that fell behind) does not overwrite the newer one.
    const stale = await call(alice, "PUT", "/" + id, thread("Viejo", at - 5_000));
    assert.deepEqual(await stale.json(), { stored: false });
    assert.equal((await list(alice))[0]?.title, "Presentación");
    assert.equal((await call(alice, "PUT", "/" + id, thread("Nuevo", at + 5_000))).status, 200);
    assert.equal((await list(alice))[0]?.title, "Nuevo");

    // Another account neither sees it nor can overwrite or delete it, even with the same thread id.
    assert.deepEqual(await list(bob), []);
    assert.equal((await call(bob, "PUT", "/" + id, thread("De Bob", at + 9_000))).status, 200);
    assert.equal((await call(bob, "DELETE", "/" + id)).status, 200);
    assert.equal((await list(alice))[0]?.title, "Nuevo");

    // Bad input and no key are refused.
    assert.equal((await call(alice, "PUT", "/no-es-uuid", thread("x", at))).status, 400);
    assert.equal((await call(alice, "PUT", "/" + randomUUID(), { title: "x", updatedAt: at, messages: [] })).status, 400);
    assert.equal((await fetch(f.url + "/v1/chat/threads")).status, 401);

    const second = randomUUID();
    await call(alice, "PUT", "/" + second, thread("Otro", at + 6_000));
    assert.deepEqual((await list(alice)).map((t) => t.id), [second, id]);
    assert.equal((await call(alice, "DELETE", "/" + id)).status, 200);
    assert.deepEqual((await list(alice)).map((t) => t.id), [second]);
    assert.equal((await call(alice, "DELETE", "")).status, 200);
    assert.deepEqual(await list(alice), []);
  });

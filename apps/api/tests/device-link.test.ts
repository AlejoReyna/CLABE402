import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 30_000 };
type Json = Record<string, unknown> & { error?: { code: string } };

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() as Json };
}

async function setup() {
  const f = await fixture(false);
  const start = async (ip?: string) => {
    const res = await post(f.url + "/v1/device/authorize", { client: "codex" }, ip ? { "X-Forwarded-For": ip } : {});
    assert.equal(res.status, 201);
    return res.body as { device_code: string; user_code: string; verification_uri: string; verification_uri_complete: string; expires_in: number; interval: number };
  };
  const token = (deviceCode: string) => post(f.url + "/v1/device/token", { device_code: deviceCode });
  // Lets the next poll through the per-request interval without waiting 5 s in tests.
  const rewindPoll = (deviceCode: string) => f.store.pool.query(
    "UPDATE device_authorizations SET last_poll_at = now() - interval '10 seconds' WHERE device_code_hash = encode(sha256($1::bytea), 'hex')",
    [deviceCode]);
  return { f, start, token, rewindPoll };
}

test("terminal linking: the browser approves, the terminal gets its own key for the same account, once", integration, async (t) => {
  const { f, start, token, rewindPoll } = await setup();
  t.after(f.close);
  const browser = await f.session();
  await f.seed(browser.id, 20_000_000n);
  const started = await start();
  assert.match(started.user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
  assert.match(started.device_code, /^[\w-]{43}$/);
  assert.equal(started.expires_in, 300);
  assert.ok(started.expires_in <= 300, "at most five minutes");
  assert.equal(started.verification_uri, "https://refill.example/vincular");
  assert.equal(started.verification_uri_complete, "https://refill.example/vincular#" + started.user_code);
  assert.ok(!started.verification_uri_complete.includes(started.device_code), "the device secret is never in a URL");

  assert.equal((await token(started.device_code)).body.error?.code, "authorization_pending");
  assert.equal((await token(started.device_code)).body.error?.code, "slow_down", "polling faster than the interval");

  const lookup = await post(f.url + "/v1/device/lookup", { user_code: started.user_code.toLowerCase().replace("-", " ") }, browser.headers);
  assert.equal(lookup.status, 200);
  assert.equal(lookup.body.client, "codex");
  const approve = await post(f.url + "/v1/device/approve", { user_code: started.user_code }, browser.headers);
  assert.deepEqual(approve.body, { status: "approved" });

  await rewindPoll(started.device_code);
  const linked = await token(started.device_code);
  assert.equal(linked.status, 200);
  const terminalKey = linked.body.api_key as string;
  assert.match(terminalKey, /^sk-refill-[\w-]{43}$/);
  assert.notEqual(terminalKey, browser.key, "never the browser's own key");
  assert.equal(linked.body.handle, browser.handle);
  assert.equal(linked.body.balance_mxn, "20.000000", "same balance: linking creates no money");
  assert.equal(await f.store.authenticate(terminalKey), browser.id);
  const { rows: [stored] } = await f.store.pool.query<{ hashed: string; clear: string }>(
    `SELECT count(*) FILTER (WHERE key_hash = encode(sha256(convert_to($1::text, 'UTF8')), 'hex')) AS hashed,
       count(*) FILTER (WHERE key_hash = $1::text) AS clear FROM api_keys`, [terminalKey]);
  assert.deepEqual(stored, { hashed: "1", clear: "0" }, "the key is stored hashed, never in clear");
  const { rows: [accounts] } = await f.store.pool.query<{ n: string }>("SELECT count(*) AS n FROM accounts WHERE handle = $1", [browser.handle]);
  assert.equal(accounts?.n, "1", "no duplicate account");

  await rewindPoll(started.device_code);
  assert.equal((await token(started.device_code)).body.error?.code, "expired_token", "a used authorization cannot be replayed");
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: started.user_code }, browser.headers)).status, 404);
});

test("terminal linking: two polls at once after approval give exactly one key", integration, async (t) => {
  const { f, start, token } = await setup();
  t.after(f.close);
  const browser = await f.session();
  const started = await start();
  await post(f.url + "/v1/device/approve", { user_code: started.user_code }, browser.headers);
  const results = await Promise.all(Array.from({ length: 6 }, () => token(started.device_code)));
  const keys = results.filter((r) => r.status === 200);
  assert.equal(keys.length, 1);
  assert.ok(results.filter((r) => r.status !== 200).every((r) => ["expired_token", "slow_down"].includes(r.body.error?.code ?? "")));
  const { rows: [count] } = await f.store.pool.query<{ n: string }>("SELECT count(*) AS n FROM api_keys WHERE created_via = 'terminal' AND account_id = $1", [browser.id]);
  assert.equal(count?.n, "1");
});

test("terminal linking: rejection, cancel and expiry end the request for good", integration, async (t) => {
  const { f, start, token, rewindPoll } = await setup();
  t.after(f.close);
  const browser = await f.session();

  const denied = await start();
  assert.deepEqual((await post(f.url + "/v1/device/deny", { user_code: denied.user_code }, browser.headers)).body, { status: "denied" });
  assert.equal((await token(denied.device_code)).body.error?.code, "access_denied");
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: denied.user_code }, browser.headers)).status, 404, "a rejected code cannot be approved later");

  const cancelled = await start();
  assert.deepEqual((await post(f.url + "/v1/device/cancel", { device_code: cancelled.device_code })).body, { ok: true });
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: cancelled.user_code }, browser.headers)).status, 404);
  assert.equal((await token(cancelled.device_code)).body.error?.code, "expired_token");

  const late = await start();
  await post(f.url + "/v1/device/approve", { user_code: late.user_code }, browser.headers);
  await f.store.pool.query("UPDATE device_authorizations SET expires_at = now() - interval '1 second' WHERE user_code = $1", [late.user_code]);
  await rewindPoll(late.device_code);
  assert.equal((await token(late.device_code)).body.error?.code, "expired_token", "approved but expired gives nothing");

  const stale = await start();
  await f.store.pool.query("UPDATE device_authorizations SET expires_at = now() - interval '1 second' WHERE user_code = $1", [stale.user_code]);
  assert.equal((await post(f.url + "/v1/device/lookup", { user_code: stale.user_code }, browser.headers)).status, 404);
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: stale.user_code }, browser.headers)).status, 404);

  await assert.rejects(f.store.pool.query(
    "INSERT INTO device_authorizations (id, device_code_hash, user_code, ip_hash, expires_at) VALUES (gen_random_uuid(), 'x', 'BBBB-BBBB', 'ip', now() + interval '6 minutes')"),
  "the table refuses authorizations longer than five minutes");
  assert.equal((await token("A".repeat(43))).body.error?.code, "invalid_grant");
});

test("terminal linking: approving needs a session, binds to the approver's account and checks the origin", integration, async (t) => {
  const { f, start, token, rewindPoll } = await setup();
  t.after(f.close);
  const alice = await f.session();
  const bob = await f.session();
  const started = await start();
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: started.user_code })).status, 401, "no session, no approval");
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: started.user_code },
    { ...alice.headers, Origin: "https://evil.example" })).status, 403);
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: "nope" }, alice.headers)).status, 400);
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: started.user_code },
    { ...alice.headers, Origin: "https://refill.example" })).status, 200);
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: started.user_code }, bob.headers)).status, 404, "decided once");
  assert.equal((await post(f.url + "/v1/device/lookup", { user_code: started.user_code }, bob.headers)).status, 404);
  await rewindPoll(started.device_code);
  const linked = await token(started.device_code);
  assert.equal(await f.store.authenticate(linked.body.api_key as string), alice.id);
  assert.notEqual(await f.store.authenticate(linked.body.api_key as string), bob.id);
});

test("terminal linking: logout revokes only a terminal key", integration, async (t) => {
  const { f, start, token, rewindPoll } = await setup();
  t.after(f.close);
  const browser = await f.session();
  const started = await start();
  await post(f.url + "/v1/device/approve", { user_code: started.user_code }, browser.headers);
  await rewindPoll(started.device_code);
  const key = (await token(started.device_code)).body.api_key as string;
  const terminal = { Authorization: "Bearer " + key };
  assert.equal((await post(f.url + "/v1/account/keys/current/revoke", {}, browser.headers)).status, 409, "the browser key is not revoked from a terminal");
  assert.equal((await post(f.url + "/v1/account/keys/current/revoke", {}, terminal)).status, 200);
  assert.equal((await fetch(f.url + "/v1/account/balance", { headers: terminal })).status, 401, "a revoked terminal key stops working");
  assert.equal((await fetch(f.url + "/v1/account/balance", { headers: browser.headers })).status, 200, "the browser stays signed in");
});

test("terminal linking: starting requests is rate limited per network", integration, async (t) => {
  const { f, start } = await setup();
  t.after(f.close);
  const ip = "198.51.100." + Math.floor(Math.random() * 200 + 1);
  for (let i = 0; i < 10; i++) await start(ip);
  const res = await post(f.url + "/v1/device/authorize", {}, { "X-Forwarded-For": ip });
  assert.equal(res.status, 429);
});

test("terminal linking works behind the invite gate: the terminal has no key yet, approving still needs one", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, { inviteRequired: true });
  t.after(f.close);
  const started = await post(f.url + "/v1/device/authorize", {});
  assert.equal(started.status, 201);
  assert.equal((await post(f.url + "/v1/device/token", { device_code: started.body.device_code })).body.error?.code, "authorization_pending");
  assert.equal((await post(f.url + "/v1/device/approve", { user_code: started.body.user_code })).status, 401);
  assert.equal((await fetch(f.url + "/v1/models")).status, 401, "the rest of /v1 stays behind the gate");
});

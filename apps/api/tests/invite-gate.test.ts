import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

const ADMIN_TEST_TOKEN = "test-admin-token-with-at-least-32-chars";
let env: Awaited<ReturnType<typeof fixture>>;
before(async () => { env = await fixture(false, undefined, undefined, { inviteRequired: true, adminToken: ADMIN_TEST_TOKEN }); });
after(async () => { await env.close(); });

const ip = () => "198.51.100." + Math.floor(Math.random() * 250 + 1);

async function guest() {
  const code = newVoucherCode();
  await env.store.createVouchers({
    codes: [code.normalized], campaign: "gate", amount: 10_000_000n, maxRedemptions: 1,
    expiresAt: new Date(Date.now() + 86_400_000),
  });
  const response = await fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ code: code.display }),
  });
  assert.equal(response.status, 201);
  const body = await response.json() as { api_key: string };
  return { key: body.api_key, setCookie: response.headers.get("Set-Cookie") ?? "" };
}

test("without a voucher every page and API route shows the invite screen", async () => {
  const page = await fetch(env.url + "/");
  assert.equal(page.status, 401);
  assert.match(await page.text(), /Acceso solo con voucher/);
  assert.match(page.headers.get("X-Robots-Tag") ?? "", /noindex/);
  for (const path of ["/pay/abc", "/fund/someone", "/install.sh"]) {
    assert.equal((await fetch(env.url + path)).status, 401, path);
  }
  for (const [method, path] of [["GET", "/v1/models"], ["POST", "/v1/warmup"], ["POST", "/v1/demo/session"],
    ["GET", "/v1/account/balance"]] as const) {
    const response = await fetch(env.url + path, { method });
    assert.equal(response.status, 401, path);
    assert.equal(((await response.json()) as { error: { code: string } }).error.code, "invite_required", path);
  }
  const robots = await fetch(env.url + "/robots.txt");
  assert.match(await robots.text(), /Disallow: \//);
});

test("health, the redeem route and the Pey webhook stay open", async () => {
  assert.equal((await fetch(env.url + "/health")).status, 200);
  const forged = await fetch(env.url + "/webhooks/pey", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } });
  assert.notEqual(((await forged.json().catch(() => ({}))) as { error?: { code?: string } }).error?.code, "invite_required");
  assert.ok([400, 401, 403].includes(forged.status));
  const bad = await fetch(env.url + "/v1/vouchers/redeem", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: "RFL-0000-0000-0000" }),
  });
  assert.equal(bad.status, 404);
});

test("redeeming a voucher sets an HttpOnly cookie that opens the site", async () => {
  const { key, setCookie } = await guest();
  assert.match(setCookie, /^c402=sk-refill-/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Lax/i);
  const cookie = setCookie.split(";")[0]!;
  assert.equal((await fetch(env.url + "/", { headers: { Cookie: cookie } })).status, 200);
  const balance = await fetch(env.url + "/v1/account/balance", { headers: { Cookie: cookie, Authorization: "Bearer " + key } });
  assert.equal(balance.status, 200);
});

test("a CLI key works as a Bearer token but does not open the pages", async () => {
  const { key } = await guest();
  const headers = { Authorization: "Bearer " + key };
  assert.equal((await fetch(env.url + "/v1/account/balance", { headers })).status, 200);
  assert.equal((await fetch(env.url + "/v1/models", { headers })).status, 200);
  assert.equal((await fetch(env.url + "/", { headers })).status, 401);
});

test("forged or revoked keys are refused", async () => {
  const fake = "sk-refill-" + "A".repeat(43);
  assert.equal((await fetch(env.url + "/", { headers: { Cookie: "c402=" + fake } })).status, 401);
  assert.equal((await fetch(env.url + "/v1/models", { headers: { Authorization: "Bearer " + fake } })).status, 401);
  assert.equal((await fetch(env.url + "/v1/warmup", { method: "POST", headers: { Authorization: "Bearer " + fake } })).status, 401);
  const { key } = await guest();
  await env.store.pool.query("UPDATE api_keys SET revoked_at = now() WHERE key_prefix = $1", [key.slice(0, 15)]);
  // This key was never seen by the gate, so its 30 s positive cache cannot mask the revocation.
  const other = await fetch(env.url + "/v1/account/balance", { headers: { Authorization: "Bearer " + key } });
  assert.equal(other.status, 401);
});

test("admin token and valid sk-refill key unlock the invite gate via POST /v1/auth/gate", async () => {
  const wrong = await fetch(env.url + "/v1/auth/gate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ token: "wrong-admin-token-0000000000000000" }),
  });
  assert.equal(wrong.status, 401);

  const adminRes = await fetch(env.url + "/v1/auth/gate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ token: ADMIN_TEST_TOKEN }),
  });
  assert.equal(adminRes.status, 200);
  const adminCookie = (adminRes.headers.get("Set-Cookie") ?? "").split(";")[0]!;
  assert.match(adminCookie, /^c402=sk-refill-/);
  const adminBody = await adminRes.json() as { api_key: string; admin: boolean };
  assert.equal(adminBody.admin, true);
  assert.equal((await fetch(env.url + "/", { headers: { Cookie: adminCookie } })).status, 200);

  const keyRes = await fetch(env.url + "/v1/auth/gate", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": ip() },
    body: JSON.stringify({ token: adminBody.api_key }),
  });
  assert.equal(keyRes.status, 200);
  const keyBody = await keyRes.json() as { api_key: string; admin: boolean };
  assert.equal(keyBody.admin, false);
  assert.equal(keyBody.api_key, adminBody.api_key);
});

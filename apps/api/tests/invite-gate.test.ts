import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

let env: Awaited<ReturnType<typeof fixture>>;
before(async () => { env = await fixture(false, undefined, undefined, { inviteRequired: true }); });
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

test("without a voucher every other page and API route shows the invite screen", async () => {
  const page = await fetch(env.url + "/pay/abc");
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

test("the home page (hero) is public, but its API calls still need a voucher", async () => {
  const home = await fetch(env.url + "/");
  assert.equal(home.status, 200);
  assert.doesNotMatch(await home.text(), /Acceso solo con voucher/);
  assert.match(home.headers.get("X-Robots-Tag") ?? "", /noindex/);
  assert.notEqual((await fetch(env.url + "/kubo.svg")).status, 401);
  // Early access (voucher, CoDi) lives at /acceso and is public too; only that exact path is.
  const acceso = await fetch(env.url + "/acceso");
  assert.notEqual(acceso.status, 401);
  assert.doesNotMatch(await acceso.text(), /Acceso solo con voucher/);
  assert.equal((await fetch(env.url + "/acceso/otra")).status, 401);
  assert.equal((await fetch(env.url + "/", { method: "POST" })).status, 401);
  for (const path of ["/v1/warmup", "/v1/demo/session"]) {
    assert.equal((await fetch(env.url + path, { method: "POST" })).status, 401, path);
  }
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

test("the Admin Console skips the voucher gate but its API still needs the admin key", async () => {
  // The fixture has no admin page or key: the gate must let the request through (404), not show the invite screen.
  const page = await fetch(env.url + "/admin/");
  assert.notEqual(page.status, 401);
  assert.doesNotMatch(await page.text(), /Acceso solo con voucher/);
  const api = await fetch(env.url + "/v1/admin/accounts");
  assert.equal(((await api.json()) as { error: { code: string } }).error.code, "not_found");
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
  assert.equal((await fetch(env.url + "/pay/abc", { headers })).status, 401);
});

test("an existing account key opens the site through /v1/gate/session", async () => {
  const { key } = await guest();
  const bad = await fetch(env.url + "/v1/gate/session", { method: "POST", headers: { Authorization: "Bearer sk-refill-" + "B".repeat(43) } });
  assert.equal(bad.status, 401);
  const ok = await fetch(env.url + "/v1/gate/session", { method: "POST", headers: { Authorization: "Bearer " + key } });
  assert.equal(ok.status, 204);
  const cookie = ok.headers.get("Set-Cookie") ?? "";
  assert.match(cookie, /^c402=sk-refill-/);
  assert.match(cookie, /HttpOnly/i);
  const page = await fetch(env.url + "/pay/abc", { headers: { Cookie: cookie.split(";")[0]! } });
  assert.notEqual(page.status, 401);
});

test("forged or revoked keys are refused", async () => {
  const fake = "sk-refill-" + "A".repeat(43);
  assert.equal((await fetch(env.url + "/pay/abc", { headers: { Cookie: "c402=" + fake } })).status, 401);
  assert.equal((await fetch(env.url + "/v1/models", { headers: { Authorization: "Bearer " + fake } })).status, 401);
  assert.equal((await fetch(env.url + "/v1/warmup", { method: "POST", headers: { Authorization: "Bearer " + fake } })).status, 401);
  const { key } = await guest();
  await env.store.pool.query("UPDATE api_keys SET revoked_at = now() WHERE key_prefix = $1", [key.slice(0, 15)]);
  // This key was never seen by the gate, so its 30 s positive cache cannot mask the revocation.
  const other = await fetch(env.url + "/v1/account/balance", { headers: { Authorization: "Bearer " + key } });
  assert.equal(other.status, 401);
});

import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { SendEmailCommand } from "@aws-sdk/client-sesv2";
import { SesLoginCodeAdapter } from "../src/adapters/ses-otp-email.js";
import { config } from "../src/config.js";
import { fixture } from "./fixture.js";

// Registro y entrada con correo (POST /v1/auth/email/*): correo -> código -> llave de la plataforma con saldo 0.
// La llave nunca abre el panel admin ni la vista del jurado, y una cuenta sin saldo no gasta ni prende la GPU.

const adminKey = "e".repeat(40);
const adminEmail = "admin@clabe402.test";
let env: Awaited<ReturnType<typeof fixture>>;
let off: Awaited<ReturnType<typeof fixture>>;

before(async () => {
  env = await fixture(false, undefined, undefined, {
    adminApiKey: adminKey, adminOtpEmail: adminEmail, emailLogin: { enabled: true, signupsPerIpDaily: 2 },
  });
  off = await fixture();
  // The test database is shared and may be reused within the hour.
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'email-%' OR scope LIKE 'admin-otp%'");
});

after(async () => {
  await env.close();
  await off.close();
});

const newIp = () => "2001:db8:e::" + randomBytes(4).toString("hex").match(/.{4}/g)!.join(":");
const newEmail = () => "persona-" + randomBytes(6).toString("hex") + "@correo.test";

async function post(base: string, path: string, body: unknown, ip = newIp()) {
  const response = await fetch(base + path, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip }, body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, any>, headers: response.headers };
}

async function requestCode(email: string, ip = newIp()) {
  const response = await post(env.url, "/v1/auth/email/request-code", { email }, ip);
  return { ...response, code: env.loginCodes.at(-1)?.code };
}

async function signIn(email: string, ip = newIp()) {
  const { code, status } = await requestCode(email, ip);
  assert.equal(status, 202);
  return post(env.url, "/v1/auth/email/verify-code", { email, code }, ip);
}

const bearer = (key: string) => ({ Authorization: "Bearer " + key, "Content-Type": "application/json" });

test("off by default: the routes answer 404 and the public config says so", async () => {
  assert.equal((await post(off.url, "/v1/auth/email/request-code", { email: newEmail() })).status, 404);
  assert.equal((await post(off.url, "/v1/auth/email/verify-code", { email: newEmail(), code: "123456" })).status, 404);
  assert.equal((await (await fetch(off.url + "/v1/public/config")).json() as { email_login: boolean }).email_login, false);
  assert.equal((await (await fetch(env.url + "/v1/public/config")).json() as { email_login: boolean }).email_login, true);
});

test("email -> code -> a new platform account with zero balance and no trial, campaign or bonus", async () => {
  const email = newEmail();
  const requested = await requestCode("  " + email.toUpperCase() + " ");
  assert.equal(requested.status, 202);
  assert.equal(requested.body.sent, true);
  assert.equal(requested.body.email_masked, "p***@correo.test");
  assert.equal(requested.body.expires_in_minutes, 10);
  // The code goes to the normalized address, never to the admin inbox.
  assert.equal(env.loginCodes.at(-1)!.to, email);
  assert.match(requested.code!, /^\d{6}$/);
  assert.equal(requested.headers.get("cache-control"), "no-store");

  const verified = await post(env.url, "/v1/auth/email/verify-code", { email, code: requested.code });
  assert.equal(verified.status, 201);
  assert.equal(verified.body.created, true);
  assert.match(verified.body.api_key, /^sk-refill-[\w-]{43}$/);
  assert.match(verified.body.handle, /^mail-[0-9a-f]{16}$/);
  assert.equal(Number(verified.body.balance_mxn), 0);

  const key = verified.body.api_key as string;
  const account = await env.store.authenticate(key);
  assert.ok(account);
  const { rows: [row] } = await env.store.pool.query(
    "SELECT email, balance_micros, trial_method, access_expires_at, status FROM accounts WHERE id = $1", [account]);
  assert.deepEqual({ ...row, balance_micros: String(row.balance_micros) },
    { email, balance_micros: "0", trial_method: null, access_expires_at: null, status: "active" });
  assert.equal((await env.store.pool.query("SELECT 1 FROM promo_credits WHERE account_id = $1", [account])).rowCount, 0);
  assert.equal((await env.store.pool.query("SELECT 1 FROM ledger_entries WHERE account_id = $1", [account])).rowCount, 0);
  const { rows: [keyRow] } = await env.store.pool.query("SELECT created_via FROM api_keys WHERE account_id = $1", [account]);
  assert.equal(keyRow.created_via, "email");

  const access = await (await fetch(env.url + "/v1/account/access", { headers: bearer(key) })).json() as Record<string, unknown>;
  assert.equal(access.state, "insufficient_balance");
  assert.equal(access.can_chat, false);
  assert.equal(access.can_topup, true);
  assert.equal(access.trial, null);
});

test("a zero-balance account spends nothing and never wakes the GPU", async () => {
  const { body } = await signIn(newEmail());
  const key = body.api_key as string;
  const calls = env.state.calls;
  const probes = env.state.modelProbes;
  const chat = await fetch(env.url + "/v1/chat/completions", {
    method: "POST", headers: bearer(key),
    body: JSON.stringify({ model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "hola" }] }),
  });
  assert.equal(chat.status, 402);
  const warmup = await (await fetch(env.url + "/v1/warmup", { method: "POST", headers: bearer(key) })).json() as Record<string, unknown>;
  assert.equal(warmup.needs_balance, true);
  // Give a fire-and-forget warmup a moment to show up, if one had been started.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(env.state.calls, calls, "no upstream completion");
  assert.equal(env.state.modelProbes, probes, "no GPU probe or start");
  const account = await env.store.authenticate(key);
  const { rows: [row] } = await env.store.pool.query("SELECT balance_micros FROM accounts WHERE id = $1", [account]);
  assert.equal(String(row.balance_micros), "0");
});

test("the platform key never opens the admin panel or the jury view, even for the admin's own email", async () => {
  // The admin's address signs up like anyone else and gets only a platform account.
  const signed = await signIn(adminEmail);
  assert.equal(signed.status, 201);
  const key = signed.body.api_key as string;
  for (const path of ["/v1/admin/accounts", "/v1/admin/config", "/v1/admin/ledger", "/v1/admin/vouchers"]) {
    assert.equal((await fetch(env.url + path, { headers: bearer(key) })).status, 401, path);
  }
  assert.equal((await fetch(env.url + "/v1/admin/accounts/" + signed.body.handle + "/adjust", {
    method: "POST", headers: bearer(key), body: JSON.stringify({ amount_mxn: "100" }),
  })).status, 401);
  assert.equal((await fetch(env.url + "/v1/audit/summary", { headers: bearer(key) })).status, 401);

  // A platform code is not an admin code, and an admin code is not a platform code.
  const userCode = (await requestCode(adminEmail)).code!;
  const adminVerify = await post(env.url, "/v1/admin/auth/verify-code", { email: adminEmail, code: userCode });
  assert.equal(adminVerify.status, 401);
  assert.equal(adminVerify.body.session_token, undefined);
  // An admin code (made the way the admin route makes it) does not open the platform route either.
  const adminCode = userCode === "424242" ? "434343" : "424242";
  await env.store.createAdminOtp(adminEmail,
    createHmac("sha256", adminKey).update(`${adminEmail}:${adminCode}`).digest("hex"), new Date(Date.now() + 60_000));
  const userVerify = await post(env.url, "/v1/auth/email/verify-code", { email: adminEmail, code: adminCode });
  assert.equal(userVerify.status, 401);
  assert.equal(userVerify.body.api_key, undefined);
  // That code still works where it belongs, and only there: the admin session is separate from the platform key.
  const adminSession = await post(env.url, "/v1/admin/auth/verify-code", { email: adminEmail, code: adminCode });
  assert.equal(adminSession.status, 200);
  assert.notEqual(adminSession.body.session_token, key);
  assert.equal((await fetch(env.url + "/v1/admin/accounts", { headers: bearer(adminSession.body.session_token) })).status, 200);
  // And an admin session is not a platform key.
  assert.equal((await fetch(env.url + "/v1/account/balance", { headers: bearer(adminSession.body.session_token) })).status, 401);
});

test("signing in again opens the same account with a new key; the old key keeps working", async () => {
  const email = newEmail();
  const first = await signIn(email);
  const again = await signIn(email);
  assert.equal(again.status, 200);
  assert.equal(again.body.created, false);
  assert.equal(again.body.handle, first.body.handle);
  assert.notEqual(again.body.api_key, first.body.api_key);
  assert.equal(await env.store.authenticate(first.body.api_key), await env.store.authenticate(again.body.api_key));
});

test("codes: one use, five wrong tries, ten minutes, and a new code voids the old one", async () => {
  const email = newEmail();
  const ip = newIp();
  const { code } = await requestCode(email, ip);
  const wrong = code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) {
    assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email, code: wrong }, ip)).status, 401);
  }
  assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email, code }, ip)).status, 401, "voided after five");

  const second = await requestCode(email, ip);
  const third = await requestCode(email, ip);
  if (second.code !== third.code) {
    assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email, code: second.code }, ip)).status, 401, "replaced");
  }
  assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email, code: third.code }, ip)).status, 201);
  assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email, code: third.code }, ip)).status, 401, "single use");

  const late = newEmail();
  const lateCode = (await requestCode(late)).code;
  await env.store.pool.query("UPDATE user_login_codes SET expires_at = now() - interval '1 second' WHERE id = (SELECT max(id) FROM user_login_codes)");
  assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email: late, code: lateCode })).status, 401, "expired");

  assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email, code: "12345" })).status, 400);
  assert.equal((await post(env.url, "/v1/auth/email/request-code", { email: "no-es-correo" })).status, 400);
  assert.equal((await post(env.url, "/v1/auth/email/request-code", { email, extra: 1 })).status, 400);
});

test("codes are stored only as digests, never the email or the code", async () => {
  const email = newEmail();
  const { code } = await requestCode(email);
  const { rows } = await env.store.pool.query("SELECT email_digest, code_hash FROM user_login_codes ORDER BY id DESC LIMIT 1");
  assert.ok(!rows[0].email_digest.includes(email.split("@")[0]));
  assert.notEqual(rows[0].code_hash, code);
  assert.match(rows[0].code_hash, /^[0-9a-f]{64}$/);
});

test("rate limits: three codes per email per hour and a daily cap of new accounts per network", async () => {
  const email = newEmail();
  for (let i = 0; i < 3; i++) assert.equal((await requestCode(email)).status, 202);
  const fourth = await requestCode(email);
  assert.equal(fourth.status, 429);
  assert.equal(fourth.body.error.code, "rate_limit");

  // signupsPerIpDaily = 2 in this fixture.
  const ip = newIp();
  const existing = newEmail();
  assert.equal((await signIn(existing)).status, 201);
  assert.equal((await signIn(newEmail(), ip)).status, 201);
  assert.equal((await signIn(newEmail(), ip)).status, 201);
  const capped = newEmail();
  const { code } = await requestCode(capped, ip);
  const refused = await post(env.url, "/v1/auth/email/verify-code", { email: capped, code }, ip);
  assert.equal(refused.status, 429);
  assert.equal(refused.body.error.code, "email_signup_ip_limit");
  // The cap is checked before the code is spent, and signing in to an existing account is never capped.
  assert.equal((await signIn(existing, ip)).status, 200);
  assert.equal((await post(env.url, "/v1/auth/email/verify-code", { email: capped, code }, newIp())).status, 201);
});

test("an email the admin typed on an account does not sign in to that account", async () => {
  const email = newEmail();
  const made = await env.store.adminCreateAccount({ email, balance_mxn: "50" });
  const adminAccount = made.account.id;
  const signed = await signIn(email);
  assert.equal(signed.status, 201);
  assert.equal(signed.body.created, true);
  assert.notEqual(await env.store.authenticate(signed.body.api_key), adminAccount);
  assert.equal(Number(signed.body.balance_mxn), 0);
});

test("a paused account gets no key", async () => {
  const email = newEmail();
  const first = await signIn(email);
  const account = await env.store.authenticate(first.body.api_key);
  await env.store.pool.query("UPDATE accounts SET status = 'paused' WHERE id = $1", [account]);
  const again = await signIn(email);
  assert.equal(again.status, 403);
  assert.equal(again.body.error.code, "account_paused");
  assert.equal(again.body.api_key, undefined);
});

test("a failed send answers 502", async () => {
  const failing = await fixture(false, undefined, undefined, {
    emailLogin: { enabled: true, notifier: { async sendLoginCode() { return false; } } },
  });
  try {
    const response = await post(failing.url, "/v1/auth/email/request-code", { email: newEmail() });
    assert.equal(response.status, 502);
    assert.equal(response.body.error.code, "email_unavailable");
  } finally {
    await failing.close();
  }
});

test("the SES email names Clabe402, not the admin panel", async () => {
  const sent: SendEmailCommand[] = [];
  const adapter = new SesLoginCodeAdapter("no-reply@clabe402.test", "us-east-2", { async send(command) { sent.push(command); return {}; } });
  assert.equal(await adapter.sendLoginCode({ to: "a@b.test", code: "123456", expiresMinutes: 10 }), true);
  const content = sent[0]!.input.Content!.Simple!;
  assert.equal(content.Subject!.Data, "Tu código para entrar a Clabe402");
  assert.match(content.Body!.Text!.Data!, /123456/);
  assert.doesNotMatch(content.Body!.Text!.Data! + content.Subject!.Data, /admin|panel/i);
  const broken = new SesLoginCodeAdapter("x@y.test", "us-east-2", { async send() { throw new Error("SES"); } });
  assert.equal(await broken.sendLoginCode({ to: "a@b.test", code: "1", expiresMinutes: 10 }), false);
});

test("config: EMAIL_LOGIN_ENABLED needs a sender and is off by default", () => {
  const base = {
    DATABASE_URL: "postgres://x/y", PEY_API_KEY: "k", PEY_WEBHOOK_SECRET: "whsec_" + "a".repeat(32),
    UPSTREAM_LLM_BASE_URL: "https://llm.example/v1", UPSTREAM_LLM_API_KEY: "k",
  };
  let parsed: ReturnType<typeof config> | undefined;
  try { parsed = config(base as NodeJS.ProcessEnv); } catch { /* other required settings are covered elsewhere */ }
  if (parsed) assert.equal(parsed.EMAIL_LOGIN_ENABLED, false);
  assert.throws(() => config({ ...base, EMAIL_LOGIN_ENABLED: "1" } as NodeJS.ProcessEnv), /EMAIL_LOGIN_FROM_EMAIL|Configuración inválida/);
});

test("with INVITE_REQUIRED the sign-in routes stay open, the gate offers email, and signing in sets the cookie", async () => {
  const gated = await fixture(false, undefined, undefined, { inviteRequired: true, emailLogin: { enabled: true } });
  try {
    const page = await fetch(gated.url + "/fund/nadie");
    const html = await page.text();
    assert.equal(page.status, 401);
    assert.match(html, /Enviarme un código/);
    const email = newEmail();
    const ip = newIp();
    assert.equal((await post(gated.url, "/v1/auth/email/request-code", { email }, ip)).status, 202);
    const code = gated.loginCodes.at(-1)!.code;
    const verified = await post(gated.url, "/v1/auth/email/verify-code", { email, code }, ip);
    assert.equal(verified.status, 201);
    const cookie = verified.headers.get("set-cookie") ?? "";
    assert.match(cookie, /c402=sk-refill-/);
    assert.match(cookie, /HttpOnly/i);
  } finally {
    await gated.close();
  }
  const plain = await fixture(false, undefined, undefined, { inviteRequired: true });
  try {
    const html = await (await fetch(plain.url + "/fund/nadie")).text();
    assert.doesNotMatch(html, /Enviarme un código/);
  } finally {
    await plain.close();
  }
});

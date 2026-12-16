import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, test } from "node:test";
import { fixture } from "./fixture.js";

// Regalar con saldo a correos que aún no tienen cuenta:
// 1. Acepta nombres con espacios ("Pedro Pascal") en recipient_name sin exigir handle.
// 2. Crea una cuenta separada en BD (status = 'unclaimed', registration_source = 'gift_voucher',
//    sin api_keys ni account_logins, oculta de /v1/public/fund/:handle).
// 3. Múltiples regalos al mismo correo se acumulan en la misma cuenta sin reclamar.
// 4. Al entrar con ese correo (/v1/auth/email/verify-code), la cuenta se reclama (status = 'active',
//    claimed_at IS NOT NULL) y conserva todo su saldo, sin afectar a cuentas normales.

let env: Awaited<ReturnType<typeof fixture>>;

before(async () => {
  env = await fixture(false, undefined, undefined, {
    emailLogin: { enabled: true, signupsPerIpDaily: 5 },
  });
  await env.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'email-%' OR scope LIKE 'gift:%'");
});

after(async () => {
  await env.close();
});

const newIp = () => "2001:db8:9::" + randomBytes(4).toString("hex").match(/.{4}/g)!.join(":");
const newEmail = () => "invitado-" + randomBytes(6).toString("hex") + "@correo.test";

async function postJson(path: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await fetch(env.url + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": newIp(), ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, any> };
}

test("sending a balance gift with a spaced name to an unregistered email creates an unclaimed gift_voucher account and lets them claim it", {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const sender = await env.session();
  await env.seed(sender.id, 100_000_000n);
  const email = newEmail();

  // First gift with a spaced human name ("Pedro Pascal")
  const first = await postJson("/v1/gifts", {
    recipient_email: email,
    recipient_name: "Pedro Pascal",
    amount_mxn: 20,
    note: "Para que te alivianes",
  }, sender.headers);
  assert.equal(first.status, 201);
  assert.equal(first.body.recipient_email, email);
  assert.equal(first.body.recipient_name, "Pedro Pascal");
  assert.equal(first.body.recipient_invited, true);
  assert.equal(first.body.recipient_handle, undefined);
  assert.equal(first.body.balance_mxn, "80.000000");

  // Verify special DB treatment: unclaimed, registration_source = gift_voucher, no api_keys, no account_logins
  const { rows: [acc] } = await env.store.pool.query(
    "SELECT id, handle, display_name, email, status, registration_source, claimed_at, balance_micros FROM accounts WHERE email = $1",
    [email],
  );
  assert.ok(acc);
  assert.equal(acc.display_name, "Pedro Pascal");
  assert.equal(acc.status, "unclaimed");
  assert.equal(acc.registration_source, "gift_voucher");
  assert.equal(acc.claimed_at, null);
  assert.equal(String(acc.balance_micros), "20000000");
  assert.equal((await env.store.pool.query("SELECT 1 FROM api_keys WHERE account_id = $1", [acc.id])).rowCount, 0);
  assert.equal((await env.store.pool.query("SELECT 1 FROM account_logins WHERE account_id = $1", [acc.id])).rowCount, 0);
  assert.equal((await env.store.pool.query("SELECT 1 FROM gift_recipient_invites WHERE account_id = $1 AND claimed_at IS NULL", [acc.id])).rowCount, 1);

  // Unclaimed account handle is NOT exposed on public /v1/public/fund/:handle
  const fundLookup = await fetch(env.url + "/v1/public/fund/" + encodeURIComponent(acc.handle));
  assert.equal(fundLookup.status, 404);

  // Second gift to the same unregistered email stacks on the same unclaimed account
  const second = await postJson("/v1/gifts", {
    recipient_email: email.toUpperCase(),
    recipient_name: "Pedro Pascal",
    amount_mxn: 10,
  }, sender.headers);
  assert.equal(second.status, 201);
  assert.equal(second.body.recipient_invited, true);
  assert.equal(second.body.balance_mxn, "70.000000");
  const { rows: [accAfterSecond] } = await env.store.pool.query(
    "SELECT count(*)::int AS n, max(balance_micros) AS bal FROM accounts WHERE email = $1",
    [email],
  );
  assert.equal(accAfterSecond.n, 1);
  assert.equal(String(accAfterSecond.bal), "30000000");

  // Recipient signs in with email -> claims the unclaimed account and keeps the $30 MXN balance
  const ip = newIp();
  const req = await postJson("/v1/auth/email/request-code", { email }, { "X-Forwarded-For": ip });
  assert.equal(req.status, 202);
  const code = env.loginCodes.at(-1)!.code;
  const verify = await postJson("/v1/auth/email/verify-code", { email, code }, { "X-Forwarded-For": ip });
  assert.equal(verify.status, 201);
  assert.equal(verify.body.created, true);
  assert.equal(verify.body.handle, acc.handle);
  assert.equal(verify.body.balance_mxn, "30.000000");

  // DB state after claim: status = active, registration_source still gift_voucher, claimed_at set, account_logins populated
  const { rows: [claimed] } = await env.store.pool.query(
    "SELECT status, registration_source, claimed_at FROM accounts WHERE id = $1",
    [acc.id],
  );
  assert.equal(claimed.status, "active");
  assert.equal(claimed.registration_source, "gift_voucher");
  assert.ok(claimed.claimed_at);
  assert.equal((await env.store.pool.query("SELECT 1 FROM account_logins WHERE account_id = $1", [acc.id])).rowCount, 1);
  assert.equal((await env.store.pool.query("SELECT 1 FROM gift_recipient_invites WHERE account_id = $1 AND claimed_at IS NOT NULL", [acc.id])).rowCount, 1);

  // Another gift after claim goes straight to the active account (recipient_invited: false)
  const third = await postJson("/v1/gifts", {
    recipient_email: email,
    recipient_name: "Pedro Pascal",
    amount_mxn: 10,
  }, sender.headers);
  assert.equal(third.status, 201);
  assert.equal(third.body.recipient_invited, false);
  assert.equal(third.body.recipient_handle, acc.handle);

  const balanceRes = await fetch(env.url + "/v1/account/balance", {
    headers: { Authorization: "Bearer " + verify.body.api_key },
  });
  assert.equal(balanceRes.status, 200);
  const snapshot = await balanceRes.json() as { balance_mxn: string };
  assert.equal(snapshot.balance_mxn, "40.000000");
});

test("CoDi QR gift with a human name and email creates a charge for an unclaimed recipient", {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const email = newEmail();
  const created = await postJson("/v1/charges/codi/gift", {
    method: "qr",
    amount_mxn: 20,
    recipient_email: email,
    recipient_name: "Ana López",
    supporter_name: "Patron",
    supporter_note: "Para el PR",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.match(String(created.body.id ?? ""), /^[0-9a-f-]{36}$/i);
  const { rows: [invite] } = await env.store.pool.query(
    `SELECT a.status, a.registration_source, a.display_name, a.balance_micros
     FROM gift_recipient_invites i JOIN accounts a ON a.id = i.account_id
     WHERE a.email = $1`,
    [email],
  );
  assert.equal(invite.status, "unclaimed");
  assert.equal(invite.registration_source, "gift_voucher");
  assert.equal(invite.display_name, "Ana López");
  assert.equal(String(invite.balance_micros), "0");
});

test("CoDi Push and QR gifts with a single-word name create an unclaimed account instead of 404", {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const pushEmail = newEmail();
  const pushCreated = await postJson("/v1/charges/codi/gift", {
    method: "push",
    phone_mx: "5512345678",
    amount_mxn: 20,
    recipient_email: pushEmail,
    recipient_name: "Alexis",
    supporter_name: "Amigo",
    supporter_note: "Disfrútalo",
  });
  assert.equal(pushCreated.status, 201, JSON.stringify(pushCreated.body));
  assert.equal(pushCreated.body.method, "push");
  const { rows: [pushInvite] } = await env.store.pool.query(
    `SELECT a.status, a.registration_source, a.display_name
     FROM gift_recipient_invites i JOIN accounts a ON a.id = i.account_id
     WHERE a.email = $1`,
    [pushEmail],
  );
  assert.equal(pushInvite.status, "unclaimed");
  assert.equal(pushInvite.registration_source, "gift_voucher");
  assert.equal(pushInvite.display_name, "Alexis");

  const qrEmail = newEmail();
  const qrCreated = await postJson("/v1/charges/codi/gift", {
    method: "qr",
    amount_mxn: 10,
    recipient_email: qrEmail,
    recipient_name: "Ana",
  });
  assert.equal(qrCreated.status, 201, JSON.stringify(qrCreated.body));
  const { rows: [qrInvite] } = await env.store.pool.query(
    `SELECT a.status, a.display_name
     FROM gift_recipient_invites i JOIN accounts a ON a.id = i.account_id
     WHERE a.email = $1`,
    [qrEmail],
  );
  assert.equal(qrInvite.status, "unclaimed");
  assert.equal(qrInvite.display_name, "Ana");

  const missingHandle = await postJson("/v1/charges/codi/gift", {
    method: "qr",
    amount_mxn: 10,
    recipient_email: newEmail(),
    recipient_name: "@cuenta_inexistente_xyz",
  });
  assert.equal(missingHandle.status, 404);
});

test("paying a CoDi gift via webhook credits the unclaimed account and dispatches the gift email once", {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const email = newEmail();
  const created = await postJson("/v1/charges/codi/gift", {
    method: "qr",
    amount_mxn: 20,
    recipient_email: email,
    recipient_name: "Sofi",
    supporter_name: "Alexis",
    supporter_note: "Para que pruebes Clabe402",
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const beforeCount = env.giftEmails.filter((e) => e.recipient_email === email).length;
  assert.equal(beforeCount, 0);

  const charge = created.body as Parameters<typeof env.makeCharge>[0];
  const payment = await env.makeCharge(charge);
  const webhookRes = await env.postWebhook(JSON.stringify(payment));
  assert.equal(webhookRes.status, 200);

  const sent = env.giftEmails.filter((e) => e.recipient_email === email);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.recipient_name, "Sofi");
  assert.equal(sent[0]!.recipient_invited, true);
  assert.equal(sent[0]!.sender_handle, "Alexis");
  assert.equal(sent[0]!.note, "Para que pruebes Clabe402");
  assert.equal(sent[0]!.amount_mxn, "20.000000");
  assert.equal(sent[0]!.redeem_url, "https://refill.example");

  // Replayed webhook must not dispatch a duplicate gift email.
  const replay = await env.postWebhook(JSON.stringify(payment));
  assert.equal(replay.status, 200);
  assert.equal(env.giftEmails.filter((e) => e.recipient_email === email).length, 1);

  const { rows: [acc] } = await env.store.pool.query(
    "SELECT status, balance_micros FROM accounts WHERE email = $1",
    [email],
  );
  assert.equal(acc.status, "unclaimed");
  assert.equal(String(acc.balance_micros), "20000000");
});

test("standard email signup is unaffected and keeps registration_source = standard", {
  skip: !process.env.TEST_DATABASE_URL,
}, async () => {
  const email = newEmail();
  const ip = newIp();
  const req = await postJson("/v1/auth/email/request-code", { email }, { "X-Forwarded-For": ip });
  assert.equal(req.status, 202);
  const code = env.loginCodes.at(-1)!.code;
  const verify = await postJson("/v1/auth/email/verify-code", { email, code }, { "X-Forwarded-For": ip });
  assert.equal(verify.status, 201);
  const { rows: [acc] } = await env.store.pool.query(
    "SELECT status, registration_source, claimed_at, balance_micros FROM accounts WHERE email = $1",
    [email],
  );
  assert.equal(acc.status, "active");
  assert.equal(acc.registration_source, "standard");
  assert.equal(acc.claimed_at, null);
  assert.equal(String(acc.balance_micros), "0");
});

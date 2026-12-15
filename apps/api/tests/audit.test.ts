import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { fixture } from "./fixture.js";

const adminKey = "b".repeat(40);
const email = "admin@clabe402.test";
let env: Awaited<ReturnType<typeof fixture>>;
let adminSession = "";

before(async () => {
  env = await fixture(false, undefined, undefined, { adminApiKey: adminKey, adminOtpEmail: email });
  await env.store.pool.query(`DELETE FROM rate_limits WHERE scope LIKE 'admin-otp:%' OR scope LIKE 'admin-otp-verify:%'
    OR scope LIKE 'audit%'`);
  const json = { "Content-Type": "application/json" };
  assert.equal((await fetch(env.url + "/v1/admin/auth/request-code", {
    method: "POST", headers: json, body: JSON.stringify({ email }) })).status, 202);
  const verified = await fetch(env.url + "/v1/admin/auth/verify-code", {
    method: "POST", headers: json, body: JSON.stringify({ email, code: env.lastOtpCode() }) });
  adminSession = (await verified.json() as { session_token: string }).session_token;
});

after(async () => { await env.close(); });

const adminCall = (path: string, init: RequestInit = {}) => fetch(env.url + path, {
  ...init, headers: { Authorization: "Bearer " + adminSession, "Content-Type": "application/json" } });
const auditCall = (token: string, path: string, init: RequestInit = {}) => fetch(env.url + "/v1/audit" + path, {
  ...init, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", ...(init.headers as object) } });

async function newGrant(label = "Jurado " + randomUUID().slice(0, 6), expires_at?: string) {
  const created = await adminCall("/v1/admin/auditors", { method: "POST", body: JSON.stringify({ label, ...(expires_at ? { expires_at } : {}) }) });
  assert.equal(created.status, 201);
  const body = await created.json() as { id: string; link_path: string; expires_at: string };
  const secret = /#g=([A-Za-z0-9_-]{32})$/.exec(body.link_path)?.[1];
  assert.ok(secret, "link carries the secret after #");
  return { id: body.id, secret, expiresAt: body.expires_at };
}

async function exchange(secret: string) {
  return fetch(env.url + "/v1/audit/auth/exchange", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }) });
}

async function judge() {
  const grant = await newGrant();
  const res = await exchange(grant.secret);
  assert.equal(res.status, 200);
  return { ...grant, token: (await res.json() as { token: string }).token };
}

/** A real paid chain: charge created in (fake) pey, signed webhook, credit. Plus a duplicate and a forged webhook. */
async function paidCharge() {
  const user = await env.session();
  const charge = await env.postCharge(user.headers);
  const body = JSON.stringify(await env.makeCharge(charge));
  assert.equal((await env.postWebhook(body)).status, 200);
  assert.equal((await env.postWebhook(body)).status, 200); // pey retries: second one is a duplicate
  const forged = await env.postWebhook(body, { ...env.sign(body), "webhook-signature": "v1,AAAA" });
  assert.equal(forged.status, 401);
  await env.peyEvents.pending;
  return { user, charge, body };
}

const STATE_TABLES = ["accounts", "codi_charges", "ledger_entries", "vouchers", "api_keys", "reservations", "usage_logs"];
/**
 * Other test files share this database and run at the same time (--test-concurrency=2): a voucher redeemed by
 * admin.test.ts adds an account, a key, a voucher and a ledger row mid-walk. Rows created after the cutoff are
 * theirs, never the auditor's (its routes run READ ONLY), so they are left out; every older row must stay identical.
 */
async function snapshot(cutoff: Date) {
  const counts: Record<string, string> = {};
  for (const table of STATE_TABLES) {
    const recent = table === "reservations" ? "" : "WHERE t.created_at < $1";
    // A voucher another file made a moment before the cutoff may be redeemed mid-walk (its redemptions count goes
    // up), so vouchers are compared from 30 s earlier.
    const since = table === "vouchers" ? new Date(cutoff.getTime() - 30_000) : cutoff;
    const { rows: [row] } = await env.store.pool.query<{ n: string; h: string }>(
      `SELECT count(*)::text AS n, md5(COALESCE(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM ${table} t ${recent}`,
      recent ? [since] : []);
    counts[table] = row!.n + ":" + row!.h;
  }
  return counts;
}

const AUDIT_GETS = ["/me", "/summary", "/payments", "/payments?status=PAID&method=qr", "/pey-events",
  "/pey-events?direction=inbound_webhook&result=duplicate", "/ledger", "/ledger?type=TOPUP_CODI", "/integrity", "/status",
  "/export?view=payments&format=csv", "/export?view=pey-events&format=json", "/export?view=ledger&format=csv"];

test("cada cobro y webhook de pey queda en pey_events, incluidos duplicados y firmas inválidas", async () => {
  const { charge } = await paidCharge();
  const { rows } = await env.store.pool.query<{ direction: string; result: string; signature_valid: boolean | null;
    pey_charge_id: string | null; pey_transaction_id: string | null; webhook_id: string | null; body_sha256: string | null;
    charge_id: string | null; amount_micros: string | null }>(
    `SELECT direction, result, signature_valid, pey_charge_id, pey_transaction_id, webhook_id, body_sha256, charge_id::text,
      amount_micros::text FROM pey_events WHERE charge_id = $1 OR (charge_id IS NULL AND created_at > now() - interval '1 minute')
      ORDER BY id`, [charge.id]);
  const mine = rows.filter((row) => row.charge_id === charge.id);
  assert.deepEqual(mine.map((row) => row.direction + ":" + row.result),
    ["outbound_create:created", "inbound_webhook:credited", "inbound_webhook:duplicate"]);
  assert.equal(mine[0]!.amount_micros, "20000000");
  assert.ok(mine[1]!.pey_transaction_id && mine[1]!.webhook_id && /^[0-9a-f]{64}$/.test(mine[1]!.body_sha256!));
  const forged = rows.find((row) => row.result === "unauthorized");
  assert.ok(forged, "forged webhook is logged");
  // Nothing a forged webhook claims is stored: no charge, amount, ids from its body.
  assert.equal(forged.signature_valid, false);
  assert.equal(forged.charge_id, null);
  assert.equal(forged.amount_micros, null);
  assert.equal(forged.pey_transaction_id, null);
});

test("pey_events es de solo inserción", async () => {
  await assert.rejects(env.store.pool.query("UPDATE pey_events SET result = 'credited'"), /append-only/);
  await assert.rejects(env.store.pool.query("DELETE FROM pey_events"), /append-only/);
});

test("un cobro que pey rechaza queda registrado con su estado HTTP", async () => {
  const user = await env.session();
  env.state.peyStatus = 422;
  try {
    const res = await fetch(env.url + "/v1/charges/codi", {
      method: "POST", headers: { ...user.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ method: "qr", amount_mxn: 20 }) });
    assert.ok(res.status >= 400);
  } finally {
    env.state.peyStatus = undefined;
  }
  await env.peyEvents.pending;
  const { rows: [row] } = await env.store.pool.query<{ result: string; http_status: number }>(`
    SELECT e.result, e.http_status FROM pey_events e JOIN codi_charges c ON c.id = e.charge_id
    WHERE c.account_id = $1 AND e.direction = 'outbound_create' ORDER BY e.id DESC LIMIT 1`, [user.id]);
  assert.deepEqual(row, { result: "rejected", http_status: 422 });
});

test("el token de auditor no abre ninguna ruta del admin", async () => {
  const { token } = await judge();
  for (const path of ["/accounts", "/vouchers", "/charges", "/ledger", "/config", "/errors", "/auditors"]) {
    const res = await fetch(env.url + "/v1/admin" + path, { headers: { Authorization: "Bearer " + token } });
    assert.equal(res.status, 401, path);
  }
  for (const path of ["/config/warmup", "/vouchers", "/accounts", "/auditors"]) {
    const res = await fetch(env.url + "/v1/admin" + path, {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(res.status, 401, "POST " + path);
  }
});

test("la API de auditor solo acepta lecturas", async () => {
  const { token } = await judge();
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    for (const path of ["/payments", "/ledger", "/summary", "/pey-events"]) {
      const res = await auditCall(token, path, { method, body: "{}" });
      assert.equal(res.status, 405, method + " " + path);
    }
  }
  assert.equal((await auditCall(token, "/auth/exchange", { method: "GET" })).status, 405);
});

test("recorrer toda la vista de auditor no cambia nada ni prende la GPU", async () => {
  await paidCharge();
  const { token } = await judge();
  const probes = env.state.modelProbes, calls = env.state.calls, peyCalls = env.state.peyRequests.length;
  const cutoff = new Date();
  const before = await snapshot(cutoff);
  const payments = await (await auditCall(token, "/payments")).json() as { items: { ref: string }[] };
  for (const path of [...AUDIT_GETS, "/payments/" + payments.items[0]!.ref]) {
    const res = await auditCall(token, path);
    assert.equal(res.status, 200, path);
    await res.arrayBuffer();
  }
  assert.deepEqual(await snapshot(cutoff), before);
  assert.equal(env.state.modelProbes, probes, "no warmup");
  assert.equal(env.state.calls, calls, "no model call");
  assert.equal(env.state.peyRequests.length, peyCalls, "no pey charge");
});

test("las respuestas del auditor no traen datos personales ni secretos", async () => {
  const user = await env.session();
  await env.store.pool.query(`UPDATE accounts SET email = 'juez.secreto@ejemplo.mx', phone_mx = '5512345678' WHERE id = $1`, [user.id]);
  const charge = await env.postCharge(user.headers, "push");
  const body = JSON.stringify({ ...await env.makeCharge(charge), payerAccount: "012180001234567891" });
  assert.equal((await env.postWebhook(body)).status, 200);
  await env.peyEvents.pending;
  const { token } = await judge();
  const payments = await (await auditCall(token, "/payments")).json() as { items: { ref: string }[] };
  let all = "";
  for (const path of [...AUDIT_GETS, "/payments/" + payments.items[0]!.ref]) all += await (await auditCall(token, path)).text();
  assert.doesNotMatch(all, /@/);
  assert.doesNotMatch(all, /5512345678|5500000000|012180001234567891/);
  assert.doesNotMatch(all, /sk-|whsec_|fixture-only/);
  assert.doesNotMatch(all, /code_hash|qr_payload|payment_url|supporter_|phone_digest|payer_digest|concept/);
  assert.doesNotMatch(all, new RegExp(user.id), "account ids show as aliases");
  assert.doesNotMatch(all, new RegExp(charge.id), "charge ids show as aliases");
  assert.match(all, /cuenta-[0-9a-f]{8}/);
});

test("la cadena de pagos une cobro, webhook firmado y abono", async () => {
  const { charge } = await paidCharge();
  const { token } = await judge();
  const { rows: [row] } = await env.store.pool.query<{ pey_charge_id: string }>(
    "SELECT pey_charge_id FROM codi_charges WHERE id = $1", [charge.id]);
  const list = await (await auditCall(token, "/payments?status=PAID")).json() as { items: {
    ref: string; pey_charge_id: string; verdict: string; webhooks: number; duplicate_webhooks: number;
    pey_create: { result: string } | null; credit: { amount_mxn: string } | null; pey_transaction_id: string | null;
  }[] };
  const item = list.items.find((p) => p.pey_charge_id === row!.pey_charge_id);
  assert.ok(item);
  assert.equal(item.verdict, "completo");
  assert.equal(item.pey_create?.result, "created");
  assert.equal(item.webhooks, 2);
  assert.equal(item.duplicate_webhooks, 1);
  assert.equal(item.credit?.amount_mxn, "20.000000");
  assert.ok(item.pey_transaction_id);
  const detail = await (await auditCall(token, "/payments/" + item.ref)).json() as {
    events: { direction: string; result: string }[]; ledger: { type: string; pey_transaction_id: string | null }[] };
  assert.deepEqual(detail.events.map((e) => e.result), ["created", "credited", "duplicate"]);
  assert.equal(detail.ledger[0]?.type, "TOPUP_CODI");
  assert.equal(detail.ledger[0]?.pey_transaction_id, item.pey_transaction_id);
});

test("las pruebas de integridad pasan sobre datos reales", async () => {
  await paidCharge();
  const { token } = await judge();
  const result = await (await auditCall(token, "/integrity")).json() as { checks: { id: string; ok: boolean; detail: string }[] };
  const byId = Object.fromEntries(result.checks.map((check) => [check.id, check]));
  // The test database is shared with other test files that seed balances directly, so only the checks
  // those files cannot affect are asserted here; the rest must at least report.
  assert.equal(result.checks.length, 8);
  for (const id of ["ledger_append_only", "log_append_only", "negative", "webhook_matches_credit"]) {
    assert.equal(byId[id]?.ok, true, id + ": " + byId[id]?.detail);
  }
});

test("un enlace revocado o caducado ya no entra y corta las sesiones abiertas", async () => {
  const grant = await judge();
  assert.equal((await auditCall(grant.token, "/me")).status, 200);
  assert.equal((await adminCall(`/v1/admin/auditors/${grant.id}/revoke`, { method: "POST" })).status, 200);
  assert.equal((await auditCall(grant.token, "/me")).status, 401);
  assert.equal((await exchange(grant.secret)).status, 401);

  const short = await newGrant("Caduca pronto", new Date(Date.now() + 60_000).toISOString());
  const opened = await exchange(short.secret);
  const { token } = await opened.json() as { token: string };
  // Move the link's expiry into the past, as if the minute passed.
  await env.store.pool.query("UPDATE auditor_grants SET expires_at = now() - interval '1 second' WHERE id = $1", [short.id]);
  assert.equal((await auditCall(token, "/me")).status, 401);
  assert.equal((await exchange(short.secret)).status, 401);
  assert.equal((await exchange("x".repeat(32))).status, 401);
});

test("el admin no puede crear enlaces de más de 30 días y cada consulta queda en la bitácora", async () => {
  const far = new Date(Date.now() + 40 * 86_400_000).toISOString();
  assert.equal((await adminCall("/v1/admin/auditors", { method: "POST", body: JSON.stringify({ label: "x", expires_at: far }) })).status, 400);
  const grant = await judge();
  await auditCall(grant.token, "/payments?status=PAID&secret=no-se-guarda");
  await new Promise((resolve) => setTimeout(resolve, 100));
  const log = await (await adminCall(`/v1/admin/auditors/${grant.id}/log`)).json() as {
    items: { route: string; query: Record<string, string>; status: number }[] };
  const hit = log.items.find((entry) => entry.route === "/payments");
  assert.ok(hit);
  assert.deepEqual(hit.query, { status: "PAID" });
  assert.ok(log.items.some((entry) => entry.route === "/auth/exchange" && entry.status === 200));
  await assert.rejects(env.store.pool.query("DELETE FROM auditor_access_log"), /append-only/);
});

test("sin ADMIN_API_KEY la vista de auditor responde 404", async () => {
  const bare = await fixture();
  try {
    assert.equal((await fetch(bare.url + "/v1/audit/me")).status, 404);
  } finally {
    await bare.close();
  }
});

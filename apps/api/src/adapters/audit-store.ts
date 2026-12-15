import { createHmac, randomBytes, randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { money } from "../domain/money.js";

/**
 * Everything the jury's read-only view can see. Every query runs inside a READ ONLY transaction with a short
 * timeout, so even a bug here cannot write. Accounts and charges show as stable aliases (an HMAC of the id);
 * emails, phones, notes, QR payloads, payment links and voucher hashes never leave this file.
 * The only writes are the auditor's own grants, sessions and access log, in their own methods below.
 */

const SESSION_HOURS = 12;
const MAX_ROWS = 200;
export const EXPORT_ROWS = 2000;

export type AuditFilters = {
  limit?: number; offset?: number; status?: string; method?: string; kind?: string; result?: string;
  direction?: string; type?: string; account?: string; from?: Date; to?: Date;
};

type Params = unknown[];
function param(params: Params, value: unknown) {
  params.push(value);
  return "$" + params.length;
}
const mxn = (micros: string | null | undefined) => micros === null || micros === undefined ? null : money(BigInt(micros));
const iso = (value: Date | string | null | undefined) => value ? new Date(value).toISOString() : null;
const limitOf = (filters: AuditFilters, max = MAX_ROWS) => Math.min(Math.max(filters.limit ?? 50, 1), max);

const CHARGE_STATUS = new Set(["CREATING", "PENDING", "PAID", "FAILED", "EXPIRED"]);
const METHODS = new Set(["qr", "push", "link"]);
const KINDS = new Set(["SELF_TOPUP", "FUND_MY_TOKENS", "VOUCHER_FUND", "EARLY_ACCESS"]);
const RESULTS = new Set(["created", "rejected", "timeout", "error", "credited", "duplicate", "unauthorized", "invalid",
  "mismatch", "unmatched", "ignored"]);
const LEDGER_TYPES = new Set(["TOPUP_CODI", "USAGE_LLM", "ADJUSTMENT", "ADMIN_ADJUST"]);
/** The only metadata keys the jury sees. Admin reasons, gift notes and gift ids are free text or secrets. */
const LEDGER_KINDS = new Set(["EARLY_ACCESS", "EARLY_ACCESS_BONUS", "TOPUP_PROMO_BONUS", "WELCOME_BONUS",
  "VOUCHER_REDEEMED", "GIFT_VOUCHER_SENT", "GIFT_VOUCHER_REFUNDED", "GIFT_SENT", "GIFT_RECEIVED",
  "ADMIN_OPENING_BALANCE", "ADMIN_ADJUST"]);

export class AuditStore {
  constructor(private readonly pool: Pool, private readonly key: string) {}

  private mac(label: string, value: string) {
    return createHmac("sha256", this.key).update(label + ":" + value).digest("hex");
  }
  accountAlias(id: string | null) {
    return id ? "cuenta-" + this.mac("alias", id).slice(0, 8) : null;
  }
  chargeAlias(id: string | null) {
    return id ? "cobro-" + this.mac("charge", id).slice(0, 10) : null;
  }

  /** Runs fn in a read-only transaction: PostgreSQL itself refuses any INSERT, UPDATE or DELETE inside it. */
  async read<T>(fn: (client: PoolClient) => Promise<T>) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN TRANSACTION READ ONLY");
      await client.query("SET LOCAL statement_timeout = '3s'");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  // ---- Grants, sessions and the access log (the auditor's only writes) ----

  async createGrant(label: string, expiresAt: Date) {
    const secret = randomBytes(24).toString("base64url");
    const id = randomUUID();
    await this.pool.query(`INSERT INTO auditor_grants (id, label, secret_hash, expires_at) VALUES ($1, $2, $3, $4)`,
      [id, label, this.mac("auditor-grant", secret), expiresAt]);
    return { id, secret };
  }

  async listGrants() {
    const { rows } = await this.pool.query<{
      id: string; label: string; expires_at: Date; revoked_at: Date | null; created_at: Date;
      sessions: number; requests: number; last_seen_at: Date | null;
    }>(`SELECT g.id, g.label, g.expires_at, g.revoked_at, g.created_at,
        (SELECT count(*)::int FROM auditor_sessions s WHERE s.grant_id = g.id) AS sessions,
        (SELECT count(*)::int FROM auditor_access_log l WHERE l.grant_id = g.id) AS requests,
        (SELECT max(last_seen_at) FROM auditor_sessions s WHERE s.grant_id = g.id) AS last_seen_at
      FROM auditor_grants g ORDER BY g.created_at DESC LIMIT 100`);
    return rows.map((row) => ({
      id: row.id, label: row.label, expires_at: iso(row.expires_at), revoked_at: iso(row.revoked_at),
      created_at: iso(row.created_at), sessions: row.sessions, requests: row.requests, last_seen_at: iso(row.last_seen_at),
      active: !row.revoked_at && new Date(row.expires_at).getTime() > Date.now(),
    }));
  }

  /** Revokes the link and every session opened with it, at once. */
  async revokeGrant(id: string) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rowCount } = await client.query(
        `UPDATE auditor_grants SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
      await client.query(`UPDATE auditor_sessions SET revoked_at = now() WHERE grant_id = $1 AND revoked_at IS NULL`, [id]);
      await client.query("COMMIT");
      return Boolean(rowCount);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async grantLog(id: string, limit = 200) {
    const { rows } = await this.pool.query<{
      method: string; route: string; query: Record<string, string>; status: number; rows: number | null;
      ip_hash: string; created_at: Date;
    }>(`SELECT method, route, query, status, rows, ip_hash, created_at FROM auditor_access_log
      WHERE grant_id = $1 ORDER BY id DESC LIMIT $2`, [id, Math.min(Math.max(limit, 1), 500)]);
    return rows.map((row) => ({ ...row, created_at: iso(row.created_at) }));
  }

  /** Trades the link's secret for a session token (shown once). Null when the link is unknown, revoked or expired. */
  async exchange(secret: string) {
    const token = randomBytes(32).toString("base64url");
    const { rows: [row] } = await this.pool.query<{ id: string; grant_id: string; label: string; expires_at: Date }>(`
      WITH g AS (SELECT id, label, expires_at FROM auditor_grants
        WHERE secret_hash = $1 AND revoked_at IS NULL AND expires_at > now())
      INSERT INTO auditor_sessions (grant_id, token_hash, expires_at)
      SELECT g.id, $2, LEAST(now() + make_interval(hours => ${SESSION_HOURS}), g.expires_at) FROM g
      RETURNING id::text, grant_id, (SELECT label FROM g) AS label, expires_at`,
    [this.mac("auditor-grant", secret), this.mac("auditor-session", token)]);
    return row ? { token, sessionId: row.id, grantId: row.grant_id, label: row.label, expiresAt: iso(row.expires_at)! } : null;
  }

  /** The live session behind a token: the session and its link must both be unrevoked and unexpired. */
  async session(token: string) {
    const { rows: [row] } = await this.pool.query<{ id: string; grant_id: string; label: string; expires_at: Date }>(`
      SELECT s.id::text, s.grant_id, g.label, s.expires_at FROM auditor_sessions s JOIN auditor_grants g ON g.id = s.grant_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
        AND g.revoked_at IS NULL AND g.expires_at > now()`, [this.mac("auditor-session", token)]);
    if (!row) return null;
    void this.pool.query(`UPDATE auditor_sessions SET last_seen_at = now() WHERE id = $1`, [row.id]).catch(() => undefined);
    return { id: row.id, grantId: row.grant_id, label: row.label, expiresAt: iso(row.expires_at)! };
  }

  async logout(token: string) {
    await this.pool.query(`UPDATE auditor_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`,
      [this.mac("auditor-session", token)]);
  }

  logAccess(entry: { grantId?: string; sessionId?: string; method: string; route: string; query: Record<string, string>;
    status: number; rows?: number; ipHash: string }) {
    void this.pool.query(`INSERT INTO auditor_access_log (grant_id, session_id, method, route, query, status, rows, ip_hash)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      entry.grantId ?? null, entry.sessionId ?? null, entry.method.slice(0, 10), entry.route.slice(0, 120),
      JSON.stringify(entry.query), entry.status, entry.rows ?? null, entry.ipHash,
    ]).catch(() => undefined);
  }

  // ---- Read-only views ----

  private async accountIdFor(client: PoolClient, alias: string) {
    if (!/^cuenta-[0-9a-f]{8}$/.test(alias)) return "00000000-0000-0000-0000-000000000000";
    const { rows } = await client.query<{ id: string }>(`SELECT id FROM accounts`);
    return rows.find((row) => this.accountAlias(row.id) === alias)?.id ?? "00000000-0000-0000-0000-000000000000";
  }

  private async chargeIdFor(client: PoolClient, alias: string) {
    if (!/^cobro-[0-9a-f]{10}$/.test(alias)) return null;
    const { rows } = await client.query<{ id: string }>(`SELECT id FROM codi_charges`);
    return rows.find((row) => this.chargeAlias(row.id) === alias)?.id ?? null;
  }

  summary() {
    return this.read(async (client) => {
      const [charges, peyEvents, ledger, usage, since] = await Promise.all([
        client.query<{ status: string; kind: string; method: string; count: number; micros: string }>(`
          SELECT CASE WHEN status = 'PENDING' AND expires_at <= now() THEN 'EXPIRED' ELSE status END AS status,
            kind, method, count(*)::int AS count, COALESCE(sum(amount_micros), 0)::text AS micros
          FROM codi_charges GROUP BY 1, 2, 3`),
        client.query<{ direction: string; result: string; count: number }>(`
          SELECT direction, result, count(*)::int AS count FROM pey_events GROUP BY 1, 2`),
        client.query<{ type: string; count: number; micros: string }>(`
          SELECT type, count(*)::int AS count, COALESCE(sum(amount_micros), 0)::text AS micros FROM ledger_entries GROUP BY 1`),
        client.query<{ requests: number; prompt: string; completion: string; micros: string }>(`
          SELECT count(*)::int AS requests, COALESCE(sum(prompt_tokens), 0)::text AS prompt,
            COALESCE(sum(completion_tokens), 0)::text AS completion, COALESCE(sum(cost_mxn_micros), 0)::text AS micros
          FROM usage_logs`),
        client.query<{ since: Date | null; accounts: number }>(`
          SELECT (SELECT min(created_at) FROM pey_events) AS since, (SELECT count(*)::int FROM accounts) AS accounts`),
      ]);
      // Executed in parallel on one client: pg queues them, so they still share the read-only transaction.
      const paid = charges.rows.filter((row) => row.status === "PAID");
      const sum = (rows: { micros: string }[]) => money(rows.reduce((total, row) => total + BigInt(row.micros), 0n));
      return {
        generated_at: new Date().toISOString(),
        log_since: iso(since.rows[0]?.since),
        accounts: since.rows[0]?.accounts ?? 0,
        charges: charges.rows.map(({ micros, ...row }) => ({ ...row, amount_mxn: mxn(micros) })),
        paid_total_mxn: sum(paid),
        paid_count: paid.reduce((total, row) => total + row.count, 0),
        pey_events: peyEvents.rows,
        ledger: ledger.rows.map((row) => ({ type: row.type, count: row.count, amount_mxn: mxn(row.micros) })),
        usage: {
          requests: usage.rows[0]?.requests ?? 0,
          prompt_tokens: Number(usage.rows[0]?.prompt ?? 0),
          completion_tokens: Number(usage.rows[0]?.completion ?? 0),
          billed_mxn: mxn(usage.rows[0]?.micros ?? "0"),
        },
      };
    });
  }

  /** The payment chain: our charge, what pey answered, every webhook for it, and the ledger credit it produced. */
  payments(filters: AuditFilters, max = MAX_ROWS) {
    return this.read(async (client) => {
      const params: Params = [];
      const where: string[] = [];
      if (filters.status && CHARGE_STATUS.has(filters.status)) {
        if (filters.status === "EXPIRED") where.push(`(c.status = 'EXPIRED' OR (c.status = 'PENDING' AND c.expires_at <= now()))`);
        else if (filters.status === "PENDING") where.push(`c.status = 'PENDING' AND (c.expires_at IS NULL OR c.expires_at > now())`);
        else where.push(`c.status = ${param(params, filters.status)}`);
      }
      if (filters.method && METHODS.has(filters.method)) where.push(`c.method = ${param(params, filters.method)}`);
      if (filters.kind && KINDS.has(filters.kind)) where.push(`c.kind = ${param(params, filters.kind)}`);
      if (filters.from) where.push(`c.created_at >= ${param(params, filters.from)}`);
      if (filters.to) where.push(`c.created_at < ${param(params, filters.to)}`);
      if (filters.account) where.push(`c.account_id = ${param(params, await this.accountIdFor(client, filters.account))}`);
      if (filters.result && RESULTS.has(filters.result)) {
        where.push(`EXISTS (SELECT 1 FROM pey_events r WHERE r.charge_id = c.id AND r.result = ${param(params, filters.result)})`);
      }
      const limit = param(params, limitOf(filters, max));
      const offset = param(params, Math.max(filters.offset ?? 0, 0));
      const { rows } = await client.query<PaymentRow>(`${PAYMENT_SELECT}
        ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY c.created_at DESC, c.id LIMIT ${limit} OFFSET ${offset}`, params);
      return { items: rows.map((row) => this.payment(row)), limit: limitOf(filters, max), offset: filters.offset ?? 0 };
    });
  }

  /** One charge's full timeline, by its alias. */
  paymentDetail(alias: string) {
    return this.read(async (client) => {
      const id = await this.chargeIdFor(client, alias);
      if (!id) return null;
      const { rows: [row] } = await client.query<PaymentRow>(`${PAYMENT_SELECT} WHERE c.id = $1`, [id]);
      if (!row) return null;
      const [events, ledger, usage] = await Promise.all([
        client.query<EventRow>(`${EVENT_SELECT} WHERE e.charge_id = $1 ORDER BY e.id`, [id]),
        client.query<LedgerRow>(`${LEDGER_SELECT} WHERE l.metadata_json ? 'charge_id' AND l.metadata_json->>'charge_id' = $1
          ORDER BY l.id`, [id]),
        client.query<{ created_at: Date; model_id: string; cost_mxn_micros: string; tokens: number }>(`
          SELECT u.created_at, u.model_id, u.cost_mxn_micros::text, (u.prompt_tokens + u.completion_tokens) AS tokens
          FROM usage_logs u WHERE u.account_id = $1 AND u.created_at >= $2 ORDER BY u.created_at LIMIT 1`,
        [row.account_id, row.credited_at ?? row.paid_at ?? new Date(8.64e15)]),
      ]);
      const first = usage.rows[0];
      return {
        payment: this.payment(row),
        events: events.rows.map((event) => this.event(event)),
        ledger: ledger.rows.map((entry) => this.ledgerEntry(entry)),
        first_usage_after: first ? {
          at: iso(first.created_at), model: first.model_id, tokens: first.tokens, billed_mxn: mxn(first.cost_mxn_micros),
        } : null,
      };
    });
  }

  peyEvents(filters: AuditFilters, max = MAX_ROWS) {
    return this.read(async (client) => {
      const params: Params = [];
      const where: string[] = [];
      if (filters.direction === "outbound_create" || filters.direction === "inbound_webhook") {
        where.push(`e.direction = ${param(params, filters.direction)}`);
      }
      if (filters.result && RESULTS.has(filters.result)) where.push(`e.result = ${param(params, filters.result)}`);
      if (filters.from) where.push(`e.created_at >= ${param(params, filters.from)}`);
      if (filters.to) where.push(`e.created_at < ${param(params, filters.to)}`);
      const limit = param(params, limitOf(filters, max));
      const offset = param(params, Math.max(filters.offset ?? 0, 0));
      const { rows } = await client.query<EventRow>(`${EVENT_SELECT}
        ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY e.id DESC LIMIT ${limit} OFFSET ${offset}`, params);
      return { items: rows.map((row) => this.event(row)), limit: limitOf(filters, max), offset: filters.offset ?? 0 };
    });
  }

  ledger(filters: AuditFilters, max = MAX_ROWS) {
    return this.read(async (client) => {
      const params: Params = [];
      const where: string[] = [];
      if (filters.type && LEDGER_TYPES.has(filters.type)) where.push(`l.type = ${param(params, filters.type)}`);
      if (filters.account) where.push(`l.account_id = ${param(params, await this.accountIdFor(client, filters.account))}`);
      if (filters.from) where.push(`l.created_at >= ${param(params, filters.from)}`);
      if (filters.to) where.push(`l.created_at < ${param(params, filters.to)}`);
      const limit = param(params, limitOf(filters, max));
      const offset = param(params, Math.max(filters.offset ?? 0, 0));
      const { rows } = await client.query<LedgerRow>(`${LEDGER_SELECT}
        ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY l.id DESC LIMIT ${limit} OFFSET ${offset}`, params);
      return { items: rows.map((row) => this.ledgerEntry(row)), limit: limitOf(filters, max), offset: filters.offset ?? 0 };
    });
  }

  /** Checks anyone can re-run: the ledger adds up, nothing was rewritten, every credit has a paid charge. */
  integrity() {
    return this.read(async (client) => {
      const [balances, chain, negative, orphanTopups, unpaidCredits, trigger, events] = await Promise.all([
        client.query<{ accounts: number; mismatched: number }>(`
          SELECT count(*)::int AS accounts, count(*) FILTER (WHERE a.balance_micros <> COALESCE(s.total, 0))::int AS mismatched
          FROM accounts a LEFT JOIN (SELECT account_id, sum(amount_micros) AS total FROM ledger_entries GROUP BY 1) s
            ON s.account_id = a.id`),
        client.query<{ entries: number; broken: number }>(`
          SELECT count(*)::int AS entries, count(*) FILTER (WHERE previous IS NOT NULL
            AND balance_after_micros <> previous + amount_micros)::int AS broken
          FROM (SELECT amount_micros, balance_after_micros,
            lag(balance_after_micros) OVER (PARTITION BY account_id ORDER BY id) AS previous FROM ledger_entries) t`),
        client.query<{ count: number }>(`SELECT count(*)::int AS count FROM accounts WHERE balance_micros < 0`),
        client.query<{ count: number }>(`
          SELECT count(*)::int AS count FROM ledger_entries l WHERE l.type = 'TOPUP_CODI' AND NOT EXISTS (
            SELECT 1 FROM codi_charges c WHERE c.id::text = l.metadata_json->>'charge_id' AND c.status = 'PAID')`),
        client.query<{ count: number }>(`
          SELECT count(*)::int AS count FROM codi_charges c WHERE c.status = 'PAID' AND c.kind <> 'VOUCHER_FUND'
            AND NOT EXISTS (SELECT 1 FROM ledger_entries l WHERE l.metadata_json ? 'charge_id'
              AND l.metadata_json->>'charge_id' = c.id::text AND l.type = 'TOPUP_CODI')`),
        client.query<{ name: string; enabled: boolean }>(`
          SELECT tgname AS name, tgenabled <> 'D' AS enabled FROM pg_trigger
          WHERE tgname IN ('ledger_immutable', 'pey_events_immutable', 'auditor_access_log_immutable')`),
        client.query<{ credited: number; missing: number }>(`
          SELECT count(*)::int AS credited, count(*) FILTER (WHERE c.id IS NULL OR (c.kind <> 'VOUCHER_FUND' AND NOT EXISTS (
              SELECT 1 FROM ledger_entries l WHERE l.metadata_json ? 'charge_id'
                AND l.metadata_json->>'charge_id' = c.id::text AND l.type = 'TOPUP_CODI')))::int AS missing
          FROM pey_events e LEFT JOIN codi_charges c ON c.id = e.charge_id
          WHERE e.direction = 'inbound_webhook' AND e.result = 'credited'`),
      ]);
      const triggers = new Map(trigger.rows.map((row) => [row.name, row.enabled]));
      const check = (id: string, label: string, ok: boolean, detail: string) => ({ id, label, ok, detail });
      const b = balances.rows[0]!, c = chain.rows[0]!, e = events.rows[0]!;
      return {
        generated_at: new Date().toISOString(),
        checks: [
          check("balances", "Cada saldo es la suma de sus movimientos", b.mismatched === 0,
            `${b.accounts} cuentas, ${b.mismatched} con diferencia`),
          check("chain", "Cada movimiento parte del saldo anterior", c.broken === 0,
            `${c.entries} movimientos, ${c.broken} fuera de secuencia`),
          check("negative", "Ningún saldo es negativo", negative.rows[0]!.count === 0, `${negative.rows[0]!.count} cuentas`),
          check("topup_has_charge", "Cada recarga CoDi tiene su cobro pagado", orphanTopups.rows[0]!.count === 0,
            `${orphanTopups.rows[0]!.count} recargas sin cobro pagado`),
          check("paid_has_credit", "Cada cobro pagado abonó su saldo", unpaidCredits.rows[0]!.count === 0,
            `${unpaidCredits.rows[0]!.count} cobros pagados sin abono (los lotes de vouchers no abonan)`),
          check("ledger_append_only", "El ledger no admite cambios ni borrados", triggers.get("ledger_immutable") === true,
            triggers.get("ledger_immutable") ? "Disparador activo en la base" : "Disparador ausente o apagado"),
          check("log_append_only", "El registro de pey no admite cambios ni borrados", triggers.get("pey_events_immutable") === true,
            triggers.get("pey_events_immutable") ? "Disparador activo en la base" : "Disparador ausente o apagado"),
          check("webhook_matches_credit", "Cada webhook acreditado tiene su movimiento", e.missing === 0,
            `${e.credited} webhooks acreditados, ${e.missing} sin movimiento`),
        ],
      };
    });
  }

  private payment(row: PaymentRow) {
    const txFromKey = row.idempotency_key?.startsWith("pey:") ? row.idempotency_key.slice(4) : null;
    const expired = row.status === "PENDING" && row.expires_at !== null && new Date(row.expires_at).getTime() <= Date.now();
    const status = expired ? "EXPIRED" : row.status;
    const credited = row.ledger_id !== null;
    return {
      ref: this.chargeAlias(row.id),
      account: this.accountAlias(row.account_id),
      kind: row.kind,
      method: row.method,
      amount_mxn: mxn(row.amount_micros),
      status,
      created_at: iso(row.created_at),
      paid_at: iso(row.paid_at),
      pey_charge_id: row.pey_charge_id,
      pey_create: row.create_result ? {
        result: row.create_result, http_status: row.create_status, latency_ms: row.create_latency_ms,
      } : null,
      webhooks: row.webhooks,
      duplicate_webhooks: row.duplicates,
      first_webhook_id: row.first_webhook_id ?? row.ledger_delivery_id,
      first_webhook_at: iso(row.first_webhook_at),
      pey_transaction_id: row.webhook_transaction_id ?? txFromKey,
      credit: credited ? { amount_mxn: mxn(row.credited_micros), at: iso(row.credited_at) } : null,
      // Paid before the pey log existed: the ledger still holds the transaction and delivery ids.
      logged: row.create_result !== null || row.webhooks > 0,
      verdict: verdict(status, row.kind, credited, row.credited_micros === null || row.credited_micros === row.amount_micros),
    };
  }

  private event(row: EventRow) {
    return {
      id: Number(row.id),
      at: iso(row.created_at),
      direction: row.direction,
      result: row.result,
      payment: this.chargeAlias(row.charge_id),
      account: this.accountAlias(row.account_id),
      method: row.method,
      event_type: row.event_type,
      amount_mxn: mxn(row.amount_micros),
      http_status: row.http_status,
      latency_ms: row.latency_ms,
      pey_charge_id: row.pey_charge_id,
      pey_transaction_id: row.pey_transaction_id,
      webhook_id: row.webhook_id,
      webhook_timestamp: iso(row.webhook_timestamp),
      signature_valid: row.signature_valid,
      body_sha256: row.body_sha256,
      paid_at: iso(row.paid_at),
    };
  }

  private ledgerEntry(row: LedgerRow) {
    const kind = typeof row.kind === "string" && LEDGER_KINDS.has(row.kind) ? row.kind : null;
    const source = row.idempotency_key.split(":")[0] ?? "";
    return {
      id: Number(row.id),
      at: iso(row.created_at),
      account: this.accountAlias(row.account_id),
      type: row.type,
      kind,
      source: /^[a-z-]{1,20}$/.test(source) ? source : "otro",
      amount_mxn: mxn(row.amount_micros),
      balance_after_mxn: mxn(row.balance_after_micros),
      payment: this.chargeAlias(row.charge_id),
      pey_transaction_id: row.idempotency_key.startsWith("pey:") ? row.idempotency_key.slice(4) : null,
      has_reason: row.has_reason,
    };
  }
}

function verdict(status: string, kind: string, credited: boolean, sameAmount: boolean) {
  if (status !== "PAID") return status === "FAILED" ? "rechazado" : status === "CREATING" ? "creando" : "sin pagar";
  if (kind === "VOUCHER_FUND") return "pagado, financia vouchers";
  if (!credited) return "pagado sin abono";
  return sameAmount ? "completo" : "monto distinto";
}

type PaymentRow = {
  id: string; account_id: string; pey_charge_id: string | null; method: string; kind: string; amount_micros: string;
  status: string; created_at: Date; paid_at: Date | null; expires_at: Date | null;
  create_result: string | null; create_status: number | null; create_latency_ms: number | null;
  webhooks: number; duplicates: number; first_webhook_id: string | null; first_webhook_at: Date | null;
  webhook_transaction_id: string | null;
  ledger_id: string | null; credited_micros: string | null; credited_at: Date | null; idempotency_key: string | null;
  ledger_delivery_id: string | null;
};

// Only safe columns: no phone digest, supporter name or note, QR payload, payment URL or concept.
const PAYMENT_SELECT = `
  SELECT c.id, c.account_id, c.pey_charge_id, c.method, c.kind, c.amount_micros::text, c.status, c.created_at,
    c.paid_at, c.expires_at,
    o.result AS create_result, o.http_status AS create_status, o.latency_ms AS create_latency_ms,
    COALESCE(i.webhooks, 0) AS webhooks, COALESCE(i.duplicates, 0) AS duplicates, i.first_webhook_id, i.first_webhook_at,
    i.transaction_id AS webhook_transaction_id,
    l.id::text AS ledger_id, l.amount_micros::text AS credited_micros, l.created_at AS credited_at, l.idempotency_key,
    left(l.metadata_json->>'delivery_id', 128) AS ledger_delivery_id
  FROM codi_charges c
  LEFT JOIN LATERAL (SELECT result, http_status, latency_ms FROM pey_events e
    WHERE e.charge_id = c.id AND e.direction = 'outbound_create' ORDER BY e.id DESC LIMIT 1) o ON true
  LEFT JOIN LATERAL (SELECT count(*)::int AS webhooks, (count(*) FILTER (WHERE e.result = 'duplicate'))::int AS duplicates,
      (array_agg(e.webhook_id ORDER BY e.id))[1] AS first_webhook_id, min(e.created_at) AS first_webhook_at,
      (array_agg(e.pey_transaction_id ORDER BY e.id) FILTER (WHERE e.pey_transaction_id IS NOT NULL))[1] AS transaction_id
    FROM pey_events e WHERE e.charge_id = c.id AND e.direction = 'inbound_webhook') i ON true
  LEFT JOIN LATERAL (SELECT le.id, le.amount_micros, le.created_at, le.idempotency_key, le.metadata_json
    FROM ledger_entries le WHERE le.metadata_json ? 'charge_id' AND le.metadata_json->>'charge_id' = c.id::text
      AND le.type = 'TOPUP_CODI' ORDER BY le.id LIMIT 1) l ON true`;

type EventRow = {
  id: string; created_at: Date; direction: string; result: string; charge_id: string | null; account_id: string | null;
  method: string | null; event_type: string | null; amount_micros: string | null; http_status: number | null;
  latency_ms: number | null; pey_charge_id: string | null; pey_transaction_id: string | null; webhook_id: string | null;
  webhook_timestamp: Date | null; signature_valid: boolean | null; body_sha256: string | null; paid_at: Date | null;
};

const EVENT_SELECT = `
  SELECT e.id::text, e.created_at, e.direction, e.result, e.charge_id, c.account_id, e.method, e.event_type,
    e.amount_micros::text, e.http_status, e.latency_ms, e.pey_charge_id, e.pey_transaction_id, e.webhook_id,
    e.webhook_timestamp, e.signature_valid, e.body_sha256, e.paid_at
  FROM pey_events e LEFT JOIN codi_charges c ON c.id = e.charge_id`;

type LedgerRow = {
  id: string; created_at: Date; account_id: string; type: string; kind: unknown; amount_micros: string;
  balance_after_micros: string; idempotency_key: string; charge_id: string | null; has_reason: boolean;
};

const LEDGER_SELECT = `
  SELECT l.id::text, l.created_at, l.account_id, l.type, l.metadata_json->>'kind' AS kind, l.amount_micros::text,
    l.balance_after_micros::text, l.idempotency_key,
    CASE WHEN l.metadata_json->>'charge_id' ~ '^[0-9a-f-]{36}$' THEN l.metadata_json->>'charge_id' END AS charge_id,
    COALESCE(l.metadata_json->>'reason', '') <> '' AS has_reason
  FROM ledger_entries l`;

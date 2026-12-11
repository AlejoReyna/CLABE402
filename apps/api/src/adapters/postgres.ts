import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { chargeSchema } from "@refillmx/shared";
import type { Account, Charge, DomainEvent, FundDetails, RoutingMode, ThreadInput, Usage, UsageStats } from "@refillmx/shared";
import { estimatedCardSavings, money } from "../domain/money.js";
import type { AdminStore, ChargeStore, GiftIssueResult, GiftVoucherIssueResult, GiftVoucherLedger, VoucherRedeemResult, VoucherResetResult, GiftLedger, PaymentLedger, PaymentProvider, UsageLedger } from "../ports/services.js";
import { adjustedBalance } from "../domain/admin.js";
import type {
  AdminAccount, AdminCharge, AdminLedgerEntry, AdminListResult, AdminVoucher, AdjustResult,
  CreateAccountInput, UpdateAccountInput, UpdateVoucherInput,
} from "../domain/admin.js";
import { decimal } from "../domain/money.js";

type Db = ReturnType<typeof drizzle>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type AccountRow = { id: string; handle: string; balance_micros: string; low_balance_micros: string; routing_mode: RoutingMode };
type ChargeRow = {
  id: string; account_id: string; pey_charge_id: string | null; amount_micros: string;
  method: Charge["method"]; status: Charge["status"]; concept: string; reference: string;
  kind: "SELF_TOPUP" | "FUND_MY_TOKENS" | "VOUCHER_FUND"; supporter_name: string | null; supporter_note: string | null;
  qr_payload: string | null; payment_url: string | null; expires_at: string | null;
};
type LedgerRow = {
  type: Account["recent"][number]["type"]; amount_micros: string;
  balance_after_micros: string; created_at: string;
};

function hash(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

function toCharge(row: ChargeRow) {
  return chargeSchema.parse({
    id: row.id,
    method: row.method,
    amount_mxn: money(BigInt(row.amount_micros)),
    status: row.status === "PENDING" && row.expires_at && Date.parse(row.expires_at) <= Date.now()
      ? "EXPIRED" : row.status,
    qr_payload: row.qr_payload,
    payment_url: row.payment_url,
    expires_at: row.expires_at ? new Date(row.expires_at).toISOString() : null,
  });
}

async function lock(tx: Tx, account: string) {
  const { rows: [row] } = await tx.execute<AccountRow>(sql`SELECT * FROM accounts WHERE id = ${account} FOR UPDATE`);
  if (!row) throw new Error("Account missing");
  return row;
}

async function event(tx: Tx, account: string, payload: DomainEvent) {
  await tx.execute(sql`INSERT INTO account_events (account_id, payload) VALUES (${account}, ${JSON.stringify(payload)}::jsonb)`);
}

async function codiTotals(tx: Tx, account: string) {
  const { rows: [row] } = await tx.execute<{ total: string }>(sql`
    SELECT COALESCE(sum(amount_micros), 0) AS total FROM ledger_entries
    WHERE account_id = ${account} AND type = 'TOPUP_CODI'`);
  const total = BigInt(row?.total ?? 0);
  return { confirmed_topups_mxn: money(total), estimated_savings_mxn: money(estimatedCardSavings(total)) };
}

async function usageStats(tx: Tx, account: string): Promise<UsageStats> {
  const { rows } = await tx.execute<{
    model_id: string; prompt_tokens: number; completion_tokens: number; cost_mxn_micros: string; created_at: string;
  }>(sql`
    SELECT model_id, prompt_tokens, completion_tokens, cost_mxn_micros, created_at FROM usage_logs
    WHERE account_id = ${account} AND http_status = 200 ORDER BY created_at DESC, id DESC LIMIT 20`);
  const total = rows.reduce((sum, row) => sum + BigInt(row.cost_mxn_micros), 0n);
  const last = rows[0];
  return {
    samples: rows.length,
    avg_cost_mxn: money(rows.length ? total / BigInt(rows.length) : 0n),
    last: last ? {
      model: last.model_id, prompt_tokens: Number(last.prompt_tokens), completion_tokens: Number(last.completion_tokens),
      cost_mxn: money(BigInt(last.cost_mxn_micros)), created_at: new Date(last.created_at).toISOString(),
    } : null,
  };
}

async function outstanding(tx: Tx, account: string) {
  const { rows: [row] } = await tx.execute<{ reserved: string }>(sql`
    SELECT COALESCE(sum(amount_micros), 0) AS reserved FROM reservations
    WHERE account_id = ${account} AND expires_at > now()`);
  return BigInt(row?.reserved ?? 0);
}

type AdminAccountRow = {
  id: string; handle: string; display_name: string | null; email: string | null;
  balance_micros: string; low_balance_micros: string; routing_mode: string; status: string;
  created_at: string; key_prefix: string | null;
};
type AdminVoucherRow = {
  code_hash: string; campaign: string; amount_micros: string; max_redemptions: number;
  redemptions: number; status: string; expires_at: string; created_at: string;
  charge_id: string | null; gift_id: string | null;
};

function toAdminAccount(row: AdminAccountRow): AdminAccount {
  return {
    id: row.id, handle: row.handle, name: row.display_name, email: row.email,
    balance_micros: row.balance_micros, balance_mxn: money(BigInt(row.balance_micros)),
    low_balance_threshold_mxn: money(BigInt(row.low_balance_micros)),
    routing_mode: row.routing_mode, status: row.status, key_prefix: row.key_prefix,
    created_at: new Date(row.created_at).toISOString(),
  };
}

function toAdminVoucher(row: AdminVoucherRow): AdminVoucher {
  return {
    id: row.code_hash, code_hash: row.code_hash, campaign: row.campaign,
    amount_micros: row.amount_micros, amount_mxn: money(BigInt(row.amount_micros)),
    max_redemptions: Number(row.max_redemptions), redemptions: Number(row.redemptions),
    status: row.status, expires_at: new Date(row.expires_at).toISOString(),
    created_at: new Date(row.created_at).toISOString(), charge_id: row.charge_id, gift_id: row.gift_id,
  };
}

export class PostgresStore implements UsageLedger, ChargeStore, PaymentLedger, GiftLedger, GiftVoucherLedger, AdminStore {
  readonly db: Db;
  readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
    this.pool.on("error", () => console.error("Conexión de PostgreSQL interrumpida"));
    this.db = drizzle(this.pool);
  }

  async health() {
    await this.db.execute(sql`SELECT 1 FROM schema_migrations WHERE name = '004_thread_usage.sql'`)
      .then(({ rowCount }) => { if (!rowCount) throw new Error("Missing migration"); });
  }

  async createSession() {
    const id = randomUUID();
    const key = "sk-refill-" + randomBytes(32).toString("base64url");
    const handle = "dev-" + randomBytes(8).toString("hex");
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO accounts (id, handle) VALUES (${id}, ${handle})`);
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix)
        VALUES (${hash(key)}, ${id}, ${key.slice(0, 15)})`);
    });
    return { api_key: key, handle };
  }

  async accountForHandle(handle: string) {
    const { rows: [row] } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM accounts WHERE handle = ${handle}`);
    return row?.id;
  }

  async authenticate(key: string) {
    const { rows: [row] } = await this.db.execute<{ account_id: string }>(sql`
      SELECT account_id FROM api_keys k JOIN accounts a ON a.id = k.account_id
      WHERE k.key_hash = ${hash(key)} AND k.revoked_at IS NULL AND a.status <> 'paused'`);
    return row?.account_id;
  }

  async rate(scope: string, maximum: number, seconds = 60) {
    const bucket = Math.floor(Date.now() / 1000 / seconds);
    const { rows: [row] } = await this.db.execute<{ hits: number }>(sql`
      INSERT INTO rate_limits (scope, bucket, hits) VALUES (${scope}, ${bucket}, 1)
      ON CONFLICT (scope, bucket) DO UPDATE SET hits = rate_limits.hits + 1
      WHERE rate_limits.hits < ${maximum}
      RETURNING hits`);
    return Boolean(row);
  }

  /** Balance minus live reservations, in micro-pesos. Read-only: no row lock. */
  async spendableMicros(account: string) {
    const { rows: [row] } = await this.db.execute<{ spendable: string }>(sql`
      SELECT a.balance_micros - COALESCE((SELECT sum(r.amount_micros) FROM reservations r
        WHERE r.account_id = a.id AND r.expires_at > now()), 0) AS spendable
      FROM accounts a WHERE a.id = ${account}`);
    return BigInt(row?.spendable ?? 0);
  }

  /** True when the account was created by redeeming a voucher of one of these campaigns. */
  async redeemedCampaign(account: string, campaigns: readonly string[]) {
    if (!campaigns.length) return false;
    const { rows: [row] } = await this.db.execute<{ found: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM voucher_redemptions r JOIN vouchers v ON v.code_hash = r.code_hash
        WHERE r.account_id = ${account} AND v.campaign IN (${sql.join(campaigns.map((c) => sql`${c}`), sql`, `)})) AS found`);
    return Boolean(row?.found);
  }

  async routingMode(account: string) {
    const { rows: [row] } = await this.db.execute<Pick<AccountRow, "routing_mode">>(sql`
      SELECT routing_mode FROM accounts WHERE id = ${account}`);
    return row?.routing_mode ?? "manual";
  }

  /** Today's spend per model, with "today" counted in Mexico City time (what the chat's balance panel shows). */
  async usageToday(account: string) {
    const { rows } = await this.db.execute<{
      model_id: string; requests: string; prompt_tokens: string; completion_tokens: string; cost: string;
    }>(sql`
      SELECT model_id, count(*) AS requests, COALESCE(sum(prompt_tokens), 0) AS prompt_tokens,
        COALESCE(sum(completion_tokens), 0) AS completion_tokens, COALESCE(sum(cost_mxn_micros), 0) AS cost
      FROM usage_logs
      WHERE account_id = ${account} AND http_status = 200
        AND created_at >= (date_trunc('day', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City')
      GROUP BY model_id ORDER BY sum(cost_mxn_micros) DESC`);
    const total = rows.reduce((sum, row) => sum + BigInt(row.cost), 0n);
    return {
      total_mxn: money(total),
      models: rows.map((row) => ({
        model: row.model_id, requests: Number(row.requests), prompt_tokens: Number(row.prompt_tokens),
        completion_tokens: Number(row.completion_tokens), cost_mxn: money(BigInt(row.cost)),
      })),
    };
  }

  async updateRouting(account: string, mode: RoutingMode) {
    await this.db.execute(sql`UPDATE accounts SET routing_mode = ${mode} WHERE id = ${account}`);
  }

  async snapshot(account: string): Promise<Account> {
    return this.db.transaction(async (tx) => {
      const row = await lock(tx, account);
      const { rows: ledger } = await tx.execute<LedgerRow>(sql`
        SELECT * FROM ledger_entries WHERE account_id = ${account} ORDER BY id DESC LIMIT 8`);
      const { rows: [charge] } = await tx.execute<ChargeRow>(sql`
        SELECT * FROM codi_charges WHERE account_id = ${account} AND status = 'PENDING' AND kind = 'SELF_TOPUP'
          AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC LIMIT 1`);
      const { rows: [last] } = await tx.execute<{ cursor: string }>(sql`
        SELECT COALESCE(max(id), 0) AS cursor FROM account_events WHERE account_id = ${account}`);
      return {
        handle: row.handle,
        routing_mode: row.routing_mode,
        codi: await codiTotals(tx, account),
        usage_stats: await usageStats(tx, account),
        balance_mxn: money(BigInt(row.balance_micros)),
        low_balance_threshold_mxn: money(BigInt(row.low_balance_micros)),
        recent: ledger.map((v) => ({
          type: v.type, amount_mxn: money(BigInt(v.amount_micros)),
          balance_after_mxn: money(BigInt(v.balance_after_micros)), created_at: new Date(v.created_at).toISOString(),
        })),
        pending_charge: charge ? toCharge(charge) : null,
        event_cursor: last?.cursor ?? "0",
      };
    });
  }

  async events(account: string, cursor: string) {
    const { rows } = await this.db.execute<{ id: string; payload: DomainEvent }>(sql`
      SELECT id, payload FROM account_events WHERE account_id = ${account} AND id > ${cursor}::bigint
      ORDER BY id LIMIT 100`);
    return rows;
  }

  async emit(account: string, payload: DomainEvent) {
    await this.db.transaction(async (tx) => {
      await lock(tx, account);
      await event(tx, account, payload);
    });
  }

  async notify(account: string, input: ThreadInput) {
    return this.db.transaction(async (tx) => {
      const row = await lock(tx, account);
      const { session_id: sessionId, started_at: startedAt } = input;
      const { rows: [usage] } = sessionId || startedAt
        ? await tx.execute<{ cost: string }>(sql`
            SELECT COALESCE(sum(cost_mxn_micros), 0) AS cost FROM usage_logs
            WHERE account_id = ${account} AND http_status = 200
            ${sessionId ? sql`AND session_id = ${sessionId}` : sql``}
            ${startedAt ? sql`AND created_at >= ${startedAt}::timestamptz` : sql``}`)
        : await tx.execute<{ cost: string }>(sql`
            SELECT cost_mxn_micros AS cost FROM usage_logs
            WHERE account_id = ${account} AND http_status = 200 AND created_at >= now() - interval '30 minutes'
            ORDER BY created_at DESC, id DESC LIMIT 1`);
      const cost = money(BigInt(usage?.cost ?? 0));
      await event(tx, account, {
        type: "THREAD_DONE", title: input.title, balance_mxn: money(BigInt(row.balance_micros)), cost_mxn: cost,
      });
      return cost;
    });
  }

  async reserve(id: string, account: string, estimate: bigint, model?: string) {
    return this.db.transaction(async (tx) => {
      const row = await lock(tx, account);
      const balance = BigInt(row.balance_micros);
      await tx.execute(sql`DELETE FROM reservations WHERE account_id = ${account} AND expires_at <= now()`);
      if (balance - await outstanding(tx, account) < estimate) return balance;
      await tx.execute(sql`INSERT INTO reservations (id, account_id, amount_micros, expires_at)
        VALUES (${id}, ${account}, ${estimate}, now() + interval '5 minutes')`);
      await event(tx, account, { type: "WORKING", request_id: id, model, reserved_mxn: money(estimate) });
      return null;
    });
  }

  async settle(id: string, account: string, model: string, usage: Usage, mxn: bigint, usd: bigint, sessionId?: string) {
    const deficit = await this.db.transaction(async (tx) => {
      const row = await lock(tx, account);
      const { rowCount } = await tx.execute(sql`DELETE FROM reservations
        WHERE id = ${id} AND account_id = ${account} AND expires_at > now()`);
      if (!rowCount) throw new Error("Usage reservation missing");
      const balance = BigInt(row.balance_micros);
      const unreserved = balance - await outstanding(tx, account);
      const available = unreserved > 0n ? unreserved : 0n;
      const debit = mxn > available ? available : mxn;
      const deficit = mxn - debit;
      const after = balance - debit;
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account}, 'USAGE_LLM', ${-debit}, 'USAGE_REVENUE', ${after}, ${"usage:" + id},
          ${JSON.stringify({
            model, prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens,
            ...(deficit > 0n ? { deficit_micro_mxn: deficit.toString() } : {}),
          })}::jsonb)`);
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${after} WHERE id = ${account}`);
      await tx.execute(sql`INSERT INTO usage_logs
        (id, account_id, model_id, prompt_tokens, completion_tokens, cost_usd_micros, cost_mxn_micros, http_status, session_id)
        VALUES (${id}, ${account}, ${model}, ${usage.prompt_tokens}, ${usage.completion_tokens}, ${usd}, ${debit}, 200, ${sessionId ?? null})`);
      const balanceEvent = { balance_mxn: money(after) };
      await event(tx, account, {
        type: "THREAD_DONE", request_id: id, cost_mxn: money(debit), ...balanceEvent,
        model, prompt_tokens: usage.prompt_tokens, completion_tokens: usage.completion_tokens,
      });
      if (after < BigInt(row.low_balance_micros)) await event(tx, account, { type: "BALANCE_LOW", ...balanceEvent });
      return deficit;
    });
    if (deficit > 0n) console.warn({
      event: "usage_credit_deficit", request_id: id, model, deficit_micro_mxn: deficit.toString(),
    });
  }

  async release(id: string, account: string) {
    await this.db.transaction(async (tx) => {
      const row = await lock(tx, account);
      const { rowCount } = await tx.execute(sql`DELETE FROM reservations WHERE id = ${id} AND account_id = ${account}`);
      if (rowCount) await event(tx, account, {
        type: "THREAD_FAILED", request_id: id, balance_mxn: money(BigInt(row.balance_micros)),
      });
    });
  }

  async prepare(account: string, amount: bigint, method: Charge["method"], phoneDigest?: string, fund?: FundDetails,
    voucherFund = false) {
    return this.db.transaction(async (tx) => {
      await lock(tx, account);
      const kind = voucherFund ? "VOUCHER_FUND" : fund ? "FUND_MY_TOKENS" : "SELF_TOPUP";
      const existing = fund || voucherFund ? undefined : (await tx.execute<ChargeRow>(sql`
        SELECT * FROM codi_charges WHERE account_id = ${account} AND method = ${method}
          AND kind = 'SELF_TOPUP'
          AND amount_micros = ${amount} AND phone_digest IS NOT DISTINCT FROM ${phoneDigest ?? null}
          AND status IN ('CREATING', 'PENDING')
          AND (expires_at > now() OR (expires_at IS NULL AND
            (status = 'PENDING' OR created_at > now() - interval '30 seconds')))
        ORDER BY created_at DESC LIMIT 1`)).rows[0];
      if (existing) return {
        charge: toCharge(existing), concept: existing.concept, reference: existing.reference, created: false,
      };
      const id = randomUUID();
      const concept = "Clabe402 " + id.replaceAll("-", "").slice(0, 24);
      const reference = String(randomInt(1, 10_000_000));
      const expires = new Date(Date.now() + 360_000);
      const { rows: [row] } = await tx.execute<ChargeRow>(sql`
        INSERT INTO codi_charges (id, account_id, amount_micros, method, status, concept, reference, phone_digest, expires_at,
          kind, supporter_name, supporter_note)
        VALUES (${id}, ${account}, ${amount}, ${method}, 'CREATING', ${concept}, ${reference},
          ${phoneDigest ?? null}, ${expires.toISOString()}::timestamptz,
          ${kind}, ${fund?.supporter_name || null}, ${fund?.supporter_note || null}) RETURNING *`);
      if (!row) throw new Error("Charge was not saved");
      return { charge: toCharge(row), concept, reference, created: true };
    });
  }

  async getCharge(id: string) {
    const { rows: [row] } = await this.db.execute<ChargeRow>(sql`SELECT * FROM codi_charges WHERE id = ${id}`);
    return row ? toCharge(row) : null;
  }

  async publicCharge(id: string) {
    const { rows: [row] } = await this.db.execute<ChargeRow>(sql`
      SELECT * FROM codi_charges WHERE id = ${id} AND (method = 'link' OR kind = 'FUND_MY_TOKENS')
        AND status IN ('CREATING', 'PENDING', 'PAID', 'FAILED', 'EXPIRED')`);
    return row ? toCharge(row) : null;
  }

  async completeCharge(charge: Charge, provider: Awaited<ReturnType<PaymentProvider["create"]>>) {
    const { rows: [row] } = await this.db.execute<ChargeRow>(sql`
      UPDATE codi_charges SET pey_charge_id = ${provider.providerId}, qr_payload = ${provider.qrPayload ?? null},
        payment_url = ${provider.paymentUrl ?? null}, status = CASE WHEN status = 'PAID' THEN status ELSE 'PENDING' END
      WHERE id = ${charge.id} AND (pey_charge_id IS NULL OR pey_charge_id = ${provider.providerId}) RETURNING *`);
    if (!row) throw new Error("Charge provider ID does not match");
    return toCharge(row);
  }

  async markChargeFailed(id: string) {
    await this.db.execute(sql`UPDATE codi_charges SET status = 'FAILED' WHERE id = ${id} AND status = 'CREATING'`);
  }

  async applyPayment(payment: Parameters<PaymentLedger["applyPayment"]>[0]) {
    return this.db.transaction(async (tx) => {
      const match = sql`(method = ${payment.method} OR (method = 'link' AND ${payment.method} = 'qr')) AND
        (pey_charge_id = ${payment.providerId} OR (pey_charge_id IS NULL AND
          (id = ${payment.chargeId ?? null}::uuid OR
          (concept = ${payment.concept ?? null} AND reference = ${payment.reference ?? null}))))`;
      const { rows: [candidate] } = await tx.execute<ChargeRow>(sql`
        SELECT * FROM codi_charges WHERE ${match} ORDER BY pey_charge_id IS NULL LIMIT 1`);
      if (!candidate) return "unmatched";
      const account = await lock(tx, candidate.account_id);
      const { rows: [charge] } = await tx.execute<ChargeRow>(sql`
        SELECT * FROM codi_charges WHERE id = ${candidate.id} AND ${match} FOR UPDATE`);
      if (!charge) return "unmatched";
      if (BigInt(charge.amount_micros) !== payment.amount) return "mismatch";
      if (payment.method === "push" && charge.concept !== payment.concept && payment.concept !== undefined) return "mismatch";
      if (charge.kind === "FUND_MY_TOKENS" && charge.status === "PAID") return "duplicate";
      if (charge.kind === "VOUCHER_FUND") {
        // Pays for a batch of vouchers: nothing is credited to the payer. The vouchers become redeemable
        // because their charge is PAID. The row lock above makes a replayed webhook a no-op.
        if (charge.status === "PAID") return "duplicate";
        await tx.execute(sql`UPDATE codi_charges SET status = 'PAID', paid_at = ${payment.paidAt.toISOString()}::timestamptz,
          pey_charge_id = COALESCE(pey_charge_id, ${payment.providerId}) WHERE id = ${charge.id}`);
        return "credited";
      }
      const balance = BigInt(account.balance_micros) + payment.amount;
      const { rowCount } = await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account.id}, 'TOPUP_CODI', ${payment.amount}, 'CODI_CLEARING', ${balance},
          ${"pey:" + payment.transactionId},
          ${JSON.stringify({ charge_id: charge.id, delivery_id: payment.deliveryId })}::jsonb)
        ON CONFLICT (idempotency_key) DO NOTHING`);
      if (!rowCount) return "duplicate";
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${balance} WHERE id = ${account.id}`);
      await tx.execute(sql`UPDATE codi_charges SET status = 'PAID', paid_at = COALESCE(paid_at, ${payment.paidAt.toISOString()}::timestamptz),
        pey_charge_id = COALESCE(pey_charge_id, ${payment.providerId}) WHERE id = ${charge.id}`);
      const credit = {
        charge_id: charge.id, balance_mxn: money(balance), amount_mxn: money(payment.amount),
        codi: await codiTotals(tx, account.id),
      };
      await event(tx, account.id, charge.kind === "FUND_MY_TOKENS"
        ? { type: "GIFT_RECEIVED", ...credit, supporter_name: charge.supporter_name ?? undefined,
          supporter_note: charge.supporter_note ?? undefined }
        : { type: "CHARGE_PAID", ...credit });
      return "credited";
    });
  }

  /** The account that owns voucher-funding charges. It never receives a balance. */
  async voucherPayerAccount() {
    await this.db.execute(sql`INSERT INTO accounts (id, handle) VALUES (${randomUUID()}, 'voucher-payer')
      ON CONFLICT (handle) DO NOTHING`);
    const { rows: [row] } = await this.db.execute<{ id: string }>(sql`SELECT id FROM accounts WHERE handle = 'voucher-payer'`);
    if (!row) throw new Error("Voucher payer account missing");
    return row.id;
  }

  /** Stores new voucher codes (hashed). Returns how many were inserted. */
  async createVouchers(input: {
    codes: string[]; campaign: string; amount: bigint; maxRedemptions: number; expiresAt: Date;
    /** Paid vouchers: redeemable only once this CoDi charge is PAID. Omit for free trial vouchers. */
    chargeId?: string;
  }) {
    let inserted = 0;
    await this.db.transaction(async (tx) => {
      for (const code of input.codes) {
        const { rowCount } = await tx.execute(sql`INSERT INTO vouchers
          (code_hash, campaign, amount_micros, max_redemptions, expires_at, charge_id)
          VALUES (${hash(code)}, ${input.campaign}, ${input.amount}, ${input.maxRedemptions}, ${input.expiresAt.toISOString()}::timestamptz,
            ${input.chargeId ?? null})
          ON CONFLICT DO NOTHING`);
        inserted += rowCount ?? 0;
      }
    });
    return inserted;
  }

  /**
   * Redeems a voucher into a brand-new account with its own API key.
   * Limits: the code's own max_redemptions, one redemption per code per network,
   * and at most perIpDaily redemptions per network in 24 h.
   */
  async redeemVoucher(code: string, ipHash: string, perIpDaily: number): Promise<VoucherRedeemResult> {
    const codeHash = hash(code);
    return this.db.transaction(async (tx) => {
      const { rows: [voucher] } = await tx.execute<{
        campaign: string; amount_micros: string; max_redemptions: number; redemptions: number; expired: boolean;
        charge_id: string | null; charge_status: string | null; status: string;
      }>(sql`SELECT v.campaign, v.amount_micros, v.max_redemptions, v.redemptions, v.expires_at <= now() AS expired,
          v.charge_id, c.status AS charge_status, v.status
        FROM vouchers v LEFT JOIN codi_charges c ON c.id = v.charge_id
        WHERE v.code_hash = ${codeHash} FOR UPDATE OF v`);
      if (!voucher) return { ok: false, reason: "not_found" };
      if (voucher.status === "paused") return { ok: false, reason: "paused" };
      if (voucher.expired) return { ok: false, reason: "expired" };
      if (voucher.charge_id && voucher.charge_status !== "PAID") return { ok: false, reason: "pending_payment" };
      if (voucher.redemptions >= voucher.max_redemptions) return { ok: false, reason: "exhausted" };
      // Serialize redemptions from the same network so the daily cap cannot be raced.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"voucher-ip:" + ipHash}))`);
      const { rows: [seen] } = await tx.execute<{ same_code: boolean; today: string }>(sql`
        SELECT bool_or(code_hash = ${codeHash}) AS same_code, count(*) AS today FROM voucher_redemptions
        WHERE ip_hash = ${ipHash} AND (code_hash = ${codeHash} OR created_at > now() - interval '1 day')`);
      if (seen?.same_code) return { ok: false, reason: "already_redeemed" };
      if (Number(seen?.today ?? 0) >= perIpDaily) return { ok: false, reason: "ip_limit" };

      const id = randomUUID();
      const key = "sk-refill-" + randomBytes(32).toString("base64url");
      const handle = "guest-" + randomBytes(6).toString("hex");
      const amount = BigInt(voucher.amount_micros);
      await tx.execute(sql`INSERT INTO accounts (id, handle, balance_micros) VALUES (${id}, ${handle}, ${amount})`);
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix)
        VALUES (${hash(key)}, ${id}, ${key.slice(0, 15)})`);
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${id}, 'ADJUSTMENT', ${amount}, 'ADJUSTMENTS', ${amount}, ${"voucher:" + id},
          ${JSON.stringify({ kind: "VOUCHER_REDEEMED", campaign: voucher.campaign })}::jsonb)`);
      await tx.execute(sql`UPDATE vouchers SET redemptions = redemptions + 1 WHERE code_hash = ${codeHash}`);
      await tx.execute(sql`INSERT INTO voucher_redemptions (code_hash, account_id, ip_hash)
        VALUES (${codeHash}, ${id}, ${ipHash})`);
      return { ok: true, api_key: key, handle, balance: amount };
    });
  }

  /**
   * Turns balance into a gift voucher. The amount leaves the sender's balance now; the voucher row stores
   * only the code's hash. Reports a collision so the caller can draw a new code.
   */
  async issueGiftVoucher(account: string, input: {
    giftId: string; code: string; amount: bigint; recipientEmail: string;
    note?: string; senderName?: string; expiresAt: Date;
  }): Promise<GiftVoucherIssueResult> {
    return this.db.transaction(async (tx) => {
      const sender = await lock(tx, account);
      await tx.execute(sql`DELETE FROM reservations WHERE account_id = ${account} AND expires_at <= now()`);
      const balance = BigInt(sender.balance_micros);
      if (balance - await outstanding(tx, account) < input.amount) {
        return { ok: false, reason: "insufficient_balance", balance };
      }
      const { rowCount } = await tx.execute(sql`INSERT INTO vouchers
        (code_hash, campaign, amount_micros, max_redemptions, expires_at, gift_id, sender_account_id, sender_name,
          note, recipient_email)
        VALUES (${hash(input.code)}, 'gift', ${input.amount}, 1, ${input.expiresAt.toISOString()}::timestamptz,
          ${input.giftId}, ${account}, ${input.senderName || null}, ${input.note || null}, ${input.recipientEmail})
        ON CONFLICT DO NOTHING`);
      if (!rowCount) return { ok: false, reason: "code_collision" };
      const after = balance - input.amount;
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account}, 'ADJUSTMENT', ${-input.amount}, 'ADJUSTMENTS', ${after}, ${"giftv:out:" + input.giftId},
          ${JSON.stringify({ kind: "GIFT_VOUCHER_SENT", gift_id: input.giftId, note: input.note || null })}::jsonb)`);
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${after} WHERE id = ${account}`);
      if (after < BigInt(sender.low_balance_micros)) {
        await event(tx, account, { type: "BALANCE_LOW", balance_mxn: money(after) });
      }
      return { ok: true, senderHandle: sender.handle, balance: after };
    });
  }

  /**
   * Gives the money of expired, never-redeemed gift vouchers back to their senders. Safe to run often and
   * from several processes: each voucher is refunded once (row lock + the ledger idempotency key).
   */
  async refundExpiredGiftVouchers(limit = 100) {
    const { rows } = await this.db.execute<{ code_hash: string }>(sql`
      SELECT code_hash FROM vouchers
      WHERE gift_id IS NOT NULL AND refunded_at IS NULL AND redemptions = 0 AND expires_at <= now()
      ORDER BY expires_at LIMIT ${limit}`);
    let refunded = 0;
    for (const { code_hash: codeHash } of rows) {
      refunded += await this.db.transaction(async (tx) => {
        const { rows: [voucher] } = await tx.execute<{
          gift_id: string; sender_account_id: string; amount_micros: string; redemptions: number;
          refunded_at: string | null; expired: boolean;
        }>(sql`SELECT gift_id, sender_account_id, amount_micros, redemptions, refunded_at, expires_at <= now() AS expired
          FROM vouchers WHERE code_hash = ${codeHash} FOR UPDATE`);
        if (!voucher || voucher.refunded_at || voucher.redemptions > 0 || !voucher.expired) return 0;
        const sender = await lock(tx, voucher.sender_account_id);
        const amount = BigInt(voucher.amount_micros);
        const after = BigInt(sender.balance_micros) + amount;
        const { rowCount } = await tx.execute(sql`INSERT INTO ledger_entries
          (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
          VALUES (${sender.id}, 'ADJUSTMENT', ${amount}, 'ADJUSTMENTS', ${after}, ${"giftv:refund:" + voucher.gift_id},
            ${JSON.stringify({ kind: "GIFT_VOUCHER_REFUNDED", gift_id: voucher.gift_id })}::jsonb)
          ON CONFLICT (idempotency_key) DO NOTHING`);
        if (rowCount) await tx.execute(sql`UPDATE accounts SET balance_micros = ${after} WHERE id = ${sender.id}`);
        await tx.execute(sql`UPDATE vouchers SET refunded_at = now() WHERE code_hash = ${codeHash}`);
        return rowCount ? 1 : 0;
      });
    }
    return refunded;
  }

  async issueGiftFromBalance(account: string, input: {
    giftId: string;
    amount: bigint;
    recipientEmail: string;
    recipientHandle?: string;
    note?: string;
  }): Promise<GiftIssueResult> {
    return this.db.transaction(async (tx) => {
      let recipientId: string | undefined;
      if (input.recipientHandle) {
        const { rows: [found] } = await tx.execute<{ id: string }>(sql`
          SELECT id FROM accounts WHERE handle = ${input.recipientHandle}`);
        if (!found) return { ok: false, reason: "handle_not_found" };
        if (found.id === account) return { ok: false, reason: "self_gift" };
        recipientId = found.id;
      }

      // Lock accounts in deterministic UUID order to avoid deadlocks under concurrent gifts.
      let sender: AccountRow;
      let recipient: AccountRow | undefined;
      if (recipientId && recipientId < account) {
        recipient = await lock(tx, recipientId);
        sender = await lock(tx, account);
      } else {
        sender = await lock(tx, account);
        if (recipientId) recipient = await lock(tx, recipientId);
      }

      await tx.execute(sql`DELETE FROM reservations WHERE account_id = ${account} AND expires_at <= now()`);
      const senderBalance = BigInt(sender.balance_micros);
      const available = senderBalance - await outstanding(tx, account);
      if (available < input.amount) {
        return { ok: false, reason: "insufficient_balance", balance: senderBalance };
      }

      const senderAfter = senderBalance - input.amount;
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account}, 'ADJUSTMENT', ${-input.amount}, 'ADJUSTMENTS', ${senderAfter},
          ${"gift:out:" + input.giftId},
          ${JSON.stringify({
            kind: "GIFT_CERTIFICATE_SENT",
            gift_id: input.giftId,
            recipient_handle: recipient?.handle ?? null,
            note: input.note || null,
          })}::jsonb)`);
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${senderAfter} WHERE id = ${account}`);

      if (senderAfter < BigInt(sender.low_balance_micros)) {
        await event(tx, account, { type: "BALANCE_LOW", balance_mxn: money(senderAfter) });
      }

      if (recipient) {
        const recipientAfter = BigInt(recipient.balance_micros) + input.amount;
        await tx.execute(sql`INSERT INTO ledger_entries
          (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
          VALUES (${recipient.id}, 'ADJUSTMENT', ${input.amount}, 'ADJUSTMENTS', ${recipientAfter},
            ${"gift:in:" + input.giftId},
            ${JSON.stringify({
              kind: "GIFT_CERTIFICATE_RECEIVED",
              gift_id: input.giftId,
              sender_handle: sender.handle,
              note: input.note || null,
            })}::jsonb)`);
        await tx.execute(sql`UPDATE accounts SET balance_micros = ${recipientAfter} WHERE id = ${recipient.id}`);
        await event(tx, recipient.id, {
          type: "GIFT_RECEIVED",
          charge_id: input.giftId,
          balance_mxn: money(recipientAfter),
          amount_mxn: money(input.amount),
          supporter_name: "@" + sender.handle,
          supporter_note: input.note || undefined,
          codi: await codiTotals(tx, recipient.id),
        });
      }

      return {
        ok: true,
        senderHandle: sender.handle,
        balance: senderAfter,
        recipientHandle: recipient?.handle,
      };
    });
  }

  // ---- Admin Console (append-only ledger: only INSERT into ledger_entries, never UPDATE/DELETE) ----

  async adminListAccounts(input: { search?: string; limit: number; offset: number }): Promise<AdminListResult<AdminAccount>> {
    const term = input.search?.trim() ? `%${input.search.trim().toLowerCase()}%` : undefined;
    const where = term ? sql`WHERE lower(a.handle) LIKE ${term} OR lower(COALESCE(a.email,'')) LIKE ${term}
      OR lower(COALESCE(a.display_name,'')) LIKE ${term} OR a.id::text = ${input.search!.trim()}` : sql``;
    const { rows } = await this.db.execute<AdminAccountRow>(sql`
      SELECT a.*, (SELECT key_prefix FROM api_keys k WHERE k.account_id = a.id AND k.revoked_at IS NULL
        ORDER BY created_at DESC LIMIT 1) AS key_prefix
      FROM accounts a ${where} ORDER BY a.created_at DESC LIMIT ${input.limit} OFFSET ${input.offset}`);
    const { rows: [count] } = await this.db.execute<{ total: string }>(sql`
      SELECT count(*) AS total FROM accounts a ${where}`);
    return { rows: rows.map(toAdminAccount), total: Number(count?.total ?? 0) };
  }

  async adminCreateAccount(input: CreateAccountInput) {
    const id = randomUUID();
    const key = "sk-refill-" + randomBytes(32).toString("base64url");
    const handle = input.handle ?? "dev-" + randomBytes(8).toString("hex");
    const displayName = input.display_name ?? input.name ?? null;
    const opening = input.balance_mxn ? decimal(input.balance_mxn) : 0n;
    const account = await this.db.transaction(async (tx) => {
      const { rows: [row] } = await tx.execute<AdminAccountRow>(sql`
        INSERT INTO accounts (id, handle, display_name, email, routing_mode, status, balance_micros)
        VALUES (${id}, ${handle}, ${displayName}, ${input.email ?? null},
          ${input.routing_mode ?? "manual"}, ${input.status ?? "active"}, ${opening})
        RETURNING *, NULL AS key_prefix`);
      if (!row) throw new Error("Account was not created");
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix)
        VALUES (${hash(key)}, ${id}, ${key.slice(0, 15)})`);
      if (opening > 0n) {
        await tx.execute(sql`INSERT INTO ledger_entries
          (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
          VALUES (${id}, 'ADMIN_ADJUST', ${opening}, 'ADJUSTMENTS', ${opening}, ${"admin:open:" + id},
            ${JSON.stringify({ kind: "ADMIN_OPENING_BALANCE" })}::jsonb)`);
      }
      return row;
    });
    return { account: { ...toAdminAccount(account), key_prefix: key.slice(0, 15) }, api_key: key };
  }

  async adminUpdateAccount(idOrHandle: string, patch: UpdateAccountInput): Promise<AdminAccount | null> {
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrHandle);
    const handle = isUuid ? undefined : idOrHandle.replace(/^@/, "");
    const displayName = patch.display_name ?? patch.name;
    const { rows: [before] } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM accounts WHERE ${isUuid ? sql`id = ${idOrHandle}::uuid` : sql`handle = ${handle}`}`);
    if (!before) return null;
    await this.db.execute(sql`
      UPDATE accounts SET
        display_name = COALESCE(${displayName ?? null}, display_name),
        email = CASE WHEN ${"email" in patch} THEN ${patch.email ?? null} ELSE email END,
        routing_mode = COALESCE(${patch.routing_mode ?? null}, routing_mode),
        status = COALESCE(${patch.status ?? null}, status)
      WHERE id = ${before.id}`);
    const { rows: [row] } = await this.db.execute<AdminAccountRow>(sql`
      SELECT a.*, (SELECT key_prefix FROM api_keys k WHERE k.account_id = a.id AND k.revoked_at IS NULL
        ORDER BY created_at DESC LIMIT 1) AS key_prefix
      FROM accounts a WHERE a.id = ${before.id}`);
    return row ? toAdminAccount(row) : null;
  }

  async adminAdjust(idOrHandle: string, amountMicros: bigint, reason?: string, idempotencyKey?: string): Promise<AdjustResult> {
    if (amountMicros === 0n) return { ok: false, reason: "invalid_amount" };
    return this.db.transaction(async (tx) => {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrHandle);
      const handle = isUuid ? undefined : idOrHandle.replace(/^@/, "");
      const { rows: [row] } = await tx.execute<AccountRow>(sql`
        SELECT * FROM accounts WHERE ${isUuid ? sql`id = ${idOrHandle}::uuid` : sql`handle = ${handle}`} FOR UPDATE`);
      if (!row) return { ok: false, reason: "not_found" } as AdjustResult;
      const after = adjustedBalance(BigInt(row.balance_micros), amountMicros);
      if (after === null) {
        return { ok: false, reason: "insufficient_balance", balance_micros: row.balance_micros } as AdjustResult;
      }
      const key = idempotencyKey ?? "admin:adjust:" + randomUUID();
      const { rows: [entry] } = await tx.execute<{ id: string }>(sql`
        INSERT INTO ledger_entries
          (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${row.id}, 'ADMIN_ADJUST', ${amountMicros}, 'ADJUSTMENTS', ${after}, ${key},
          ${JSON.stringify({ kind: "ADMIN_ADJUST", reason: reason ?? null, source: "admin_console" })}::jsonb)
        ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`);
      if (!entry) {
        const { rows: [existing] } = await tx.execute<{ balance_after_micros: string }>(sql`
          SELECT balance_after_micros FROM ledger_entries WHERE idempotency_key = ${key}`);
        const balance = existing ? BigInt(existing.balance_after_micros) : after;
        return { ok: true, account_id: row.id, handle: row.handle, amount_micros: amountMicros.toString(),
          balance_micros: balance.toString(), balance_mxn: money(balance), entry_id: "duplicate" } as AdjustResult;
      }
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${after} WHERE id = ${row.id}`);
      if (after < BigInt(row.low_balance_micros)) {
        await event(tx, row.id, { type: "BALANCE_LOW", balance_mxn: money(after) });
      }
      return { ok: true, account_id: row.id, handle: row.handle, amount_micros: amountMicros.toString(),
        balance_micros: after.toString(), balance_mxn: money(after), entry_id: entry.id } as AdjustResult;
    });
  }

  async adminListVouchers(input: { search?: string; status?: string; campaign?: string; limit: number; offset: number }): Promise<AdminListResult<AdminVoucher>> {
    const term = input.search?.trim() ? `%${input.search.trim().toLowerCase()}%` : undefined;
    const combined = sql`WHERE (${term ? sql`lower(v.campaign) LIKE ${term} OR lower(v.code_hash) LIKE ${term}` : sql`TRUE`})
      AND (${input.status ? sql`v.status = ${input.status}` : sql`TRUE`})
      AND (${input.campaign ? sql`v.campaign = ${input.campaign}` : sql`TRUE`})`;
    const { rows } = await this.db.execute<AdminVoucherRow>(sql`
      SELECT * FROM vouchers v ${combined} ORDER BY created_at DESC LIMIT ${input.limit} OFFSET ${input.offset}`);
    const { rows: [count] } = await this.db.execute<{ total: string }>(sql`
      SELECT count(*) AS total FROM vouchers v ${combined}`);
    return { rows: rows.map(toAdminVoucher), total: Number(count?.total ?? 0) };
  }

  async adminUpdateVoucher(id: string, patch: UpdateVoucherInput): Promise<AdminVoucher | null> {
    const status = patch.status ?? (patch.paused === undefined ? undefined : patch.paused ? "paused" : "active");
    const campaign = patch.campaign;
    const maxRedemptions = patch.max_redemptions ?? patch.max_uses;
    return this.db.transaction(async (tx) => {
      const { rows: [before] } = await tx.execute<AdminVoucherRow>(sql`
        SELECT * FROM vouchers WHERE code_hash = ${id} OR code_hash LIKE ${id.toLowerCase() + "%"} FOR UPDATE`);
      if (!before) return null;
      if (maxRedemptions !== undefined && maxRedemptions < before.redemptions) return toAdminVoucher(before);
      const { rows: [row] } = await tx.execute<AdminVoucherRow>(sql`
        UPDATE vouchers SET
          status = COALESCE(${status ?? null}, status),
          campaign = COALESCE(${campaign ?? null}, campaign),
          max_redemptions = COALESCE(${maxRedemptions ?? null}, max_redemptions),
          expires_at = COALESCE(${patch.expires_at ? new Date(patch.expires_at).toISOString() : null}::timestamptz, expires_at)
        WHERE code_hash = ${before.code_hash} RETURNING *`);
      return row ? toAdminVoucher(row) : null;
    });
  }

  /** Lets a burned (redeemed/exhausted/paused/expired) operator voucher redeem again, same network included. */
  async adminResetVoucher(id: string): Promise<VoucherResetResult> {
    return this.db.transaction(async (tx) => {
      const { rows: [before] } = await tx.execute<AdminVoucherRow>(sql`
        SELECT * FROM vouchers WHERE code_hash = ${id} OR code_hash LIKE ${id.toLowerCase() + "%"} FOR UPDATE`);
      if (!before) return { ok: false, reason: "not_found" };
      if (before.gift_id) return { ok: false, reason: "gift_voucher" };
      const { rowCount } = await tx.execute(sql`
        DELETE FROM voucher_redemptions WHERE code_hash = ${before.code_hash}`);
      const { rows: [row] } = await tx.execute<AdminVoucherRow>(sql`
        UPDATE vouchers SET redemptions = 0, status = 'active',
          expires_at = now() + interval '14 days'
        WHERE code_hash = ${before.code_hash} RETURNING *`);
      return { ok: true, voucher: toAdminVoucher(row!), clearedRedemptions: rowCount ?? 0 };
    });
  }

  async adminListCharges(input: { status?: string; type?: string; limit: number; offset: number }): Promise<AdminListResult<AdminCharge>> {
    const { rows } = await this.db.execute<AdminCharge & { created_at: string | null }>(sql`
      SELECT c.id, c.account_id, a.handle, c.pey_charge_id, c.method, c.kind, c.kind AS type,
        c.amount_micros, c.status, c.supporter_name, c.supporter_note,
        c.created_at, c.paid_at
      FROM codi_charges c LEFT JOIN accounts a ON a.id = c.account_id
      WHERE (${input.status ? sql`c.status = ${input.status}` : sql`TRUE`})
        AND (${input.type ? sql`c.kind = ${input.type}` : sql`TRUE`})
      ORDER BY c.created_at DESC LIMIT ${input.limit} OFFSET ${input.offset}`);
    const { rows: [count] } = await this.db.execute<{ total: string }>(sql`
      SELECT count(*) AS total FROM codi_charges c
      WHERE (${input.status ? sql`c.status = ${input.status}` : sql`TRUE`})
        AND (${input.type ? sql`c.kind = ${input.type}` : sql`TRUE`})`);
    return {
      rows: rows.map((r) => ({ ...r, amount_mxn: money(BigInt(r.amount_micros)),
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null })),
      total: Number(count?.total ?? 0),
    };
  }

  async adminListLedger(input: { account?: string; type?: string; limit: number; offset: number }): Promise<AdminListResult<AdminLedgerEntry>> {
    const isUuid = input.account ? /^[0-9a-f-]{36}$/i.test(input.account) : false;
    const { rows } = await this.db.execute<AdminLedgerEntry>(sql`
      SELECT l.id, l.account_id, a.handle, l.type, l.amount_micros, l.balance_after_micros,
        l.idempotency_key, l.metadata_json AS metadata, l.created_at
      FROM ledger_entries l LEFT JOIN accounts a ON a.id = l.account_id
      WHERE (${input.type ? sql`l.type = ${input.type}` : sql`TRUE`})
        AND (${input.account ? (isUuid ? sql`l.account_id = ${input.account}::uuid` : sql`a.handle = ${input.account.replace(/^@/, "")}`) : sql`TRUE`})
      ORDER BY l.id DESC LIMIT ${input.limit} OFFSET ${input.offset}`);
    const { rows: [count] } = await this.db.execute<{ total: string }>(sql`
      SELECT count(*) AS total FROM ledger_entries l LEFT JOIN accounts a ON a.id = l.account_id
      WHERE (${input.type ? sql`l.type = ${input.type}` : sql`TRUE`})
        AND (${input.account ? (isUuid ? sql`l.account_id = ${input.account}::uuid` : sql`a.handle = ${input.account.replace(/^@/, "")}`) : sql`TRUE`})`);
    return {
      rows: rows.map((r) => ({ ...r, id: String(r.id),
        amount_mxn: money(BigInt(r.amount_micros)), balance_after_mxn: money(BigInt(r.balance_after_micros)),
        created_at: new Date(r.created_at).toISOString() })),
      total: Number(count?.total ?? 0),
    };
  }
  /** Una fila por respuesta de error de /v1/*. Nunca guarda texto, cuenta ni IP. */
  async recordError(input: { route: string; status: number; code?: string; modelId?: string }) {
    await this.db.execute(sql`
      INSERT INTO request_errors (route, status, code, model_id)
      VALUES (${input.route.slice(0, 120)}, ${input.status}, ${input.code?.slice(0, 80) ?? null}, ${input.modelId?.slice(0, 120) ?? null})`);
  }

  /** Errores agrupados por ruta, código HTTP y código de error en las últimas `hours` horas. */
  async adminErrorSummary(hours: number) {
    const { rows } = await this.db.execute<{
      route: string; status: number; code: string | null; model_id: string | null; count: string; last_at: string;
    }>(sql`
      SELECT route, status, code, model_id, count(*) AS count, max(created_at) AS last_at
      FROM request_errors
      WHERE created_at > now() - make_interval(hours => ${hours})
      GROUP BY route, status, code, model_id
      ORDER BY count(*) DESC, max(created_at) DESC
      LIMIT 200`);
    return rows.map((r) => ({ ...r, status: Number(r.status), count: Number(r.count), last_at: new Date(r.last_at).toISOString() }));
  }
}

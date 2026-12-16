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
import { defaultPromoPolicy, UNLOCK_TOPUP_MICROS } from "../domain/promo.js";
import type { PromoPolicy, SlotMethod, TrialInfo } from "../domain/promo.js";

type Db = ReturnType<typeof drizzle>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type AccountRow = {
  id: string; handle: string; balance_micros: string; low_balance_micros: string; routing_mode: RoutingMode;
  email?: string | null; display_name?: string | null; status?: string; trial_method?: string | null;
};
type ChargeRow = {
  id: string; account_id: string; pey_charge_id: string | null; amount_micros: string; credit_micros?: string | null;
  method: Charge["method"]; status: Charge["status"]; concept: string; reference: string;
  kind: "SELF_TOPUP" | "FUND_MY_TOKENS" | "VOUCHER_FUND" | "EARLY_ACCESS"; phone_digest: string | null; supporter_name: string | null; supporter_note: string | null;
  qr_payload: string | null; payment_url: string | null; expires_at: string | null;
};
type LedgerRow = {
  type: Account["recent"][number]["type"]; amount_micros: string;
  balance_after_micros: string; created_at: string;
};

function hash(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

export const DEVICE_TTL_SECONDS = 300;
// Consonants only (RFC 8628 §6.1): no vowels (no words), no look-alikes such as 0/O or 1/I.
const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
function deviceUserCode() {
  const letters = Array.from({ length: 8 }, () => USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)]!);
  return letters.slice(0, 4).join("") + "-" + letters.slice(4).join("");
}
function isUniqueViolation(error: unknown) {
  const cause = (error as { cause?: { code?: string }; code?: string });
  return cause?.code === "23505" || cause?.cause?.code === "23505";
}

function toCharge(row: ChargeRow) {
  return chargeSchema.parse({
    id: row.id,
    method: row.method,
    amount_mxn: money(BigInt(row.amount_micros)),
    ...(row.credit_micros ? { credit_mxn: money(BigInt(row.credit_micros)) } : {}),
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

/** Saldo regalado en 24 h y en total. Serializa con un candado para que dos canjes no se pasen del tope a la vez. */
async function promoRoom(tx: Tx, policy: PromoPolicy, amount: bigint) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('promo-budget'))`);
  const { rows: [row] } = await tx.execute<{ day: string; total: string }>(sql`
    SELECT COALESCE(sum(amount_micros) FILTER (WHERE created_at > now() - interval '1 day'), 0) AS day,
      COALESCE(sum(amount_micros), 0) AS total FROM promo_credits`);
  return BigInt(row?.day ?? 0) + amount <= policy.budgetDayMicros
    && BigInt(row?.total ?? 0) + amount <= policy.budgetTotalMicros;
}

// El corte libera cupos de la portada sin borrar canjes ni reiniciar los presupuestos o límites por persona.
const slotInPeriod = sql`taken_at >= COALESCE((SELECT started_at FROM admin_period), '-infinity')`;

/** Takes one of the card's total slots (serialized with the promo lock). False when the card is already gone. */
async function slotFree(tx: Tx, policy: PromoPolicy, method: SlotMethod) {
  if (policy.slotsPerMethod <= 0) return true;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('promo-budget'))`);
  const { rows: [row] } = await tx.execute<{ n: string }>(sql`
    SELECT count(*) AS n FROM early_access_slots WHERE method = ${method} AND ${slotInPeriod}`);
  return Number(row?.n ?? 0) < policy.slotsPerMethod;
}
async function recordSlot(tx: Tx, method: SlotMethod, account: string) {
  await tx.execute(sql`INSERT INTO early_access_slots (method, account_id) VALUES (${method}, ${account})
    ON CONFLICT (account_id) DO NOTHING`);
}
async function takeSlot(tx: Tx, policy: PromoPolicy, method: SlotMethod, account: string) {
  if (!await slotFree(tx, policy, method)) return false;
  // Recorded even without a cap, so turning EARLY_ACCESS_SLOTS on later counts who already got in.
  await recordSlot(tx, method, account);
  return true;
}

type AdminAccountRow = {
  id: string; handle: string; display_name: string | null; email: string | null;
  balance_micros: string; low_balance_micros: string; routing_mode: string; status: string;
  registration_source: string; claimed_at: string | null;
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
    routing_mode: row.routing_mode, status: row.status,
    registration_source: row.registration_source ?? "standard",
    claimed_at: row.claimed_at ? new Date(row.claimed_at).toISOString() : null,
    key_prefix: row.key_prefix,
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
  /** Topes del acceso anticipado; index.ts los toma de la configuración. */
  promo: PromoPolicy = defaultPromoPolicy;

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

  /** Cuenta de prueba (voucher o bono de $0.01): cómo se abrió y cuándo vence. null = cuenta normal. */
  async trialInfo(account: string): Promise<TrialInfo | null> {
    const { rows: [row] } = await this.db.execute<{ trial_method: TrialInfo["method"]; access_expires_at: string | null }>(sql`
      SELECT trial_method, access_expires_at FROM accounts WHERE id = ${account}`);
    if (!row || (!row.trial_method && !row.access_expires_at)) return null;
    return { method: row.trial_method, expiresAt: row.access_expires_at ? new Date(row.access_expires_at) : null };
  }

  /** ¿Queda cupo para un bono más hoy? (bonos del día y tope de saldo regalado). Solo lectura. */
  async earlyAccessOpen() {
    const policy = this.promo;
    if (!policy.earlyAccess.enabled) return false;
    const { rows: [row] } = await this.db.execute<{ grants: string; day: string; total: string }>(sql`
      SELECT (SELECT count(*) FROM early_access_grants WHERE bonus_micros > 0 AND created_at > now() - interval '1 day') AS grants,
        COALESCE(sum(amount_micros) FILTER (WHERE created_at > now() - interval '1 day'), 0) AS day,
        COALESCE(sum(amount_micros), 0) AS total FROM promo_credits`);
    const bonus = policy.earlyAccess.bonusMicros;
    return Number(row?.grants ?? 0) < policy.earlyAccess.daily
      && BigInt(row?.day ?? 0) + bonus <= policy.budgetDayMicros && BigInt(row?.total ?? 0) + bonus <= policy.budgetTotalMicros;
  }

  /** true si ese teléfono (digest HMAC) ya ganó un bono. */
  async earlyAccessPhoneUsed(phoneDigest: string) {
    const { rows: [row] } = await this.db.execute<{ used: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM early_access_grants WHERE phone_digest = ${phoneDigest} AND bonus_micros > 0) AS used`);
    return Boolean(row?.used);
  }

  /**
   * Cuenta nueva para el acceso anticipado por CoDi: aún sin saldo ni vencimiento. El bono llega con el webhook
   * del pago de $0.01 (applyPayment). ip_hash queda para el tope por red.
   */
  async createEarlyAccessAccount(ipHash: string) {
    const id = randomUUID();
    const key = "sk-refill-" + randomBytes(32).toString("base64url");
    const handle = "early-" + randomBytes(8).toString("hex");
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`INSERT INTO accounts (id, handle, signup_ip_hash) VALUES (${id}, ${handle}, ${ipHash})`);
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix)
        VALUES (${hash(key)}, ${id}, ${key.slice(0, 15)})`);
    });
    return { id, api_key: key, handle };
  }

  /**
   * Una cuenta abierta por la portada para pagar $0.01 (QR o push) no es un acceso hasta que el webhook le acredita
   * el bono. Mientras tanto no conversa ni recarga: "payment_pending" si su cobro sigue abierto, "not_granted" si
   * se pagó sin bono (otra persona ganó el cupo o ese celular ya tenía uno). null = no es una de esas cuentas,
   * o ya se volvió una cuenta normal con una recarga propia pagada.
   */
  async earlyAccessBlock(account: string): Promise<"payment_pending" | "not_granted" | null> {
    const { rows: [row] } = await this.db.execute<{ blocked: boolean; open: boolean }>(sql`
      SELECT a.trial_method IS NULL
          AND EXISTS (SELECT 1 FROM codi_charges c WHERE c.account_id = a.id AND c.kind = 'EARLY_ACCESS')
          AND NOT EXISTS (SELECT 1 FROM codi_charges c WHERE c.account_id = a.id AND c.kind <> 'EARLY_ACCESS' AND c.status = 'PAID')
          AS blocked,
        EXISTS (SELECT 1 FROM codi_charges c WHERE c.account_id = a.id AND c.kind = 'EARLY_ACCESS'
          AND c.status IN ('CREATING', 'PENDING') AND (c.expires_at IS NULL OR c.expires_at > now())) AS open
      FROM accounts a WHERE a.id = ${account}`);
    if (!row?.blocked) return null;
    return row.open ? "payment_pending" : "not_granted";
  }

  /** Estado del acceso anticipado de una cuenta, para la portada: método usado, vencimiento y último cobro de $0.01. */
  async earlyAccessState(account: string) {
    const { rows: [row] } = await this.db.execute<{
      trial_method: TrialInfo["method"]; access_expires_at: string | null; balance_micros: string; bonus: string | null;
    }>(sql`
      SELECT a.trial_method, a.access_expires_at, a.balance_micros,
        (SELECT g.bonus_micros FROM early_access_grants g WHERE g.account_id = a.id) AS bonus
      FROM accounts a WHERE a.id = ${account}`);
    if (!row) return null;
    const { rows: [charge] } = await this.db.execute<ChargeRow>(sql`
      SELECT * FROM codi_charges WHERE account_id = ${account} AND kind = 'EARLY_ACCESS'
      ORDER BY created_at DESC LIMIT 1`);
    return {
      method: row.trial_method,
      expires_at: row.access_expires_at ? new Date(row.access_expires_at).toISOString() : null,
      expired: Boolean(row.access_expires_at && Date.parse(row.access_expires_at) <= Date.now()),
      balance_mxn: money(BigInt(row.balance_micros)),
      bonus_mxn: row.bonus === null ? null : money(BigInt(row.bonus)),
      charge: charge ? toCharge(charge) : null,
    };
  }

  async accountForHandle(handle: string) {
    const { rows: [row] } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM accounts WHERE handle = ${handle} AND status <> 'unclaimed'`);
    return row?.id;
  }

  async authenticate(key: string) {
    const { rows: [row] } = await this.db.execute<{ account_id: string }>(sql`
      SELECT account_id FROM api_keys k JOIN accounts a ON a.id = k.account_id
      WHERE k.key_hash = ${hash(key)} AND k.revoked_at IS NULL AND a.status = 'active'`);
    return row?.account_id;
  }

  /**
   * Terminal linking (RFC 8628 style). The device secret is stored only as a hash; the short user code is what
   * the person reads and compares. Expires after DEVICE_TTL_SECONDS (5 min at most, enforced by the table too).
   */
  async createDeviceAuthorization(ipHash: string, client: string) {
    const deviceCode = randomBytes(32).toString("base64url");
    await this.db.execute(sql`UPDATE device_authorizations SET status = 'expired'
      WHERE status IN ('pending', 'approved') AND expires_at <= now()`);
    for (let attempt = 0; attempt < 5; attempt++) {
      const userCode = deviceUserCode();
      try {
        await this.db.execute(sql`INSERT INTO device_authorizations (id, device_code_hash, user_code, client, ip_hash, expires_at)
          VALUES (${randomUUID()}, ${hash(deviceCode)}, ${userCode}, ${client}, ${ipHash}, now() + make_interval(secs => ${DEVICE_TTL_SECONDS}))`);
        return { deviceCode, userCode, expiresIn: DEVICE_TTL_SECONDS };
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    throw new Error("No free device user code");
  }

  /** A pending request by its short code, for the approval page. Expired or decided ones are not shown. */
  async lookupDeviceAuthorization(userCode: string) {
    const { rows: [row] } = await this.db.execute<{ client: string; created_at: string; expires_at: string }>(sql`
      SELECT client, created_at, expires_at FROM device_authorizations
      WHERE user_code = ${userCode} AND status = 'pending' AND expires_at > now()`);
    return row ? { client: row.client, created_at: new Date(row.created_at).toISOString(), expires_at: new Date(row.expires_at).toISOString() } : null;
  }

  /** Approves (for this account) or rejects a pending request. Only a pending, unexpired one changes. */
  async decideDeviceAuthorization(userCode: string, account: string, approve: boolean) {
    const { rowCount } = await this.db.execute(sql`UPDATE device_authorizations
      SET status = ${approve ? "approved" : "denied"}, account_id = ${approve ? account : null}, decided_at = now()
      WHERE user_code = ${userCode} AND status = 'pending' AND expires_at > now()`);
    return Boolean(rowCount);
  }

  /**
   * The terminal's poll. An approved request is consumed in the same transaction that creates the terminal's
   * own key (row lock: two polls at once cannot both get one). Returns the key once; never stores it in clear.
   */
  async pollDeviceAuthorization(deviceCode: string, intervalSeconds: number): Promise<
    { status: "pending" | "slow_down" | "denied" | "expired" | "invalid" } |
    { status: "approved"; api_key: string; account: string }
  > {
    return this.db.transaction(async (tx) => {
      const { rows: [row] } = await tx.execute<{ id: string; status: string; account_id: string | null; expired: boolean; too_soon: boolean }>(sql`
        SELECT id, status, account_id, expires_at <= now() AS expired,
          (last_poll_at IS NOT NULL AND last_poll_at > now() - make_interval(secs => ${intervalSeconds - 1})) AS too_soon
        FROM device_authorizations WHERE device_code_hash = ${hash(deviceCode)} FOR UPDATE`);
      if (!row) return { status: "invalid" as const };
      if (row.status === "denied") return { status: "denied" as const };
      if (row.status !== "pending" && row.status !== "approved") return { status: "expired" as const };
      if (row.expired) {
        await tx.execute(sql`UPDATE device_authorizations SET status = 'expired' WHERE id = ${row.id}`);
        return { status: "expired" as const };
      }
      await tx.execute(sql`UPDATE device_authorizations SET last_poll_at = now() WHERE id = ${row.id}`);
      if (row.too_soon) return { status: "slow_down" as const };
      if (row.status === "pending" || !row.account_id) return { status: "pending" as const };
      const { rows: [active] } = await tx.execute<{ id: string }>(sql`
        SELECT id FROM accounts WHERE id = ${row.account_id} AND status = 'active'`);
      await tx.execute(sql`UPDATE device_authorizations SET status = ${active ? "consumed" : "denied"}, consumed_at = now() WHERE id = ${row.id}`);
      if (!active) return { status: "denied" as const };
      const key = "sk-refill-" + randomBytes(32).toString("base64url");
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix, created_via, device_authorization_id)
        VALUES (${hash(key)}, ${row.account_id}, ${key.slice(0, 15)}, 'terminal', ${row.id})`);
      return { status: "approved" as const, api_key: key, account: row.account_id };
    });
  }

  /** The terminal gave up (Ctrl+C): the code can no longer be approved or used. */
  async cancelDeviceAuthorization(deviceCode: string) {
    const { rowCount } = await this.db.execute(sql`UPDATE device_authorizations SET status = 'cancelled'
      WHERE device_code_hash = ${hash(deviceCode)} AND status IN ('pending', 'approved')`);
    return Boolean(rowCount);
  }

  /** `clabe402 logout`: revokes the key it is called with, only if it is a terminal key. */
  async revokeTerminalKey(key: string) {
    const { rowCount } = await this.db.execute(sql`UPDATE api_keys SET revoked_at = now()
      WHERE key_hash = ${hash(key)} AND revoked_at IS NULL AND created_via = 'terminal'`);
    return Boolean(rowCount);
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

  // ---- Admin Console 2FA por correo (codigos de un solo uso + sesiones cortas) ----

  /** Invalida cualquier codigo vivo previo para el correo y guarda el nuevo (solo el hash HMAC). */
  async createAdminOtp(email: string, codeHash: string, expiresAt: Date) {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(381498923)`);
      await tx.execute(sql`UPDATE admin_login_codes SET used_at = now() WHERE email = ${email} AND used_at IS NULL`);
      await tx.execute(sql`INSERT INTO admin_login_codes (email, code_hash, expires_at) VALUES (${email}, ${codeHash}, ${expiresAt})`);
    });
  }

  // El mismo UPDATE serializa intentos concurrentes e invalida el código al acertar o al quinto fallo.
  async consumeAdminOtp(email: string, codeHash: string): Promise<boolean> {
    const { rows } = await this.db.execute<{ accepted: boolean }>(sql`
      UPDATE admin_login_codes SET attempts = attempts + 1,
        used_at = CASE WHEN code_hash = ${codeHash} OR attempts >= 4 THEN now() ELSE NULL END
      WHERE email = ${email} AND used_at IS NULL AND attempts < 5 AND expires_at > now()
      RETURNING code_hash = ${codeHash} AS accepted`);
    return rows[0]?.accepted === true;
  }

  async createAdminSession(tokenHash: string, expiresAt: Date) {
    await this.db.execute(sql`
      INSERT INTO admin_sessions (token_hash, expires_at) VALUES (${tokenHash}, ${expiresAt})`);
  }

  async adminSessionValid(tokenHash: string): Promise<boolean> {
    const { rows } = await this.db.execute<{ id: string }>(sql`
      SELECT id FROM admin_sessions
      WHERE token_hash = ${tokenHash} AND revoked_at IS NULL AND expires_at > now() LIMIT 1`);
    if (!rows.length) return false;
    void this.db.execute(sql`
      UPDATE admin_sessions SET last_seen_at = now() WHERE id = ${rows[0]!.id}`).catch(() => undefined);
    return true;
  }

  async revokeAdminSession(tokenHash: string) {
    await this.db.execute(sql`
      UPDATE admin_sessions SET revoked_at = now() WHERE token_hash = ${tokenHash} AND revoked_at IS NULL`);
  }

  // ---- Entrada a la plataforma con correo (correo -> código -> llave de la plataforma). Nunca toca admin_*. ----

  /** Invalida los códigos vivos de ese correo y guarda el nuevo (solo digests HMAC). */
  async createUserLoginCode(emailDigest: string, codeHash: string, expiresAt: Date) {
    await this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(381498924, hashtext(${emailDigest}))`);
      await tx.execute(sql`UPDATE user_login_codes SET used_at = now() WHERE email_digest = ${emailDigest} AND used_at IS NULL`);
      await tx.execute(sql`INSERT INTO user_login_codes (email_digest, code_hash, expires_at)
        VALUES (${emailDigest}, ${codeHash}, ${expiresAt})`);
    });
  }

  /** Igual que el código del admin: un uso, vence, y al quinto intento fallido se invalida. */
  async consumeUserLoginCode(emailDigest: string, codeHash: string): Promise<boolean> {
    const { rows } = await this.db.execute<{ accepted: boolean }>(sql`
      UPDATE user_login_codes SET attempts = attempts + 1,
        used_at = CASE WHEN code_hash = ${codeHash} OR attempts >= 4 THEN now() ELSE NULL END
      WHERE email_digest = ${emailDigest} AND used_at IS NULL AND attempts < 5 AND expires_at > now()
      RETURNING code_hash = ${codeHash} AS accepted`);
    return rows[0]?.accepted === true;
  }

  /** Cuenta ya ligada a ese correo verificado o invitación de regalo sin reclamar (o undefined). */
  async emailLoginAccount(emailDigest: string) {
    const { rows: [row] } = await this.db.execute<{ account_id: string }>(sql`
      SELECT account_id FROM account_logins WHERE email_digest = ${emailDigest}
      UNION ALL
      SELECT account_id FROM gift_recipient_invites WHERE email_digest = ${emailDigest} AND claimed_at IS NULL
      LIMIT 1`);
    return row?.account_id;
  }

  /** Cuentas nuevas abiertas por correo desde esa red en las últimas 24 h. */
  async emailSignupsFromIp(ipHash: string) {
    const { rows: [row] } = await this.db.execute<{ count: string }>(sql`
      SELECT count(*) AS count FROM account_logins WHERE signup_ip_hash = ${ipHash} AND created_at > now() - interval '1 day'`);
    return Number(row?.count ?? 0);
  }

  /**
   * Después de un código correcto: abre la cuenta del correo (saldo 0, sin vencimiento, sin campaña ni bono),
   * reclama una cuenta sin reclamar creada por regalo/voucher para ese correo, o reutiliza la que ya tenía,
   * y entrega una llave nueva de la plataforma (created_via = 'email'). Una cuenta pausada no recibe llave.
   */
  async emailLogin(emailDigest: string, email: string, ipHash: string, welcomeMicros = 0n):
    Promise<{ ok: true; api_key: string; account: string; handle: string; created: boolean } | { ok: false; reason: "paused" }> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(381498924, hashtext(${emailDigest}))`);
      const { rows: [known] } = await tx.execute<{ id: string; handle: string; status: string }>(sql`
        SELECT a.id, a.handle, a.status FROM account_logins l JOIN accounts a ON a.id = l.account_id
        WHERE l.email_digest = ${emailDigest}`);
      if (known?.status === "paused") return { ok: false as const, reason: "paused" as const };
      let account = known?.id;
      let handle = known?.handle;
      let created = !known;
      if (!account) {
        const { rows: [invited] } = await tx.execute<{ id: string; handle: string; status: string }>(sql`
          SELECT a.id, a.handle, a.status FROM gift_recipient_invites i JOIN accounts a ON a.id = i.account_id
          WHERE i.email_digest = ${emailDigest} AND i.claimed_at IS NULL FOR UPDATE OF a`);
        if (invited) {
          if (invited.status === "paused") return { ok: false as const, reason: "paused" as const };
          account = invited.id;
          handle = invited.handle;
          await tx.execute(sql`UPDATE accounts SET status = 'active', claimed_at = now(), signup_ip_hash = ${ipHash}
            WHERE id = ${account}`);
          await tx.execute(sql`UPDATE gift_recipient_invites SET claimed_at = now() WHERE email_digest = ${emailDigest}`);
          await tx.execute(sql`INSERT INTO account_logins (email_digest, account_id, signup_ip_hash) VALUES (${emailDigest}, ${account}, ${ipHash})`);
          created = true;
        } else {
          account = randomUUID();
          handle = "mail-" + randomBytes(8).toString("hex");
          const opening = welcomeMicros > 0n ? welcomeMicros : 0n;
          await tx.execute(sql`INSERT INTO accounts (id, handle, email, signup_ip_hash, balance_micros)
            VALUES (${account}, ${handle}, ${email}, ${ipHash}, ${opening})`);
          await tx.execute(sql`INSERT INTO account_logins (email_digest, account_id, signup_ip_hash) VALUES (${emailDigest}, ${account}, ${ipHash})`);
          if (opening > 0n) {
            await tx.execute(sql`INSERT INTO ledger_entries
              (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
              VALUES (${account}, 'ADJUSTMENT', ${opening}, 'ADJUSTMENTS', ${opening}, ${"welcome:" + account},
                ${JSON.stringify({ kind: "WELCOME_BONUS" })}::jsonb)`);
          }
        }
      }
      const key = "sk-refill-" + randomBytes(32).toString("base64url");
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix, created_via)
        VALUES (${hash(key)}, ${account}, ${key.slice(0, 15)}, 'email')`);
      return { ok: true as const, api_key: key, account, handle: handle!, created };
    });
  }

  /** Saldo acreditado hoy (hora CDMX) por recargas CoDi (propias o regalos CoDi) para aplicar el límite diario. */
  async topupCreditedTodayMicros(account: string): Promise<bigint> {
    const { rows: [row] } = await this.db.execute<{ total: string }>(sql`
      SELECT COALESCE(sum(COALESCE(credit_micros, amount_micros)), 0) AS total
      FROM codi_charges
      WHERE account_id = ${account}
        AND status = 'PAID'
        AND kind IN ('SELF_TOPUP', 'FUND_MY_TOKENS')
        AND COALESCE(paid_at, created_at) >= (date_trunc('day', now() AT TIME ZONE 'America/Mexico_City') AT TIME ZONE 'America/Mexico_City')`);
    return BigInt(row?.total ?? 0);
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
      // Outlives the longest upstream wait (UPSTREAM_EXTRA_TIMEOUT_MS, at most 15 min for an on-demand GPU's cold
      // start): an expired hold would make settle() fail after the answer was already delivered.
      await tx.execute(sql`INSERT INTO reservations (id, account_id, amount_micros, expires_at)
        VALUES (${id}, ${account}, ${estimate}, now() + interval '16 minutes')`);
      await event(tx, account, { type: "WORKING", request_id: id, model, reserved_mxn: money(estimate) });
      return null;
    });
  }

  async settle(id: string, account: string, model: string, usage: Usage, mxn: bigint, usd: bigint, sessionId?: string,
    webTools?: { webToolCalls: number; webToolCostMxn: bigint; webToolCostUsdMicros: bigint }) {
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
            ...(webTools && webTools.webToolCalls > 0 ? {
              web_tool_calls: webTools.webToolCalls, web_tool_cost_mxn: money(webTools.webToolCostMxn),
            } : {}),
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
    voucherFund = false, earlyAccess = false, creditAmount?: bigint) {
    return this.db.transaction(async (tx) => {
      await lock(tx, account);
      const kind = earlyAccess ? "EARLY_ACCESS" : voucherFund ? "VOUCHER_FUND" : fund ? "FUND_MY_TOKENS" : "SELF_TOPUP";
      const effectiveCredit = creditAmount ?? amount;
      const storedCredit = creditAmount !== undefined && creditAmount !== amount ? creditAmount : null;
      const existing = fund || voucherFund || earlyAccess ? undefined : (await tx.execute<ChargeRow>(sql`
        SELECT * FROM codi_charges WHERE account_id = ${account} AND method = ${method}
          AND kind = 'SELF_TOPUP'
          AND amount_micros = ${amount}
          AND COALESCE(credit_micros, amount_micros) = ${effectiveCredit}
          AND phone_digest IS NOT DISTINCT FROM ${phoneDigest ?? null}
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
        INSERT INTO codi_charges (id, account_id, amount_micros, credit_micros, method, status, concept, reference, phone_digest, expires_at,
          kind, supporter_name, supporter_note)
        VALUES (${id}, ${account}, ${amount}, ${storedCredit}, ${method}, 'CREATING', ${concept}, ${reference},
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
    let paidGift: import("../ports/services.js").PaidCodiGift | undefined;
    const outcome = await this.db.transaction(async (tx) => {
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
      // A promo top-up credits its full amount once: a second CoDi payment for the same charge would otherwise hit the
      // bonus entry's idempotency key and fail the webhook on every retry.
      if (charge.credit_micros && charge.status === "PAID") return "duplicate";
      if (charge.kind === "VOUCHER_FUND") {
        // Pays for a batch of vouchers: nothing is credited to the payer. The vouchers become redeemable
        // because their charge is PAID. The row lock above makes a replayed webhook a no-op.
        if (charge.status === "PAID") return "duplicate";
        await tx.execute(sql`UPDATE codi_charges SET status = 'PAID', paid_at = ${payment.paidAt.toISOString()}::timestamptz,
          pey_charge_id = COALESCE(pey_charge_id, ${payment.providerId}) WHERE id = ${charge.id}`);
        return "credited";
      }
      if (charge.kind === "EARLY_ACCESS") return this.applyEarlyAccess(tx, account, charge, payment);
      const credit = charge.credit_micros ? BigInt(charge.credit_micros) : payment.amount;
      const paidBalance = BigInt(account.balance_micros) + payment.amount;
      const { rowCount } = await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account.id}, 'TOPUP_CODI', ${payment.amount}, 'CODI_CLEARING', ${paidBalance},
          ${"pey:" + payment.transactionId},
          ${JSON.stringify({ charge_id: charge.id, delivery_id: payment.deliveryId })}::jsonb)
        ON CONFLICT (idempotency_key) DO NOTHING`);
      if (!rowCount) return "duplicate";
      let balance = paidBalance;
      if (credit > payment.amount) {
        const bonus = credit - payment.amount;
        balance = paidBalance + bonus;
        await tx.execute(sql`INSERT INTO ledger_entries
          (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
          VALUES (${account.id}, 'ADJUSTMENT', ${bonus}, 'ADJUSTMENTS', ${balance}, ${"topup-bonus:" + charge.id},
            ${JSON.stringify({ kind: "TOPUP_PROMO_BONUS", charge_id: charge.id })}::jsonb)`);
      }
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${balance} WHERE id = ${account.id}`);
      // A real top-up of $10 or more (credited) turns a trial account into a normal one: it no longer expires.
      if (charge.kind === "SELF_TOPUP" && credit >= UNLOCK_TOPUP_MICROS) {
        await tx.execute(sql`UPDATE accounts SET access_expires_at = NULL WHERE id = ${account.id}`);
      }
      await tx.execute(sql`UPDATE codi_charges SET status = 'PAID', paid_at = COALESCE(paid_at, ${payment.paidAt.toISOString()}::timestamptz),
        pey_charge_id = COALESCE(pey_charge_id, ${payment.providerId}) WHERE id = ${charge.id}`);
      const creditEvent = {
        charge_id: charge.id, balance_mxn: money(balance), amount_mxn: money(credit),
        codi: await codiTotals(tx, account.id),
      };
      await event(tx, account.id, charge.kind === "FUND_MY_TOKENS"
        ? { type: "GIFT_RECEIVED", ...creditEvent, supporter_name: charge.supporter_name ?? undefined,
          supporter_note: charge.supporter_note ?? undefined }
        : { type: "CHARGE_PAID", ...creditEvent });
      const recipientEmail = account.email?.trim();
      if (charge.kind === "FUND_MY_TOKENS" && recipientEmail) {
        const invited = account.status === "unclaimed";
        paidGift = {
          chargeId: charge.id,
          recipientEmail,
          recipientName: account.display_name || undefined,
          recipientHandle: invited ? undefined : "@" + account.handle,
          recipientInvited: invited,
          amountMxn: money(credit),
          senderName: charge.supporter_name || undefined,
          note: charge.supporter_note || undefined,
          paidAt: payment.paidAt,
        };
      }
      return "credited";
    });
    if (outcome === "credited" && paidGift) payment.onGiftPaid?.(paidGift);
    return outcome;
  }

  /**
   * Pago de $0.01 del acceso anticipado: acredita el centavo y, si hay cupo y ese teléfono/cuenta no ganó antes,
   * el bono de prueba con vencimiento. Sin cupo, la persona se queda con su centavo y la portada lo dice.
   */
  private async applyEarlyAccess(tx: Tx, account: AccountRow, charge: ChargeRow,
    payment: Parameters<PaymentLedger["applyPayment"]>[0]) {
    const policy = this.promo;
    const paid = BigInt(account.balance_micros) + payment.amount;
    const { rowCount } = await tx.execute(sql`INSERT INTO ledger_entries
      (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
      VALUES (${account.id}, 'TOPUP_CODI', ${payment.amount}, 'CODI_CLEARING', ${paid}, ${"pey:" + payment.transactionId},
        ${JSON.stringify({ charge_id: charge.id, delivery_id: payment.deliveryId, kind: "EARLY_ACCESS" })}::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING`);
    if (!rowCount) return "duplicate" as const;
    await tx.execute(sql`UPDATE codi_charges SET status = 'PAID', paid_at = COALESCE(paid_at, ${payment.paidAt.toISOString()}::timestamptz),
      pey_charge_id = COALESCE(pey_charge_id, ${payment.providerId}) WHERE id = ${charge.id}`);
    const bonus = policy.earlyAccess.bonusMicros;
    const { rows: [seen] } = await tx.execute<{ taken: boolean; grants: string }>(sql`
      SELECT EXISTS (SELECT 1 FROM early_access_grants WHERE bonus_micros > 0 AND (account_id = ${account.id}
          OR phone_digest = ${charge.phone_digest ?? null} OR payer_digest = ${payment.payerDigest ?? null})) AS taken,
        (SELECT count(*) FROM early_access_grants WHERE bonus_micros > 0 AND created_at > now() - interval '1 day') AS grants`);
    const granted = policy.earlyAccess.enabled && !seen?.taken && Number(seen?.grants ?? 0) < policy.earlyAccess.daily
      && await promoRoom(tx, policy, bonus) && await takeSlot(tx, policy, charge.method === "push" ? "push" : "qr", account.id);
    const { rows: [ip] } = await tx.execute<{ ip_hash: string }>(sql`
      SELECT COALESCE(signup_ip_hash, '') AS ip_hash FROM accounts WHERE id = ${account.id}`);
    let balance = paid;
    if (granted) {
      balance = paid + bonus;
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account.id}, 'ADJUSTMENT', ${bonus}, 'ADJUSTMENTS', ${balance}, ${"early-access:" + charge.id},
          ${JSON.stringify({ kind: "EARLY_ACCESS_BONUS", charge_id: charge.id })}::jsonb)`);
      await tx.execute(sql`INSERT INTO promo_credits (account_id, source, amount_micros) VALUES (${account.id}, 'early_access', ${bonus})`);
      const hours = policy.earlyAccess.accessHours;
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${balance}, trial_method = ${charge.method},
        access_expires_at = ${hours > 0 ? sql`now() + make_interval(hours => ${hours})` : sql`NULL`} WHERE id = ${account.id}`);
    } else {
      await tx.execute(sql`UPDATE accounts SET balance_micros = ${balance} WHERE id = ${account.id}`);
    }
    await tx.execute(sql`INSERT INTO early_access_grants (account_id, charge_id, method, phone_digest, payer_digest, ip_hash, bonus_micros)
      VALUES (${account.id}, ${charge.id}, ${charge.method === "push" ? "push" : "qr"}, ${charge.phone_digest ?? null},
        ${payment.payerDigest ?? null}, ${ip?.ip_hash ?? ""}, ${granted ? bonus : 0n})
      ON CONFLICT (account_id) DO NOTHING`);
    await event(tx, account.id, {
      type: "CHARGE_PAID", charge_id: charge.id, balance_mxn: money(balance), amount_mxn: money(payment.amount),
      codi: await codiTotals(tx, account.id),
    });
    return "credited_promo" as const;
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
    /** Hours of access after redemption; undefined = VOUCHER_ACCESS_HOURS, 0 = never expires. */
    accessHours?: number;
  }) {
    let inserted = 0;
    await this.db.transaction(async (tx) => {
      for (const code of input.codes) {
        const { rowCount } = await tx.execute(sql`INSERT INTO vouchers
          (code_hash, campaign, amount_micros, max_redemptions, expires_at, charge_id, access_hours)
          VALUES (${hash(code)}, ${input.campaign}, ${input.amount}, ${input.maxRedemptions}, ${input.expiresAt.toISOString()}::timestamptz,
            ${input.chargeId ?? null}, ${input.accessHours ?? null})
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
  /** True when this account already got a trial (voucher or $0.01 CoDi bonus); the device cookie points at it. */
  /** Which homepage cards are already used up (all their total slots taken). */
  async slotsTaken(): Promise<Record<SlotMethod, boolean>> {
    const out: Record<SlotMethod, boolean> = { voucher: false, qr: false, push: false };
    const cap = this.promo.slotsPerMethod;
    if (cap <= 0) return out;
    const { rows } = await this.db.execute<{ method: SlotMethod; n: string }>(sql`
      SELECT method, count(*) AS n FROM early_access_slots WHERE ${slotInPeriod} GROUP BY method`);
    for (const row of rows) out[row.method] = Number(row.n) >= cap;
    return out;
  }

  async trialUsed(account: string) {
    const { rows: [row] } = await this.db.execute<{ used: boolean }>(sql`
      SELECT EXISTS (SELECT 1 FROM accounts WHERE id = ${account} AND trial_method IS NOT NULL) AS used`);
    return Boolean(row?.used);
  }

  async redeemVoucher(code: string, ipHash: string, perIpDaily: number, opts?: {
    deviceAccount?: string; sessionAccount?: string; sessionApiKey?: string;
  }): Promise<VoucherRedeemResult> {
    const deviceAccount = opts?.deviceAccount;
    const sessionAccount = opts?.sessionAccount;
    const sessionApiKey = opts?.sessionApiKey;
    const codeHash = hash(code);
    return this.db.transaction(async (tx) => {
      const { rows: [voucher] } = await tx.execute<{
        campaign: string; amount_micros: string; max_redemptions: number; redemptions: number; expired: boolean;
        charge_id: string | null; charge_status: string | null; status: string; access_hours: number | null;
        gift_id: string | null;
      }>(sql`SELECT v.campaign, v.amount_micros, v.max_redemptions, v.redemptions, v.expires_at <= now() AS expired,
          v.charge_id, c.status AS charge_status, v.status, v.access_hours, v.gift_id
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

      const amount = BigInt(voucher.amount_micros);
      // Free trial voucher (not a judge's, a gift or a paid batch): counts against the promo budget and
      // gives access for a limited time from this moment.
      const policy = this.promo;
      const trial = !voucher.gift_id && !voucher.charge_id && !policy.priorityCampaigns.includes(voucher.campaign);
      if (trial && deviceAccount && !sessionAccount) {
        const { rows: [used] } = await tx.execute<{ used: boolean }>(sql`
          SELECT EXISTS (SELECT 1 FROM accounts WHERE id = ${deviceAccount} AND trial_method IS NOT NULL) AS used`);
        if (used?.used) return { ok: false, reason: "device_used" };
      }
      if (trial && !await slotFree(tx, policy, "voucher")) return { ok: false, reason: "slot_taken" };
      if (trial && !await promoRoom(tx, policy, amount)) return { ok: false, reason: "budget" };
      const hours = trial ? voucher.access_hours ?? policy.voucherAccessHours : 0;
      const expiresAt = hours > 0 ? new Date(Date.now() + hours * 3_600_000) : null;

      if (sessionAccount && sessionApiKey) {
        const existing = await lock(tx, sessionAccount);
        const credited = BigInt(existing.balance_micros) + amount;
        const ledgerKey = "voucher:" + codeHash + ":" + sessionAccount;
        const { rows: [entry] } = await tx.execute<{ id: string }>(sql`
          INSERT INTO ledger_entries
            (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
          VALUES (${sessionAccount}, 'ADJUSTMENT', ${amount}, 'ADJUSTMENTS', ${credited}, ${ledgerKey},
            ${JSON.stringify({ kind: "VOUCHER_REDEEMED", campaign: voucher.campaign })}::jsonb)
          ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`);
        if (!entry) return { ok: false, reason: "already_redeemed" };
        const guestTrial = trial && !existing.email?.trim();
        if (guestTrial) {
          await tx.execute(sql`UPDATE accounts SET balance_micros = ${credited}, trial_method = 'voucher',
            access_expires_at = ${expiresAt?.toISOString() ?? null}::timestamptz WHERE id = ${sessionAccount}`);
          await tx.execute(sql`INSERT INTO promo_credits (account_id, source, amount_micros)
            VALUES (${sessionAccount}, 'voucher', ${amount})`);
          await recordSlot(tx, "voucher", sessionAccount);
        } else {
          await tx.execute(sql`UPDATE accounts SET balance_micros = ${credited} WHERE id = ${sessionAccount}`);
          if (trial) {
            await tx.execute(sql`INSERT INTO promo_credits (account_id, source, amount_micros)
              VALUES (${sessionAccount}, 'voucher', ${amount})`);
          }
        }
        await tx.execute(sql`UPDATE vouchers SET redemptions = redemptions + 1 WHERE code_hash = ${codeHash}`);
        await tx.execute(sql`INSERT INTO voucher_redemptions (code_hash, account_id, ip_hash)
          VALUES (${codeHash}, ${sessionAccount}, ${ipHash})`);
        return {
          ok: true, api_key: sessionApiKey, handle: existing.handle, balance: credited,
          expires_at: guestTrial ? expiresAt : null, account: sessionAccount, trial: guestTrial,
        };
      }

      const id = randomUUID();
      const key = "sk-refill-" + randomBytes(32).toString("base64url");
      const handle = "guest-" + randomBytes(6).toString("hex");
      await tx.execute(sql`INSERT INTO accounts (id, handle, balance_micros, trial_method, access_expires_at)
        VALUES (${id}, ${handle}, ${amount}, ${trial ? "voucher" : null}, ${expiresAt?.toISOString() ?? null}::timestamptz)`);
      if (trial) {
        await tx.execute(sql`INSERT INTO promo_credits (account_id, source, amount_micros) VALUES (${id}, 'voucher', ${amount})`);
        await recordSlot(tx, "voucher", id);
      }
      await tx.execute(sql`INSERT INTO api_keys (key_hash, account_id, key_prefix)
        VALUES (${hash(key)}, ${id}, ${key.slice(0, 15)})`);
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${id}, 'ADJUSTMENT', ${amount}, 'ADJUSTMENTS', ${amount}, ${"voucher:" + id},
          ${JSON.stringify({ kind: "VOUCHER_REDEEMED", campaign: voucher.campaign })}::jsonb)`);
      await tx.execute(sql`UPDATE vouchers SET redemptions = redemptions + 1 WHERE code_hash = ${codeHash}`);
      await tx.execute(sql`INSERT INTO voucher_redemptions (code_hash, account_id, ip_hash)
        VALUES (${codeHash}, ${id}, ${ipHash})`);
      return { ok: true, api_key: key, handle, balance: amount, expires_at: expiresAt, account: id, trial };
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

  async ensureCodiGiftRecipient(input: {
    recipientEmail: string;
    recipientEmailDigest: string;
    recipientName?: string;
    recipientHandle?: string;
    createdByAccountId?: string;
  }): Promise<import("../ports/services.js").GiftCodiRecipientResult> {
    return this.db.transaction(async (tx) => {
      let recipientId: string | undefined;
      let label: string | undefined;
      const normalizedEmail = input.recipientEmail.trim().toLowerCase();

      if (input.recipientHandle) {
        const { rows: [found] } = await tx.execute<{ id: string; handle: string }>(sql`
          SELECT id, handle FROM accounts WHERE handle = ${input.recipientHandle} AND status <> 'unclaimed'`);
        if (!found) return { ok: false, reason: "handle_not_found" };
        recipientId = found.id;
        label = "@" + found.handle;
      } else {
        const explicitHandle = input.recipientName?.startsWith("@")
          ? input.recipientName.slice(1).trim()
          : undefined;
        if (explicitHandle && /^[a-zA-Z0-9_-]{1,64}$/.test(explicitHandle)) {
          const { rows: [byHandle] } = await tx.execute<{ id: string; handle: string }>(sql`
            SELECT id, handle FROM accounts WHERE handle = ${explicitHandle} AND status <> 'unclaimed'`);
          if (byHandle) {
            recipientId = byHandle.id;
            label = "@" + byHandle.handle;
          }
        }
        if (!recipientId) {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(381498924, hashtext(${input.recipientEmailDigest}))`);
          const { rows: [verified] } = await tx.execute<{ id: string; handle: string }>(sql`
            SELECT l.account_id AS id, a.handle
            FROM account_logins l JOIN accounts a ON a.id = l.account_id
            WHERE l.email_digest = ${input.recipientEmailDigest} AND a.status <> 'unclaimed'`);
          if (verified) {
            recipientId = verified.id;
            label = "@" + verified.handle;
          } else {
            const { rows: [invited] } = await tx.execute<{ id: string; handle: string; display_name: string | null }>(sql`
              SELECT a.id, a.handle, a.display_name FROM gift_recipient_invites i
              JOIN accounts a ON a.id = i.account_id
              WHERE i.email_digest = ${input.recipientEmailDigest} AND i.claimed_at IS NULL`);
            if (invited) {
              recipientId = invited.id;
              label = invited.display_name || input.recipientName || normalizedEmail;
              if (input.recipientName && !invited.display_name) {
                await tx.execute(sql`UPDATE accounts SET display_name = ${input.recipientName} WHERE id = ${invited.id}`);
              }
            }
          }
        }
      }

      if (!recipientId) {
        const invitedId = randomUUID();
        const invitedHandle = "gift-" + randomBytes(8).toString("hex");
        await tx.execute(sql`INSERT INTO accounts
          (id, handle, display_name, email, status, registration_source, balance_micros)
          VALUES (${invitedId}, ${invitedHandle}, ${input.recipientName || null}, ${normalizedEmail},
            'unclaimed', 'gift_voucher', 0)`);
        await tx.execute(sql`INSERT INTO gift_recipient_invites
          (email_digest, account_id, created_by_account_id)
          VALUES (${input.recipientEmailDigest}, ${invitedId}, ${input.createdByAccountId || null})`);
        recipientId = invitedId;
        label = input.recipientName || normalizedEmail;
      }

      return { ok: true, accountId: recipientId, label: label ?? normalizedEmail };
    });
  }

  async issueGiftFromBalance(account: string, input: {
    giftId: string;
    amount: bigint;
    recipientEmail: string;
    recipientEmailDigest?: string;
    recipientName?: string;
    recipientHandle?: string;
    note?: string;
  }): Promise<GiftIssueResult> {
    return this.db.transaction(async (tx) => {
      let recipientId: string | undefined;
      let recipientInvited = false;
      const normalizedEmail = input.recipientEmail.trim().toLowerCase();

      if (input.recipientHandle) {
        const { rows: [found] } = await tx.execute<{ id: string }>(sql`
          SELECT id FROM accounts WHERE handle = ${input.recipientHandle} AND status <> 'unclaimed'`);
        if (!found) return { ok: false, reason: "handle_not_found" };
        if (found.id === account) return { ok: false, reason: "self_gift" };
        recipientId = found.id;
      } else {
        const explicitHandle = input.recipientName?.startsWith("@")
          ? input.recipientName.slice(1).trim()
          : undefined;
        if (explicitHandle && /^[a-zA-Z0-9_-]{1,64}$/.test(explicitHandle)) {
          const { rows: [byHandle] } = await tx.execute<{ id: string }>(sql`
            SELECT id FROM accounts WHERE handle = ${explicitHandle} AND status <> 'unclaimed'`);
          if (byHandle) {
            if (byHandle.id === account) return { ok: false, reason: "self_gift" };
            recipientId = byHandle.id;
          }
        }
        if (!recipientId && input.recipientEmailDigest) {
          await tx.execute(sql`SELECT pg_advisory_xact_lock(381498924, hashtext(${input.recipientEmailDigest}))`);
          const { rows: [verified] } = await tx.execute<{ id: string }>(sql`
            SELECT account_id AS id FROM account_logins WHERE email_digest = ${input.recipientEmailDigest}`);
          if (verified) {
            if (verified.id === account) return { ok: false, reason: "self_gift" };
            recipientId = verified.id;
          } else {
            const { rows: [invited] } = await tx.execute<{ id: string }>(sql`
              SELECT account_id AS id FROM gift_recipient_invites
              WHERE email_digest = ${input.recipientEmailDigest} AND claimed_at IS NULL`);
            if (invited) {
              recipientId = invited.id;
              recipientInvited = true;
            }
          }
        }
      }

      // Lock accounts in deterministic UUID order to avoid deadlocks under concurrent gifts.
      let sender: AccountRow & { email?: string | null; display_name?: string | null; status?: string };
      let recipient: (AccountRow & { display_name?: string | null; status?: string }) | undefined;
      if (recipientId && recipientId < account) {
        recipient = await lock(tx, recipientId);
        sender = await lock(tx, account);
      } else {
        sender = await lock(tx, account);
        if (recipientId) recipient = await lock(tx, recipientId);
      }

      if (!input.recipientHandle && sender.email?.trim().toLowerCase() === normalizedEmail) {
        return { ok: false, reason: "self_gift" };
      }

      await tx.execute(sql`DELETE FROM reservations WHERE account_id = ${account} AND expires_at <= now()`);
      const senderBalance = BigInt(sender.balance_micros);
      const available = senderBalance - await outstanding(tx, account);
      if (available < input.amount) {
        return { ok: false, reason: "insufficient_balance", balance: senderBalance };
      }

      // If the recipient does not have an account yet, create an unclaimed gift-voucher account
      // so the balance waits safely until they sign in with this email.
      if (!recipient && input.recipientEmailDigest) {
        const invitedId = randomUUID();
        const invitedHandle = "gift-" + randomBytes(8).toString("hex");
        await tx.execute(sql`INSERT INTO accounts
          (id, handle, display_name, email, status, registration_source, balance_micros)
          VALUES (${invitedId}, ${invitedHandle}, ${input.recipientName || null}, ${normalizedEmail},
            'unclaimed', 'gift_voucher', 0)`);
        await tx.execute(sql`INSERT INTO gift_recipient_invites
          (email_digest, account_id, created_by_account_id)
          VALUES (${input.recipientEmailDigest}, ${invitedId}, ${account})`);
        recipient = await lock(tx, invitedId);
        recipientInvited = true;
      } else if (recipient && recipientInvited && input.recipientName && !recipient.display_name) {
        await tx.execute(sql`UPDATE accounts SET display_name = ${input.recipientName} WHERE id = ${recipient.id}`);
        recipient = { ...recipient, display_name: input.recipientName };
      }

      const senderAfter = senderBalance - input.amount;
      await tx.execute(sql`INSERT INTO ledger_entries
        (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key, metadata_json)
        VALUES (${account}, 'ADJUSTMENT', ${-input.amount}, 'ADJUSTMENTS', ${senderAfter},
          ${"gift:out:" + input.giftId},
          ${JSON.stringify({
            kind: "GIFT_CERTIFICATE_SENT",
            gift_id: input.giftId,
            recipient_handle: recipientInvited ? null : (recipient?.handle ?? null),
            recipient_name: input.recipientName || null,
            recipient_invited: recipientInvited,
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
              recipient_name: input.recipientName || null,
              note: input.note || null,
            })}::jsonb)`);
        await tx.execute(sql`UPDATE accounts SET balance_micros = ${recipientAfter} WHERE id = ${recipient.id}`);
        if (!recipientInvited) {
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
      }

      return {
        ok: true,
        senderHandle: sender.handle,
        balance: senderAfter,
        recipientHandle: recipientInvited ? undefined : recipient?.handle,
        recipientName: input.recipientName || recipient?.display_name || undefined,
        recipientInvited,
      };
    });
  }

  // ---- Admin Console (append-only ledger: only INSERT into ledger_entries, never UPDATE/DELETE) ----

  async adminPeriod() {
    const { rows } = await this.db.execute<{ started_at: string }>(sql`SELECT started_at FROM admin_period`);
    return rows[0]?.started_at ?? null;
  }

  async adminListAccounts(input: { current?: boolean; search?: string; limit: number; offset: number }): Promise<AdminListResult<AdminAccount>> {
    const term = input.search?.trim() ? `%${input.search.trim().toLowerCase()}%` : undefined;
    const where = sql`WHERE (${term ? sql`lower(a.handle) LIKE ${term} OR lower(COALESCE(a.email,'')) LIKE ${term}
      OR lower(COALESCE(a.display_name,'')) LIKE ${term} OR a.id::text = ${input.search!.trim()}` : sql`TRUE`})
      AND (${input.current ? sql`a.created_at >= COALESCE((SELECT started_at FROM admin_period), '-infinity')` : sql`TRUE`})`;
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

  async adminListVouchers(input: { current?: boolean; search?: string; status?: string; campaign?: string; limit: number; offset: number }): Promise<AdminListResult<AdminVoucher>> {
    const term = input.search?.trim() ? `%${input.search.trim().toLowerCase()}%` : undefined;
    const combined = sql`WHERE (${input.current ? sql`v.created_at >= COALESCE((SELECT started_at FROM admin_period), '-infinity')` : sql`TRUE`}) AND (${term ? sql`lower(v.campaign) LIKE ${term} OR lower(v.code_hash) LIKE ${term}` : sql`TRUE`})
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
      // Free the early-access slots the burned redemptions took (one per method when capped),
      // or a trial voucher would stay slot_taken even at 0 redemptions.
      await tx.execute(sql`DELETE FROM early_access_slots WHERE account_id IN
        (SELECT account_id FROM voucher_redemptions WHERE code_hash = ${before.code_hash})`);
      const { rowCount } = await tx.execute(sql`
        DELETE FROM voucher_redemptions WHERE code_hash = ${before.code_hash}`);
      const { rows: [row] } = await tx.execute<AdminVoucherRow>(sql`
        UPDATE vouchers SET redemptions = 0, status = 'active',
          expires_at = now() + interval '14 days'
        WHERE code_hash = ${before.code_hash} RETURNING *`);
      return { ok: true, voucher: toAdminVoucher(row!), clearedRedemptions: rowCount ?? 0 };
    });
  }

  async adminListCharges(input: { current?: boolean; status?: string; type?: string; limit: number; offset: number }): Promise<AdminListResult<AdminCharge>> {
    const effective = sql`CASE WHEN c.status = 'PENDING' AND c.expires_at <= now() THEN 'EXPIRED' ELSE c.status END`;
    const where = sql`WHERE (${input.status === "OPEN" ? sql`${effective} IN ('PENDING', 'CREATING')`
        : input.status ? sql`${effective} = ${input.status}` : sql`TRUE`})
      AND (${input.type ? sql`c.kind = ${input.type}` : sql`TRUE`})
      AND (${input.current ? sql`GREATEST(c.created_at, c.paid_at) >= COALESCE((SELECT started_at FROM admin_period), '-infinity')` : sql`TRUE`})`;
    const { rows } = await this.db.execute<AdminCharge & { created_at: string | null }>(sql`
      SELECT c.id, c.account_id, a.handle, c.pey_charge_id, c.method, c.kind, c.kind AS type,
        c.amount_micros, ${effective} AS status, c.supporter_name, c.supporter_note,
        c.created_at, c.paid_at
      FROM codi_charges c LEFT JOIN accounts a ON a.id = c.account_id ${where}
      ORDER BY c.created_at DESC LIMIT ${input.limit} OFFSET ${input.offset}`);
    const { rows: [count] } = await this.db.execute<{ total: string }>(sql`
      SELECT count(*) AS total FROM codi_charges c ${where}`);
    return {
      rows: rows.map((r) => ({ ...r, amount_mxn: money(BigInt(r.amount_micros)),
        created_at: r.created_at ? new Date(r.created_at).toISOString() : null,
        paid_at: r.paid_at ? new Date(r.paid_at).toISOString() : null })),
      total: Number(count?.total ?? 0),
    };
  }

  async adminListLedger(input: { current?: boolean; account?: string; type?: string; limit: number; offset: number }): Promise<AdminListResult<AdminLedgerEntry>> {
    const isUuid = input.account ? /^[0-9a-f-]{36}$/i.test(input.account) : false;
    const { rows } = await this.db.execute<AdminLedgerEntry>(sql`
      SELECT l.id, l.account_id, a.handle, l.type, l.amount_micros, l.balance_after_micros,
        l.idempotency_key, l.metadata_json AS metadata, l.created_at
      FROM ledger_entries l LEFT JOIN accounts a ON a.id = l.account_id
      WHERE (${input.current ? sql`l.created_at >= COALESCE((SELECT started_at FROM admin_period), '-infinity')` : sql`TRUE`})
        AND (${input.type ? sql`l.type = ${input.type}` : sql`TRUE`})
        AND (${input.account ? (isUuid ? sql`l.account_id = ${input.account}::uuid` : sql`a.handle = ${input.account.replace(/^@/, "")}`) : sql`TRUE`})
      ORDER BY l.id DESC LIMIT ${input.limit} OFFSET ${input.offset}`);
    const { rows: [count] } = await this.db.execute<{ total: string }>(sql`
      SELECT count(*) AS total FROM ledger_entries l LEFT JOIN accounts a ON a.id = l.account_id
      WHERE (${input.current ? sql`l.created_at >= COALESCE((SELECT started_at FROM admin_period), '-infinity')` : sql`TRUE`})
        AND (${input.type ? sql`l.type = ${input.type}` : sql`TRUE`})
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

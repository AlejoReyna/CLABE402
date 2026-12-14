import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { PostgresStore } from "../adapters/postgres.js";
import { apiError } from "../application/chat.js";
import {
  adjustInput, adjustmentMicros, createAccountInput, createVoucherInput, updateAccountInput, updateVoucherInput, voucherAmountMicros,
} from "../domain/admin.js";
import { decimal, money } from "../domain/money.js";
import { newVoucherCode } from "../domain/voucher.js";
import type { Charges } from "../application/charges.js";
import type { AdminOtpNotifier } from "../ports/services.js";
import type { AuditStore } from "../adapters/audit-store.js";

type AdminDeps = {
  store: PostgresStore;
  charges?: Charges;
  /** ADMIN_API_KEY (falls back to legacy ADMIN_TOKEN). Unset = all /v1/admin/* routes answer 404. */
  adminKey?: string;
  /** ADMIN_2FA_EMAIL: bandeja fija del OTP. Con ella, la llave sola ya no autoriza datos (solo login). */
  adminOtpEmail?: string;
  /** Envia el codigo OTP por correo; sin el, /auth/request-code responde 503. */
  adminOtpNotifier?: AdminOtpNotifier;
  gpuStatus?: () => Promise<import("../domain/gpu-status.js").GpuStatus>;
  primaryModelId: string;
  allowTestCent: boolean;
  minChatReserveMxn: string;
  warmupStatus: () => { status: "warming" | "ready"; checked_at: string | null };
  triggerWarmup: () => void;
  /** Read-only jury links (/v1/audit). Unset = the Auditores routes answer 404. */
  audit?: AuditStore;
};

/** Jury links last until the end of judging by default (Dec 20 2026, 23:59:59 in Mexico City), 30 days at most. */
export const AUDITOR_DEFAULT_EXPIRY = new Date("2026-12-21T05:59:59Z");
const AUDITOR_MAX_DAYS = 30;

const pagination = (c: Context) => {
  const limit = Math.min(200, Math.max(1, Number(c.req.query("limit") ?? 50) || 50));
  const offset = Math.max(0, Number(c.req.query("offset") ?? 0) || 0);
  return { limit, offset };
};
const idLike = z.string().trim().min(1).max(200);
const chargeKinds = new Set(["SELF_TOPUP", "FUND_MY_TOKENS", "VOUCHER_FUND"]);
const ledgerTypes = new Set(["TOPUP_CODI", "USAGE_LLM", "ADJUSTMENT", "ADMIN_ADJUST"]);
const chargeStatuses = new Set(["OPEN", "CREATING", "PENDING", "PAID", "FAILED", "EXPIRED"]);

function clientIp(c: Context) {
  const ip = c.req.header("X-Forwarded-For")?.split(",").map((value) => value.trim()).find((value) => isIP(value));
  return ip ? createHash("sha256").update(ip).digest("hex").slice(0, 16) : "unknown";
}

const OTP_TTL_MS = 10 * 60_000;
const SESSION_TTL_MS = 12 * 3_600_000;
const maskEmail = (email: string) => {
  const [local, domain] = email.split("@");
  return `${local?.[0] ?? ""}***@${domain ?? ""}`;
};

export function createAdminRouter(deps: AdminDeps) {
  const { store } = deps;
  const app = new Hono();
  // Timing-safe bearer check: hash both sides to fixed-length digests, then timingSafeEqual.
  const keyDigest = deps.adminKey ? createHash("sha256").update(deps.adminKey).digest() : undefined;
  const bearerOf = (c: Context) => /^Bearer (\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
  const isAdmin = (c: Context) => {
    const given = bearerOf(c);
    return Boolean(keyDigest && given && timingSafeEqual(createHash("sha256").update(given).digest(), keyDigest));
  };
  const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
  // 2FA estricto cuando hay correo configurado: la llave sola nunca basta para datos.
  // Sin correo (solo tests/dev sin env; config() lo impide en produccion) rige el modo legado.
  const otpEnabled = Boolean(deps.adminOtpEmail);
  const sessionHash = (token: string) => sha256Hex(deps.adminOtpEmail + ":" + token);
  const matchesEmail = (email: string) => timingSafeEqual(
    Buffer.from(sha256Hex(email.trim().toLowerCase())), Buffer.from(sha256Hex(deps.adminOtpEmail!.toLowerCase())));
  const otpHashOf = (code: string) =>
    createHmac("sha256", deps.adminKey!).update(`${deps.adminOtpEmail}:${code}`).digest("hex");
  app.use("*", async (c, next) => {
    if (!keyDigest) return apiError(404, "not_found", "No encontrado.");
    if (!await store.rate("admin:ip:" + clientIp(c), 600, 3600)) {
      return apiError(429, "rate_limit", "Demasiadas solicitudes. Intenta en un momento.");
    }
    // El acceso requiere el correo autorizado y su código de un solo uso.
    if (c.req.path.endsWith("/auth/request-code") || c.req.path.endsWith("/auth/verify-code")) {
      c.header("Cache-Control", "no-store");
      return next();
    }
    const token = bearerOf(c);
    const authed = token ? (otpEnabled ? await store.adminSessionValid(sessionHash(token)) : isAdmin(c)) : false;
    if (!authed) {
      return apiError(401, otpEnabled ? "invalid_session" : "invalid_admin_key",
        otpEnabled ? "Sesión inválida o expirada. Inicia sesión de nuevo." : "Clave de administración inválida.");
    }
    c.header("Cache-Control", "no-store");
    await next();
  });

  // ---- Acceso por correo: codigo OTP (10 min, un uso) -> sesion de 12 h ----
  app.post("/auth/request-code", async (c) => {
    if (!otpEnabled) return apiError(409, "2fa_not_configured", "El servidor no tiene el 2FA por correo configurado (ADMIN_2FA_EMAIL).");
    if (!await store.rate("admin-otp:ip:" + clientIp(c), 5, 3600)) {
      return apiError(429, "rate_limit", "Demasiados códigos pedidos. Intenta en un momento.");
    }
    const input = z.object({ email: z.string().trim().email().max(254) }).strict().safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_email", "Escribe tu correo.");
    const response = { sent: true, email_masked: maskEmail(input.data.email), expires_in_minutes: OTP_TTL_MS / 60_000 };
    if (!matchesEmail(input.data.email)) return c.json(response, 202);
    if (!await store.rate("admin-otp:email", 3, 3600)) {
      return apiError(429, "rate_limit", "Demasiados códigos pedidos a tu correo. Intenta en una hora.");
    }
    if (!deps.adminOtpNotifier) return apiError(503, "email_unavailable", "El correo del 2FA no está configurado en el servidor.");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await store.createAdminOtp(deps.adminOtpEmail!, otpHashOf(code), new Date(Date.now() + OTP_TTL_MS));
    const sent = await deps.adminOtpNotifier.sendAdminOtp({ to: deps.adminOtpEmail!, code, expiresMinutes: OTP_TTL_MS / 60_000 });
    if (!sent) return apiError(502, "email_unavailable", "No se pudo enviar el código por correo. Intenta de nuevo en un momento.");
    return c.json(response, 202);
  });

  app.post("/auth/verify-code", async (c) => {
    if (!otpEnabled) return apiError(409, "2fa_not_configured", "El servidor no tiene el 2FA por correo configurado (ADMIN_2FA_EMAIL).");
    const input = z.object({ email: z.string().trim().email().max(254), code: z.string().regex(/^\d{6}$/) }).strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_code", "Escribe el código de 6 dígitos que llegó a tu correo.");
    if (!await store.rate("admin-otp-verify:ip:" + clientIp(c), 20, 3600)) {
      return apiError(429, "rate_limit", "Demasiados intentos. Intenta en un momento.");
    }
    if (!matchesEmail(input.data.email) || !await store.consumeAdminOtp(deps.adminOtpEmail!, otpHashOf(input.data.code))) {
      return apiError(401, "invalid_code", "Código inválido o expirado. Tras cinco intentos solicita otro.");
    }
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await store.createAdminSession(sessionHash(token), expiresAt);
    return c.json({ session_token: token, expires_at: expiresAt.toISOString() });
  });

  app.post("/auth/logout", async (c) => {
    const token = bearerOf(c);
    if (token) await store.revokeAdminSession(sessionHash(token)).catch(() => undefined);
    return c.json({ ok: true });
  });

  app.get("/accounts", async (c) => {
    const { limit, offset } = pagination(c);
    const result = await store.adminListAccounts({ current: c.req.query("period") === "current", search: c.req.query("search") || c.req.query("q"), limit, offset });
    return c.json({ data: result.rows, total: result.total, limit, offset });
  });

  app.post("/accounts", async (c) => {
    const input = createAccountInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa handle, nombre, correo, routing y estado.");
    try {
      const created = await store.adminCreateAccount(input.data);
      return c.json(created, 201);
    } catch {
      return apiError(409, "handle_taken", "Ese handle ya existe.");
    }
  });

  app.patch("/accounts/:id", async (c) => {
    const id = idLike.safeParse(c.req.param("id"));
    const input = updateAccountInput.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !input.success) return apiError(400, "invalid_request", "Revisa nombre, correo, routing y estado.");
    const found = await store.adminUpdateAccount(id.data, input.data);
    return found ? c.json(found) : apiError(404, "not_found", "No se encontró esta cuenta.");
  });

  app.post("/accounts/:id/adjust", async (c) => {
    const id = idLike.safeParse(c.req.param("id"));
    const input = adjustInput.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !input.success) return apiError(400, "invalid_request", "Envía amount_micros (entero) o amount_mxn.");
    let amount: bigint;
    try { amount = adjustmentMicros(input.data); } catch { return apiError(400, "invalid_amount", "Monto inválido."); }
    if (amount === 0n) return apiError(400, "invalid_amount", "El ajuste no puede ser cero.");
    const result = await store.adminAdjust(id.data, amount, input.data.reason, input.data.idempotency_key);
    if (!result.ok && result.reason === "not_found") return apiError(404, "not_found", "No se encontró esta cuenta.");
    if (!result.ok && result.reason === "insufficient_balance") {
      return apiError(422, "insufficient_balance", "El ajuste dejaría el saldo negativo.", {
        balance_mxn: result.balance_micros ? money(BigInt(result.balance_micros)) : undefined,
        balance_micros: result.balance_micros,
      });
    }
    if (!result.ok) return apiError(400, "invalid_amount", "Monto inválido.");
    return c.json({ ...result, amount_mxn: money(amount) }, 201);
  });

  app.get("/vouchers", async (c) => {
    const { limit, offset } = pagination(c);
    const result = await store.adminListVouchers({ current: c.req.query("period") === "current",
      search: c.req.query("search") || c.req.query("q"),
      status: c.req.query("status") || undefined,
      campaign: c.req.query("campaign") || undefined,
      limit, offset,
    });
    return c.json({ data: result.rows, total: result.total, limit, offset });
  });

  // Unified create: legacy paid batches ({count, amount_mxn, uses, days, method, phone_mx}) keep their
  // CoDi-backed behaviour; console creates ({amount_mxn, campaign, max_redemptions, ...} without method)
  // are free vouchers stored hashed, codes returned once.
  const mintInput = z.object({
    count: z.number().int().min(1).max(100),
    amount_mxn: z.number().min(1).max(100).multipleOf(0.01),
    uses: z.number().int().min(1).max(10).default(1),
    days: z.number().int().min(1).max(90).default(14),
    campaign: z.string().regex(/^[\w-]{1,40}$/).default("amigos"),
    method: z.enum(["qr", "push"]).default("qr"),
    phone_mx: z.string().regex(/^\d{10}$/).optional(),
  }).strict().refine((v) => (v.method === "push") === Boolean(v.phone_mx));

  app.post("/vouchers", async (c) => {
    const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
    const legacyPaid = Boolean(body && ("method" in body || body.phone_mx || "uses" in body ||
      ("count" in body && typeof body.amount_mxn === "number" && !("max_redemptions" in body))));
    if (legacyPaid) {
      if (!deps.charges) return apiError(503, "charges_unavailable", "Cobros no configurados.");
      const input = mintInput.safeParse(body);
      if (!input.success) return apiError(400, "invalid_request", "Revisa count, amount_mxn, uses, days, method y phone_mx.");
      const total = Math.round(input.data.count * input.data.amount_mxn * input.data.uses * 100) / 100;
      if (total < 20 || total > 2000) return apiError(400, "invalid_total", "El cobro total debe estar entre $20 y $2000 MXN.");
      const codes = Array.from({ length: input.data.count }, newVoucherCode);
      const charge = await deps.charges.create(await store.voucherPayerAccount(), {
        method: input.data.method, amount_mxn: total, phone_mx: input.data.phone_mx,
      }, undefined, true);
      await store.createVouchers({
        codes: codes.map((code) => code.normalized), campaign: input.data.campaign,
        amount: decimal(String(input.data.amount_mxn)), maxRedemptions: input.data.uses,
        expiresAt: new Date(Date.now() + input.data.days * 86_400_000), chargeId: charge.id,
      });
      return c.json({
        charge, total_mxn: total.toFixed(2), vouchers: codes.length, uses: input.data.uses,
        codes: codes.map((code) => code.display),
      }, 201);
    }
    const input = createVoucherInput.safeParse(body);
    if (!input.success) return apiError(400, "invalid_request", "Revisa amount_mxn, campaign, usos y expiración.");
    const uses = input.data.max_redemptions ?? input.data.uses ?? 1;
    const codes = Array.from({ length: input.data.count }, newVoucherCode);
    const expiresAt = input.data.expires_at ? new Date(input.data.expires_at)
      : new Date(Date.now() + (input.data.days ?? 14) * 86_400_000);
    await store.createVouchers({
      codes: codes.map((code) => code.normalized), campaign: input.data.campaign,
      amount: voucherAmountMicros(input.data.amount_mxn), maxRedemptions: uses, expiresAt,
      ...(input.data.access_hours !== undefined ? { accessHours: input.data.access_hours } : {}),
    });
    return c.json({
      codes: codes.map((code) => code.display), campaign: input.data.campaign,
      amount_mxn: money(voucherAmountMicros(input.data.amount_mxn)), uses, expires_at: expiresAt.toISOString(),
    }, 201);
  });

  app.patch("/vouchers/:id", async (c) => {
    const id = idLike.safeParse(c.req.param("id"));
    const input = updateVoucherInput.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !input.success) return apiError(400, "invalid_request", "Revisa estado, usos o campaña.");
    const found = await store.adminUpdateVoucher(id.data, input.data);
    if (!found) return apiError(404, "not_found", "No se encontró este voucher.");
    return c.json(found);
  });

  // Reset a burned operator voucher (free or CoDi-funded): usable again from any network.
  // Gift vouchers are refused — their amount already left the sender and expiry would refund it.
  app.post("/vouchers/:id/reset", async (c) => {
    const id = idLike.safeParse(c.req.param("id"));
    if (!id.success) return apiError(400, "invalid_request", "Revisa el identificador del voucher.");
    const result = await store.adminResetVoucher(id.data);
    if (!result.ok && result.reason === "not_found") return apiError(404, "not_found", "No se encontró este voucher.");
    if (!result.ok) return apiError(409, "voucher_is_gift", "Un voucher de regalo no se puede resetear: el monto ya salió del remitente. Crea uno nuevo.");
    return c.json({ ...result.voucher, cleared_redemptions: result.clearedRedemptions });
  });

  // Legacy lookup used by paid-voucher batches: GET /v1/admin/vouchers/:chargeId -> {status}
  app.get("/vouchers/:chargeId", async (c) => {
    const id = z.string().uuid().safeParse(c.req.param("chargeId"));
    const found = id.success ? await store.getCharge(id.data) : null;
    if (!found) return apiError(404, "not_found", "No se encontró este cobro.");
    return c.json({ status: found.status });
  });

  app.get("/charges", async (c) => {
    const { limit, offset } = pagination(c);
    const rawType = (c.req.query("type") || c.req.query("kind") || "").trim();
    const type = rawType === "FUND_MY_TOKENS" || rawType === "Fund My Tokens" ? "FUND_MY_TOKENS"
      : chargeKinds.has(rawType) ? rawType : undefined;
    const rawStatus = (c.req.query("status") || "").trim();
    const result = await store.adminListCharges({ current: c.req.query("period") === "current",
      status: chargeStatuses.has(rawStatus) ? rawStatus : undefined, type, limit, offset,
    });
    return c.json({ data: result.rows, total: result.total, limit, offset });
  });

  app.get("/ledger", async (c) => {
    const { limit, offset } = pagination(c);
    const rawType = (c.req.query("type") || "").trim();
    const result = await store.adminListLedger({ current: c.req.query("period") === "current",
      account: c.req.query("account") || c.req.query("account_id") || c.req.query("handle") || undefined,
      type: ledgerTypes.has(rawType) ? rawType : undefined,
      limit, offset,
    });
    return c.json({ data: result.rows, total: result.total, limit, offset });
  });

  app.get("/config", async (c) => {
    let health: "ok" | "unavailable" = "ok";
    try { await store.health(); } catch { health = "unavailable"; }
    const warmup = deps.warmupStatus();
    const gpu = await deps.gpuStatus?.().catch(() => null);
    return c.json({
      health, gpu: gpu ?? null, period_start: await store.adminPeriod(),
      status: health,
      model: deps.primaryModelId,
      active_model: deps.primaryModelId,
      allow_test_cent: deps.allowTestCent,
      min_chat_reserve_mxn: deps.minChatReserveMxn,
      warmup_status: warmup.status,
      warmup_checked_at: warmup.checked_at,
      environment: "Lightsail · us-east-2",
    });
  });

  app.post("/config/warmup", (c) => {
    deps.triggerWarmup();
    const warmup = deps.warmupStatus();
    return c.json({ status: warmup.status, model: deps.primaryModelId, checked_at: warmup.checked_at }, 202);
  });

  // Errores de la API agrupados (tabla request_errors, sin texto ni cuentas). ?hours=24 por defecto, máximo 30 días.
  app.get("/errors", async (c) => {
    const hours = Math.min(720, Math.max(1, Number(c.req.query("hours") ?? 24) || 24));
    const rows = await store.adminErrorSummary(hours);
    return c.json({ hours, total: rows.reduce((sum, row) => sum + row.count, 0), rows });
  });

  // ---- Enlaces de auditor para el jurado (solo lectura, /v1/audit) ----
  app.get("/auditors", async (c) => {
    if (!deps.audit) return apiError(404, "not_found", "No encontrado.");
    return c.json({ items: await deps.audit.listGrants() });
  });

  app.post("/auditors", async (c) => {
    if (!deps.audit) return apiError(404, "not_found", "No encontrado.");
    const input = z.object({
      label: z.string().trim().min(1).max(60),
      expires_at: z.string().datetime({ offset: true }).optional(),
    }).strict().safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_auditor", "Escribe un nombre de 1 a 60 caracteres.");
    const fallback = AUDITOR_DEFAULT_EXPIRY.getTime() > Date.now() ? AUDITOR_DEFAULT_EXPIRY : new Date(Date.now() + 7 * 86_400_000);
    const expiresAt = input.data.expires_at ? new Date(input.data.expires_at) : fallback;
    if (expiresAt.getTime() <= Date.now() || expiresAt.getTime() > Date.now() + AUDITOR_MAX_DAYS * 86_400_000) {
      return apiError(400, "invalid_expiry", `La caducidad debe estar entre ahora y ${AUDITOR_MAX_DAYS} días.`);
    }
    const grant = await deps.audit.createGrant(input.data.label, expiresAt);
    // The secret travels in the URL fragment, which browsers never send to the server or put in logs.
    return c.json({ id: grant.id, label: input.data.label, expires_at: expiresAt.toISOString(),
      link_path: "/auditoria/#g=" + grant.secret }, 201);
  });

  app.post("/auditors/:id/revoke", async (c) => {
    if (!deps.audit) return apiError(404, "not_found", "No encontrado.");
    const id = z.string().uuid().safeParse(c.req.param("id"));
    if (!id.success || !await deps.audit.revokeGrant(id.data)) return apiError(404, "not_found", "No existe ese enlace activo.");
    return c.json({ ok: true });
  });

  app.get("/auditors/:id/log", async (c) => {
    if (!deps.audit) return apiError(404, "not_found", "No encontrado.");
    const id = z.string().uuid().safeParse(c.req.param("id"));
    if (!id.success) return apiError(404, "not_found", "No existe ese enlace.");
    return c.json({ items: await deps.audit.grantLog(id.data) });
  });

  return app;
}

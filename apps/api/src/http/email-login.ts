import { createHash, randomInt } from "node:crypto";
import { isIP } from "node:net";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { PostgresStore } from "../adapters/postgres.js";
import { apiError } from "../application/chat.js";
import type { LoginCodeNotifier } from "../ports/services.js";

/**
 * Entrada a la plataforma con correo: correo -> código de 6 dígitos (10 min, un uso, 5 intentos) -> llave de la
 * plataforma (sk-refill-…). Es el mismo proceso que el panel admin, pero con tablas, digests y correo propios:
 * la llave que entrega solo abre el chat y la API (/v1/*), con saldo 0, y el panel admin nunca la acepta
 * (admin solo acepta sus sesiones de admin_sessions). No prende la GPU ni regala saldo.
 */
export type EmailLoginDeps = {
  store: PostgresStore;
  /** HMAC con la llave del servidor (Charges.recipientKey): digests del correo y del código. */
  digest: (value: string) => string;
  notifier?: LoginCodeNotifier;
  /** EMAIL_LOGIN_ENABLED. Apagado = estas rutas responden 404. */
  enabled: boolean;
  /** Cuentas nuevas por red (IP con hash) en 24 h. Entrar a una cuenta que ya existe no cuenta. */
  signupsPerIpDaily: number;
  /** Saldo inicial (en micro-pesos) para cuentas nuevas creadas por correo. 0 = sin saldo inicial. */
  welcomeMicros?: bigint;
  /** Con INVITE_REQUIRED, la entrada deja la misma cookie HttpOnly que un voucher. */
  onSession?: (c: Context, apiKey: string) => void;
};

export const EMAIL_CODE_TTL_MS = 10 * 60_000;

function clientIp(c: Context) {
  const ip = c.req.header("X-Forwarded-For")?.split(",").map((value) => value.trim()).find((value) => isIP(value));
  return ip ? createHash("sha256").update(ip).digest("hex").slice(0, 16) : "unknown";
}

const maskEmail = (email: string) => {
  const [local, domain] = email.split("@");
  return `${local?.[0] ?? ""}***@${domain ?? ""}`;
};

const emailSchema = z.string().trim().toLowerCase().email().max(254);
const requestInput = z.object({ email: emailSchema }).strict();
const verifyInput = z.object({ email: emailSchema, code: z.string().trim().regex(/^\d{6}$/) }).strict();
const limited = (message = "Demasiadas solicitudes. Intenta en un momento.") => apiError(429, "rate_limit", message);

export function createEmailLoginRouter(deps: EmailLoginDeps) {
  const { store } = deps;
  const app = new Hono();
  const emailDigest = (email: string) => deps.digest("login-email:" + email);
  const codeHash = (digest: string, code: string) => deps.digest("login-code:" + digest + ":" + code);

  app.use("*", async (c, next) => {
    if (!deps.enabled) return apiError(404, "not_found", "No encontrado.");
    c.header("Cache-Control", "no-store");
    await next();
  });

  app.post("/request-code", async (c) => {
    const ip = clientIp(c);
    if (!await store.rate("email-code:ip:" + ip, 20, 3600) || !await store.rate("email-code:global", 300, 3600)) return limited();
    const input = requestInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_email", "Escribe un correo válido.");
    const digest = emailDigest(input.data.email);
    if (!await store.rate("email-code:email:" + digest, 3, 3600)) {
      return limited("Ya pedimos varios códigos para este correo. Revisa tu bandeja o intenta en una hora.");
    }
    if (!deps.notifier) return apiError(503, "email_unavailable", "El envío de códigos por correo no está configurado.");
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    await store.createUserLoginCode(digest, codeHash(digest, code), new Date(Date.now() + EMAIL_CODE_TTL_MS));
    const sent = await deps.notifier.sendLoginCode({ to: input.data.email, code, expiresMinutes: EMAIL_CODE_TTL_MS / 60_000 });
    if (!sent) return apiError(502, "email_unavailable", "No se pudo enviar el código por correo. Intenta de nuevo en un momento.");
    return c.json({ sent: true, email_masked: maskEmail(input.data.email), expires_in_minutes: EMAIL_CODE_TTL_MS / 60_000 }, 202);
  });

  app.post("/verify-code", async (c) => {
    const ip = clientIp(c);
    if (!await store.rate("email-verify:ip:" + ip, 20, 3600)) return limited("Demasiados intentos. Intenta en un momento.");
    const input = verifyInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_code", "Escribe el código de 6 dígitos que llegó a tu correo.");
    const digest = emailDigest(input.data.email);
    // A new account counts against this network's daily cap. Checked before the code is spent, so a person who hits
    // the cap keeps their code; entering an account that already exists is never capped.
    if (!await store.emailLoginAccount(digest) && await store.emailSignupsFromIp(ip) >= deps.signupsPerIpDaily) {
      return apiError(429, "email_signup_ip_limit", "Desde esta red ya se abrieron suficientes cuentas hoy. Intenta mañana.");
    }
    if (!await store.consumeUserLoginCode(digest, codeHash(digest, input.data.code))) {
      return apiError(401, "invalid_code", "Código inválido o vencido. Tras cinco intentos pide otro.");
    }
    const outcome = await store.emailLogin(digest, input.data.email, ip, deps.welcomeMicros ?? 0n);
    if (!outcome.ok) return apiError(403, "account_paused", "Esta cuenta está pausada.");
    deps.onSession?.(c, outcome.api_key);
    const account = await store.snapshot(outcome.account);
    return c.json({
      api_key: outcome.api_key, handle: outcome.handle, balance_mxn: account.balance_mxn, created: outcome.created,
    }, outcome.created ? 201 : 200);
  });

  return app;
}

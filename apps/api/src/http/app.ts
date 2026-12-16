import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { getCookie, setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  createChargeInput, fundHandle, fundInput, giftCertificateInput, giftCodiInput, giftVoucherInput, routingInput, threadInput, threadSessionId,
} from "@refillmx/shared";
import type { PostgresStore } from "../adapters/postgres.js";
import type { Charges } from "../application/charges.js";
import { GiftCertificates } from "../application/gifts.js";
import { GiftVouchers } from "../application/gift-vouchers.js";
import type { PaymentWebhook } from "../application/webhook.js";
import { apiError } from "../application/chat.js";
import type { ChatGateway } from "../application/chat.js";
import { createChatInput, defaultMaxCompletionTokens, modelOutputLimit, outputBudget } from "../domain/chat.js";
import { createResponsesInput, toChatRequest } from "../domain/responses.js";
import {
  createMessagesInput, messagesToChat, nativeMaxUsesOf, toAnthropicError, webSearchShortcutQuery,
} from "../domain/messages.js";
import { fitsContext, modelRoutingStrategy } from "../domain/model-routing.js";
import { redeemInput } from "../domain/voucher.js";
import { gateCookie, inviteGate, robotsTxt } from "./gate.js";
import { docsHostSite } from "./docs-site.js";
import { createAdminRouter } from "./admin.js";
import { createAuditRouter } from "./audit.js";
import type { AuditGpuStatus } from "./audit.js";
import { createEmailLoginRouter } from "./email-login.js";
import { ChatThreadStore, threadBody } from "../adapters/chat-threads.js";
import { money } from "../domain/money.js";
import { decimal } from "../domain/money.js";
import { ActiveSeats, InflightGate, releaseWhenDone } from "../domain/capacity.js";
import type { SeatPolicy, SeatRefusal } from "../domain/capacity.js";
import type { catalog } from "../domain/catalog.js";
import { defaultTopupPricingPolicy, pesosToMicros, resolveTopupPricing, topupTiersFor } from "../domain/promo.js";
import type { TopupPricingPolicy, TrialInfo } from "../domain/promo.js";
import { chatCatalog, chatVisible } from "../domain/chat-catalog.js";
import type { ChatModelPolicy } from "../domain/chat-catalog.js";

type Model = ReturnType<typeof catalog>[number];
import type { ChatRequest } from "../ports/services.js";
import type { GpuStatus } from "../domain/gpu-status.js";

type Deps = {
  store: PostgresStore;
  charges: Charges;
  chat: ChatGateway;
  webhook: PaymentWebhook;
  gifts?: GiftCertificates;
  giftVouchers?: GiftVouchers;
  models: ReturnType<typeof catalog>;
  warmup?: () => Promise<boolean>;
  /** Estado público de la GPU propia (apagada, arrancando, atorada…). Nunca la prende ni cobra. */
  gpuStatus?: () => Promise<GpuStatus>;
  /** GPU que lee la vista del jurado (la de Cloud Run si hay una). Sin él, usa gpuStatus. Nunca la prende. */
  auditGpuStatus?: () => Promise<AuditGpuStatus>;
  maxCompletionTokens?: number;
  publicOrigin?: string;
  /** Extra browser origins allowed by CORS on /v1/*, e.g. the static voucher terminal. */
  terminalOrigins?: string[];
  /** Max voucher redemptions per network (hashed IP) in 24 h. */
  voucherPerIpDaily?: number;
  allowTestCent?: boolean;
  /** Offer `npx clabe402 <app>` on the home page (only once the npm package is published). */
  cliNpxEnabled?: boolean;
  /** Hide the site behind a redeemed voucher (see gate.ts). Off by default. */
  inviteRequired?: boolean;
  /** Secret for /v1/admin/*. Without it those routes answer 404. */
  adminToken?: string;
  /** ADMIN_API_KEY for the Admin Console; falls back to adminToken. */
  adminApiKey?: string;
  /** ADMIN_2FA_EMAIL: correo autorizado para obtener sesión por OTP. */
  adminOtpEmail?: string;
  /** Envia el OTP del panel por correo (SES en producción, fake en tests). */
  adminOtpNotifier?: import("../ports/services.js").AdminOtpNotifier;
  /** Extra browser origins allowed by CORS on /v1/admin/* (standalone admin build). */
  adminOrigins?: string[];
  minChatReserveMxn?: string;
  /**
   * Voucher campaigns whose accounts get the priority lane (the judges): their own rate limit, no
   * public in-flight cap on the GPU, and no automatic transfer to a managed provider.
   */
  priorityCampaigns?: string[];
  /** Public in-flight requests on the GPU model, in total and per account. Undefined = no cap. */
  publicGpuInflight?: { total: number; perAccount: number };
  /**
   * Cap on people using the GPU at once (GPU_ACTIVE_USERS_*). One seat pool is reserved for judges
   * (PRIORITY_CAMPAIGNS) and one for the owner's accounts. `models` limits it to those public ids; empty = every model.
   */
  activeSeats?: { policy: SeatPolicy; ownerAccounts: string[]; models: string[] };
  /** Requests per minute for one priority account. */
  priorityRatePerMinute?: number;
  fundPage?: ReturnType<typeof import("@hono/node-server/serve-static").serveStatic>;
  /**
   * Cuentas de prueba (voucher de acceso anticipado o bono de $0.01): solicitudes a la vez y por minuto, tokens de
   * salida por respuesta y si pueden prender la GPU dormida. No activan las GPUs extra (Google).
   */
  trial?: { maxInflight: number; ratePerMinute: number; maxCompletionTokens: number; wakesGpu: boolean };
  /** Cuentas de acceso anticipado por CoDi que puede abrir una red al día. */
  earlyAccessPerIpDaily?: number;
  /** Models the web chat shows (CHAT_VISIBLE_MODELS / CHAT_DEFAULT_MODEL). Empty = the whole catalog. */
  chatModels?: ChatModelPolicy;
  /** Read-only jury access (/v1/audit and the Auditores section of the admin panel). Unset = 404. */
  audit?: import("../adapters/audit-store.js").AuditStore;
  /** Built static docs directory (apps/docs/dist/) served on docsHost before the invite gate. */
  docsDist?: string;
  /** Hostname that serves the static documentation site (defaults to docs.clabe402.xyz). */
  docsHost?: string;
  /**
   * Registro y entrada a la plataforma con correo y código (EMAIL_LOGIN_ENABLED). Cuenta con saldo 0 y llave de la
   * plataforma; nunca una sesión del panel admin. Sin esto, /v1/auth/email/* responde 404.
   */
  emailLogin?: {
    enabled: boolean;
    notifier?: import("../ports/services.js").LoginCodeNotifier;
    signupsPerIpDaily?: number;
    welcomeMxn?: number;
  };
  /** Precios promocionales de recarga ($0.01/$0.02/$0.05; $0.01 para jueces) y límite diario por cuenta. */
  topupPricing?: TopupPricingPolicy;
};

const defaultTrial = { maxInflight: 1, ratePerMinute: 8, maxCompletionTokens: 1024, wakesGpu: false };

const chargeId = z.string().uuid();
const cursorSchema = z.string().regex(/^\d{1,19}$/).refine((v) => BigInt(v) <= 9_223_372_036_854_775_807n);
const limit = apiError.bind(null, 429, "rate_limit", "Demasiadas solicitudes. Intenta en un momento.");

/** Ruta sin identificadores (ids, handles, llaves): solo los segmentos fijos, para la tabla de errores. */
function errorRoute(path: string) {
  return path.split("/").map((part) => (part === "" || /^v\d$/.test(part) || /^[a-z_]{1,30}$/.test(part) ? part : ":id")).join("/");
}

function clientIp(c: Context) {
  const ip = c.req.header("X-Forwarded-For")?.split(",").map((value) => value.trim()).find((value) => isIP(value));
  return ip ? createHash("sha256").update(ip).digest("hex").slice(0, 16) : "unknown";
}

export function createApp({
  store, charges, chat, webhook, gifts, giftVouchers, models, warmup, publicOrigin, fundPage, maxCompletionTokens, allowTestCent = false, cliNpxEnabled = false,
  terminalOrigins = [], voucherPerIpDaily = 2, inviteRequired = false, adminToken, adminApiKey, adminOtpEmail, adminOtpNotifier, adminOrigins = [], minChatReserveMxn,
  priorityCampaigns = [], publicGpuInflight, activeSeats, priorityRatePerMinute = 120, gpuStatus, auditGpuStatus, trial = defaultTrial,
  earlyAccessPerIpDaily = 3, chatModels = { visible: [] }, audit, docsDist, docsHost, emailLogin,
  topupPricing = defaultTopupPricingPolicy,
}: Deps) {
  const app = new Hono();
  // Cap on people active on the GPU at once, with seats kept for judges and for the owner (GPU_ACTIVE_USERS_*).
  const seats = activeSeats ? new ActiveSeats(activeSeats.policy) : undefined;
  const ownerAccounts = new Set(activeSeats?.ownerAccounts ?? []);
  const emailDigest = (email: string) => charges.recipientKey("login-email:" + email.trim().toLowerCase());
  const giftService = gifts ?? new GiftCertificates(store, undefined, publicOrigin, emailDigest);
  const giftVoucherService = giftVouchers ?? new GiftVouchers(store, undefined, publicOrigin);
  const chargeInput = createChargeInput(allowTestCent);
  const chatInput = createChatInput(maxCompletionTokens);
  const responsesInput = createResponsesInput(maxCompletionTokens);
  const messagesInput = createMessagesInput(maxCompletionTokens ?? defaultMaxCompletionTokens);
  const WARMUP_DEBOUNCE_MS = 30_000;
  let lastWarmupAt = 0;
  let warmupStatus: "warming" | "ready" = "warming";
  let warmupCheckedAt: string | null = null;
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });
  if (docsDist) {
    app.use("*", docsHostSite(docsDist, docsHost));
  }
  // Registra cada respuesta de error de /v1/* (sin texto, cuenta ni IP) para ver qué falla en /admin.
  // Tope en memoria para que un barrido de bots no llene la tabla.
  let errorWindow = { minute: 0, count: 0 };
  app.use("/v1/*", async (c, next) => {
    await next();
    const status = c.res.status;
    if (status < 400 || c.req.path.startsWith("/v1/admin") || c.req.path.startsWith("/v1/audit")
      || c.req.path === "/v1/gpu/status") return;
    const minute = Math.floor(Date.now() / 60_000);
    if (errorWindow.minute !== minute) errorWindow = { minute, count: 0 };
    if (++errorWindow.count > 300) return;
    const route = c.req.method + " " + errorRoute(c.req.path);
    const response = c.res.clone();
    void (async () => {
      const body = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
      const code = typeof body?.error?.code === "string" ? body.error.code : undefined;
      await store.recordError({ route, status, ...(code ? { code } : {}) });
    })().catch(() => undefined);
  });
  app.use("/v1/*", cors({
    origin: (origin) => ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", publicOrigin,
      ...terminalOrigins].includes(origin) ? origin : undefined,
    allowHeaders: ["Authorization", "Content-Type", "Last-Event-ID", "X-RefillMX-Session", "X-Clabe402-Events"],
    allowMethods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
    maxAge: 600,
  }));
  if (inviteRequired) {
    app.use("*", inviteGate((key) => store.authenticate(key), { emailLogin: Boolean(emailLogin?.enabled) }));
    app.get("/robots.txt", (c) => c.text(robotsTxt));
  }
  app.use("/v1/*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    await next();
  });
  // Chat completions may carry base64 images, so only that route gets the larger body limit.
  const smallBody = bodyLimit({
    maxSize: 384 * 1024,
    onError: () => apiError(413, "payload_too_large", "La solicitud supera el tamaño permitido."),
  });
  const chatBody = bodyLimit({
    maxSize: 3 * 1024 * 1024,
    onError: () => apiError(413, "payload_too_large", "La solicitud supera el tamaño permitido."),
  });
  // A saved chat thread is text only, but 200 long replies can pass the small limit.
  const threadBodyLimit = bodyLimit({
    maxSize: 1536 * 1024,
    onError: () => apiError(413, "payload_too_large", "La solicitud supera el tamaño permitido."),
  });
  app.use("*", async (c, next) =>
    (c.req.path.endsWith("/chat/completions") || c.req.path.endsWith("/responses") || c.req.path.endsWith("/messages")
      ? chatBody : c.req.path.startsWith("/v1/chat/threads/") ? threadBodyLimit : smallBody)(c, next));
  app.onError((_error, c) => {
    console.error("Error interno", c.req.method, c.req.routePath);
    return apiError(500, "internal_error", "El servicio no pudo completar la solicitud.");
  });

  app.get("/health", async (c) => {
    try {
      await store.health();
      return c.json({ status: "ok" });
    } catch {
      return c.json({ status: "unavailable" }, 503);
    }
  });
  // Estado de la GPU para el chat: público, sin cuenta, no la prende y no cobra. Tope por red.
  app.get("/v1/gpu/status", async (c) => {
    if (!await store.rate("gpu-status:ip:" + clientIp(c), 30, 60)) return limit();
    c.header("Cache-Control", "no-store");
    // With the cap on: how many people are active, and whether a newcomer would still get a public seat.
    const seatsNow = seats?.snapshot();
    const seatInfo = seatsNow ? { seats: {
      active: seatsNow.active, total: seatsNow.total, public_free: seatsNow.capacity.public - seatsNow.used.public,
    } } : {};
    if (!gpuStatus) {
      const now = new Date().toISOString();
      return c.json({ ...({ state: "ready", since: null, normal_seconds: 0, checked_at: now } satisfies GpuStatus), ...seatInfo });
    }
    return c.json({ ...await gpuStatus(), ...seatInfo });
  });
  const emailLoginEnabled = Boolean(emailLogin?.enabled);
  const welcomeMxn = emailLogin?.welcomeMxn ?? 0;
  app.get("/v1/public/config", (c) => c.json({
    allow_test_cent: allowTestCent,
    cli_npx: cliNpxEnabled,
    email_login: emailLoginEnabled,
    welcome_mxn: welcomeMxn,
    promo_topup_pricing: topupPricing.promoPricingEnabled,
    topup_daily_limit_mxn: topupPricing.dailyLimitMicros > 0n ? Number(money(topupPricing.dailyLimitMicros)) : null,
  }));
  // max_output_tokens tells coding clients the largest max_tokens this gateway accepts, so their config can match it.
  const maxOutputTokens = maxCompletionTokens ?? defaultMaxCompletionTokens;
  // The chat's model list, public so a visitor can read it before getting access. Built from this gateway's own
  // catalog only: it never asks an upstream (/health, /v1/models), so opening the chat starts no GPU.
  const chatModelList = chatCatalog(models, chatModels, maxOutputTokens);
  app.get("/v1/public/chat-models", (c) => {
    c.header("Cache-Control", "public, max-age=60");
    return c.json(chatModelList);
  });
  app.get("/v1/models", (c) => c.json({
    // default and interfaces are optional metadata for clients such as `clabe402` (see apps/cli/README.md): the
    // first model is the default, and every model is served on the three coding APIs.
    object: "list", data: models.map((m, index) => ({
      ...m.public, max_output_tokens: modelOutputLimit(m.maxContext, maxOutputTokens), default: index === 0, interfaces: ["chat_completions", "responses", "messages"],
    })),
  }));
  // Probes the GPU (and starts the EC2 instance when it does not answer). Debounced: a probe at most every 30 s.
  // checked_at tells clients how fresh `status` is, since a GPU that was ready may have shut itself down since.
  function triggerWarmup(reason: "request" | "payment") {
    const now = Date.now();
    if (!warmup || (lastWarmupAt !== 0 && now - lastWarmupAt < WARMUP_DEBOUNCE_MS)) return;
    lastWarmupAt = now;
    if (reason === "payment") console.log("GPU: pago confirmado, se prende la GPU");
    void warmup().then((ready) => {
      warmupStatus = ready ? "ready" : "warming";
    }).catch(() => {
      warmupStatus = "warming";
    }).finally(() => {
      warmupCheckedAt = new Date().toISOString();
    });
  }
  app.post("/v1/demo/session", async (c) => {
    if (!await store.rate("demo:ip:" + clientIp(c), 10, 60) || !await store.rate("demo:global", 80)) return limit();
    return c.json(await store.createSession(), 201);
  });
  // Free trial vouchers: each code makes a fresh account with a fixed balance. The code caps total spend
  // (amount × max_redemptions); the hashed IP caps how many codes one network can claim per day.
  const voucherErrors = {
    not_found: [404, "voucher_not_found", "Ese código no existe."],
    expired: [410, "voucher_expired", "Ese código ya venció."],
    exhausted: [410, "voucher_exhausted", "Ese código ya se usó por completo."],
    already_redeemed: [409, "voucher_already_redeemed", "Ya canjeaste este código desde esta red."],
    ip_limit: [429, "voucher_ip_limit", "Esta red ya canjeó suficientes códigos hoy."],
    pending_payment: [409, "voucher_pending_payment", "Ese código aún no está activo: falta confirmar su pago."],
    paused: [403, "voucher_paused", "Este voucher está pausado."],
    budget: [503, "promo_sold_out", "Se acabó el cupo de vouchers de hoy. Vuelve mañana."],
    device_used: [409, "promo_already_redeemed",
      "Este dispositivo ya canjeó su acceso anticipado gratuito. El código no se ha quemado: entra con tu correo o prueba en otra ventana."],
    slot_taken: [410, "promo_slot_taken", "Alguien más ya redimió este voucher."],
  } as const;

  // Device cookie: one trial per browser even after its saved key is cleared. HttpOnly, signed with the same
  // server key that hashes phone numbers, valid one year; it names the account that took (or is taking) the trial.
  const deviceCookie = "c402d";
  const deviceSig = (account: string) => charges.recipientKey("device:" + account).slice(0, 32);
  const deviceAccount = (c: Context) => {
    const [account, sig] = (getCookie(c, deviceCookie) ?? "").split(".");
    return account && sig && sig === deviceSig(account) ? account : undefined;
  };
  const markDevice = (c: Context, account: string) => setCookie(c, deviceCookie, `${account}.${deviceSig(account)}`, {
    httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 365 * 86_400,
  });
  app.post("/v1/vouchers/redeem", async (c) => {
    const ip = clientIp(c);
    if (!await store.rate("voucher:ip:" + ip, 10, 3600) || !await store.rate("voucher:global", 60)) return limit();
    const input = redeemInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_voucher", "Escribe un código válido.");
    const sessionKey = bearerKey(c);
    const sessionAccount = sessionKey ? await store.authenticate(sessionKey) : undefined;
    const outcome = await store.redeemVoucher(input.data.code, ip, voucherPerIpDaily, {
      deviceAccount: deviceAccount(c),
      ...(sessionAccount ? { sessionAccount, sessionApiKey: sessionKey! } : {}),
    });
    if (!outcome.ok) {
      const [status, code, message] = voucherErrors[outcome.reason];
      return apiError(status, code, message);
    }
    if (inviteRequired) {
      setCookie(c, gateCookie, outcome.api_key, {
        httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400,
      });
    }
    if (outcome.trial) markDevice(c, outcome.account);
    // A credited balance enables chat right away: wake the GPU like a confirmed payment,
    // unless this is a free trial voucher under a no-wake trial policy (it runs only on a warm GPU).
    if (!outcome.trial || trial.wakesGpu) triggerWarmup("payment");
    return c.json({
      api_key: outcome.api_key, handle: outcome.handle, balance_mxn: money(outcome.balance),
      expires_at: outcome.expires_at?.toISOString() ?? null,
    }, 201);
  });

  // Vinculación de terminal (RFC 8628): `clabe402` pide un código, la persona lo aprueba en /vincular con la
  // sesión de su navegador, y la terminal recibe su propia llave revocable. El secreto del dispositivo solo viaja
  // en el cuerpo de POST /v1/device/token; el código corto no basta para obtener la llave.
  const DEVICE_INTERVAL_SECONDS = 5;
  const deviceStartInput = z.object({ client: z.string().regex(/^[a-z0-9-]{1,20}$/).optional() }).strict();
  const deviceCodeInput = z.object({ device_code: z.string().regex(/^[\w-]{43}$/) }).strict();
  const userCodeInput = z.object({
    user_code: z.string().max(20).transform((value) => value.toUpperCase().replace(/[^A-Z]/g, ""))
      .pipe(z.string().regex(/^[BCDFGHJKLMNPQRSTVWXZ]{8}$/)).transform((value) => value.slice(0, 4) + "-" + value.slice(4)),
  }).strict();
  app.post("/v1/device/authorize", async (c) => {
    const ip = clientIp(c);
    if (!await store.rate("device-start:ip:" + ip, 10, 600) || !await store.rate("device-start:global", 120)) return limit();
    const input = deviceStartInput.safeParse(await c.req.json().catch(() => ({})));
    if (!input.success) return apiError(400, "invalid_request", "Solicitud de vinculación inválida.");
    const started = await store.createDeviceAuthorization(ip, input.data.client ?? "cli");
    const origin = publicOrigin ?? new URL(c.req.url).origin;
    c.header("Cache-Control", "no-store");
    return c.json({
      device_code: started.deviceCode,
      user_code: started.userCode,
      verification_uri: origin + "/vincular",
      // Fragment: the short code is never sent to the server in a URL, and visiting it approves nothing.
      verification_uri_complete: origin + "/vincular#" + started.userCode,
      expires_in: started.expiresIn,
      interval: DEVICE_INTERVAL_SECONDS,
    }, 201);
  });
  app.post("/v1/device/token", async (c) => {
    if (!await store.rate("device-poll:ip:" + clientIp(c), 60) || !await store.rate("device-poll:global", 1200)) return limit();
    const input = deviceCodeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_grant", "Código de dispositivo inválido.");
    const outcome = await store.pollDeviceAuthorization(input.data.device_code, DEVICE_INTERVAL_SECONDS);
    c.header("Cache-Control", "no-store");
    if (outcome.status === "approved") {
      const account = await store.snapshot(outcome.account);
      return c.json({ api_key: outcome.api_key, handle: account.handle, balance_mxn: account.balance_mxn });
    }
    const errors = {
      pending: [400, "authorization_pending", "Esperando que apruebes la vinculación en tu navegador."],
      slow_down: [400, "slow_down", "Espera unos segundos entre consultas."],
      denied: [400, "access_denied", "La vinculación se rechazó."],
      expired: [400, "expired_token", "El código de vinculación venció o ya se usó."],
      invalid: [400, "invalid_grant", "Código de dispositivo inválido."],
    } as const;
    const [status, code, message] = errors[outcome.status];
    return apiError(status, code, message);
  });
  app.post("/v1/device/cancel", async (c) => {
    if (!await store.rate("device-cancel:ip:" + clientIp(c), 30)) return limit();
    const input = deviceCodeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_grant", "Código de dispositivo inválido.");
    await store.cancelDeviceAuthorization(input.data.device_code);
    return c.json({ ok: true });
  });

  // Acceso anticipado (portada /). GET status: cupo del día y, con la llave del navegador, qué método ya se usó
  // (la portada pinta esa tarjeta como "Redimido"). POST codi: cuenta nueva + cobro de $0.01 por QR o push; el
  // webhook del pago acredita el bono si aún hay cupo y ese teléfono no lo ganó antes.
  const bearerKey = (c: Context) => /^Bearer (sk-refill-[\w-]{43})$/i.exec(c.req.header("Authorization") ?? "")?.[1];
  app.get("/v1/early-access/status", async (c) => {
    if (!await store.rate("early-status:ip:" + clientIp(c), 120, 60)) return limit();
    const key = bearerKey(c);
    // Without a saved key, the device cookie still shows "Redimido" for the trial this browser already took.
    const device = deviceAccount(c);
    const authorized = key ? await store.authenticate(key) : undefined;
    const account = authorized ?? (device && await store.trialUsed(device) ? device : undefined);
    const state = account ? await store.earlyAccessState(account) : null;
    return c.json({
      codi_open: await store.earlyAccessOpen(),
      // Cards whose total slots are gone: they show as "Redimido" for everyone.
      slots_taken: await store.slotsTaken(),
      bonus_mxn: money(store.promo.earlyAccess.bonusMicros),
      price_mxn: money(store.promo.earlyAccess.priceMicros),
      access_hours: store.promo.earlyAccess.accessHours,
      // A trial seen only through the device cookie keeps its card "Redimido" (one trial per browser), but it is not
      // a session: its balance and charge stay private, e.g. an account paused by the admin's cutoff.
      account: state && (authorized ? { ...state, authorized: true }
        : { ...state, balance_mxn: "0.00", charge: null, authorized: false }),
    });
  });
  // Both methods ask for the phone: the bonus is one per phone number, whichever way it is paid.
  const earlyInput = z.object({
    method: z.enum(["qr", "push"]),
    phone_mx: z.string().regex(/^\d{10}$/),
  }).strict();
  app.post("/v1/early-access/codi", async (c) => {
    const ip = clientIp(c);
    const input = earlyInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Elige QR o push y escribe un celular de 10 dígitos.");
    const device = deviceAccount(c);
    if (device && await store.trialUsed(device)) {
      return apiError(409, "promo_already_redeemed",
        "Este dispositivo ya canjeó su acceso anticipado gratuito. El código no se ha quemado: entra con tu correo o prueba en otra ventana.");
    }
    if (!await store.earlyAccessOpen()) {
      return apiError(503, "promo_sold_out", "Se acabó el cupo de hoy para el voucher de $0.01. Vuelve mañana.");
    }
    if ((await store.slotsTaken())[input.data.method]) {
      return apiError(410, "promo_slot_taken", "Alguien más ya se llevó este acceso. Prueba otra tarjeta.");
    }
    if (await store.earlyAccessPhoneUsed(charges.recipientKey(input.data.phone_mx))) {
      return apiError(409, "promo_phone_used", "Ese celular ya recibió su voucher de acceso anticipado.");
    }
    // Reuse the browser's own early-access account while it has no bonus yet (a new QR after one expired).
    const key = bearerKey(c);
    const known = key ? await store.authenticate(key) : undefined;
    const state = known ? await store.earlyAccessState(known) : null;
    if (state?.method) return apiError(409, "promo_already_redeemed", "Este navegador ya tiene su acceso anticipado.");
    const reuse = known && state && state.charge ? { id: known, api_key: key! } : undefined;
    if (!reuse && (!await store.rate("early:ip:" + ip, earlyAccessPerIpDaily, 86_400) || !await store.rate("early:global", 30, 3600))) {
      return limit();
    }
    if (input.data.method === "push" && (
      !await store.rate("push:global", 12) ||
      !await store.rate("push:recipient:" + charges.recipientKey(input.data.phone_mx), 2, 600)
    )) return limit();
    const account = reuse ?? await store.createEarlyAccessAccount(ip);
    try {
      const charge = await charges.create(account.id, {
        method: input.data.method, amount_mxn: Number(money(store.promo.earlyAccess.priceMicros)),
        phone_mx: input.data.phone_mx,
      }, undefined, false, true);
      markDevice(c, account.id);
      if (inviteRequired) {
        setCookie(c, gateCookie, account.api_key, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400 });
      }
      return c.json({ api_key: account.api_key, charge }, 201);
    } catch {
      return apiError(502, "pey_unavailable", "No se pudo crear el cobro CoDi. Intenta nuevamente.");
    }
  });

  // Sign in with an existing account key (e.g. a test account made in /admin/): the gate already checked the
  // Bearer key against the database, so this only turns it into the same HttpOnly cookie a voucher gives.
  app.post("/v1/gate/session", async (c) => {
    if (!await store.rate("gate-key:ip:" + clientIp(c), 20, 3600)) return limit();
    const key = /^Bearer (sk-refill-[\w-]{43})$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    if (!key || !await store.authenticate(key)) return apiError(401, "invalid_api_key", "Esa clave no es válida.");
    if (inviteRequired) {
      setCookie(c, gateCookie, key, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400 });
    }
    return c.body(null, 204);
  });

  // Registro y entrada con correo: correo -> código -> llave de la plataforma (saldo 0). No prende la GPU, no regala
  // saldo y su llave no abre /v1/admin ni /v1/audit, que solo aceptan sus propias sesiones.
  app.route("/v1/auth/email", createEmailLoginRouter({
    store, digest: (value) => charges.recipientKey(value), enabled: emailLoginEnabled,
    ...(emailLogin?.notifier ? { notifier: emailLogin.notifier } : {}),
    signupsPerIpDaily: emailLogin?.signupsPerIpDaily ?? 20,
    welcomeMicros: pesosToMicros(welcomeMxn),
    onSession: (c, apiKey) => {
      if (inviteRequired) setCookie(c, gateCookie, apiKey, { httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400 });
    },
  }));

  // Admin Console API (/v1/admin/*): timing-safe ADMIN_API_KEY, 404 when unconfigured.
  // Includes the legacy paid-voucher mint (POST /vouchers with method) and charge lookup.
  app.route("/v1/admin", createAdminRouter({
    store, charges, gpuStatus, adminKey: adminApiKey ?? adminToken, adminOtpEmail, adminOtpNotifier,
    primaryModelId: models[0]!.public.id, allowTestCent,
    minChatReserveMxn: minChatReserveMxn ?? "0.100000",
    warmupStatus: () => ({ status: warmupStatus, checked_at: warmupCheckedAt }),
    triggerWarmup: () => triggerWarmup("request"),
    ...(audit ? { audit } : {}),
  }));
  // Jury view (/v1/audit/*): GET only, its own link-based sessions, and no access to charges or the warmup.
  app.route("/v1/audit", createAuditRouter({
    ...(audit ? { audit } : {}), store, primaryModelId: models[0]!.public.id,
    ...(auditGpuStatus ?? gpuStatus ? { gpuStatus: auditGpuStatus ?? gpuStatus } : {}),
  }));

  app.get("/v1/public/charges/:id", async (c) => {
    const id = chargeId.safeParse(c.req.param("id"));
    const charge = id.success ? await store.publicCharge(id.data) : null;
    if (!charge) return apiError(404, "not_found", "No se encontró este cobro.");
    return c.json(charge);
  });

  const unknownHandle = () => apiError(404, "handle_not_found", "No se encontró este usuario.");
  const lookupHandle = async (handle: string) => {
    const parsed = fundHandle.safeParse(handle);
    return parsed.success && await store.accountForHandle(parsed.data) ? parsed.data : undefined;
  };
  app.get("/fund/:handle", async (c, next) => {
    if (!await store.rate("fund-lookup:ip:" + clientIp(c), 60, 60)) return limit();
    if (!await lookupHandle(c.req.param("handle"))) return unknownHandle();
    return fundPage ? fundPage(c, next) : c.notFound();
  });
  app.get("/v1/public/fund/:handle", async (c) => {
    if (!await store.rate("fund-lookup:ip:" + clientIp(c), 60, 60)) return limit();
    const handle = await lookupHandle(c.req.param("handle"));
    return handle ? c.json({ handle }) : unknownHandle();
  });
  app.post("/v1/charges/codi/fund", async (c) => {
    if (!await store.rate("fund:ip:" + clientIp(c), 10, 60) || !await store.rate("fund:global", 60)) return limit();
    const input = fundInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_fund", "Revisa el monto, el método y los datos de compra.");
    const account = await store.accountForHandle(input.data.handle);
    if (!account) return unknownHandle();
    return createCharge(account, input.data, {
      supporter_name: input.data.supporter_name, supporter_note: input.data.supporter_note,
    });
  });
  app.post("/v1/charges/codi/gift", async (c) => {
    if (!await store.rate("fund:ip:" + clientIp(c), 10, 60) || !await store.rate("fund:global", 60)) return limit();
    const input = giftCodiInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_gift", "Revisa el correo, el monto y el método de pago.");
    const normalizedEmail = input.data.recipient_email.trim().toLowerCase();
    const rawName = input.data.recipient_name?.trim();
    const parsedHandle = rawName?.startsWith("@") ? fundHandle.safeParse(rawName) : undefined;
    const resolved = await store.ensureCodiGiftRecipient({
      recipientEmail: normalizedEmail,
      recipientEmailDigest: emailDigest(normalizedEmail),
      recipientName: parsedHandle?.success ? undefined : rawName,
      recipientHandle: parsedHandle?.success ? parsedHandle.data : undefined,
    });
    if (!resolved.ok) return unknownHandle();
    return createCharge(resolved.accountId, input.data, {
      supporter_name: input.data.supporter_name, supporter_note: input.data.supporter_note,
    });
  });

  async function createCharge(account: string, input: import("@refillmx/shared").ChargeInput,
    fund?: import("@refillmx/shared").FundDetails) {
    if (input.method === "link" && !publicOrigin) {
      return apiError(503, "link_unavailable", "El enlace requiere una URL pública configurada.");
    }
    if (!await store.rate((fund ? "fund:" : "charge:") + account, 12)) return limit();
    if (input.phone_mx && (
      !await store.rate("push:global", 12) || !await store.rate("push:" + account, 2, 360) ||
      !await store.rate("push:recipient:" + charges.recipientKey(input.phone_mx), 2, 600)
    )) return limit();
    const priority = await isPriority(account);
    const pricing = resolveTopupPricing(input.amount_mxn, {
      promoPricingEnabled: topupPricing.promoPricingEnabled,
      isPriority: priority,
    });
    if (!priority && topupPricing.dailyLimitMicros > 0n) {
      const creditedToday = await store.topupCreditedTodayMicros(account);
      if (creditedToday + pricing.creditMicros > topupPricing.dailyLimitMicros) {
        const limitPesos = Number(money(topupPricing.dailyLimitMicros));
        const remaining = topupPricing.dailyLimitMicros - creditedToday;
        const message = remaining > 0n
          ? `Con esta recarga superarías tu límite diario de $${limitPesos} MXN (te quedan $${Number(money(remaining)).toFixed(2)} MXN hoy).`
          : `Ya alcanzaste el límite de recarga de $${limitPesos} MXN por día. Intenta mañana.`;
        return apiError(429, "daily_topup_limit", message, {
          daily_limit_mxn: money(topupPricing.dailyLimitMicros),
          credited_today_mxn: money(creditedToday),
        });
      }
    }
    try {
      const charge = await charges.create(account, {
        ...input,
        amount_mxn: pricing.chargeMxn,
        ...(pricing.creditMicros !== pricing.chargeMicros ? { credit_mxn: input.amount_mxn } : {}),
      }, fund);
      return Response.json(charge, { status: charge.status === "CREATING" ? 202 : 201 });
    } catch {
      return apiError(502, "pey_unavailable", "No se pudo crear el cobro. Intenta nuevamente.");
    }
  }

  const authenticated = new Hono<{ Variables: { account: string } }>();
  authenticated.use("*", async (c, next) => {
    const key = /^Bearer (sk-refill-[\w-]{43})$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    const account = key ? await store.authenticate(key) : undefined;
    if (!account) return apiError(401, "invalid_api_key", "Proporciona una clave válida de Clabe402.");
    c.set("account", account);
    await next();
  });

  // Probes the GPU and reports whether it is ready. Only an account that can pay for an answer turns it on:
  // an anonymous visit or an empty demo session never starts the EC2 instance (each start costs ~10 min of GPU).
  const minSpendToWake = decimal(minChatReserveMxn ?? "0.10");
  authenticated.post("/warmup", async (c) => {
    const account = c.get("account");
    if (!await store.rate("warmup:ip:" + clientIp(c), 10, 60) || !await store.rate("warmup:" + account, 10, 60)) return limit();
    const primary = models[0]!;
    // No GPU to wake (a hosted upstream): it's always on, so clients waiting for "ready" don't wait for nothing.
    if (!warmup) return c.json({ status: "ready", model: primary.public.id, checked_at: new Date().toISOString() }, 202);
    const info = await trialFor(account);
    const trialBlocked = info !== null && (!trial.wakesGpu || (info.expiresAt !== null && info.expiresAt.getTime() <= Date.now()));
    const canPay = !trialBlocked && await store.spendableMicros(account) >= minSpendToWake;
    if (canPay) triggerWarmup("request");
    // needs_balance tells a waiting client (CLI `clabe402 gpu`, the chat) to stop polling: nothing will wake the GPU.
    return c.json({
      status: warmupStatus, model: primary.public.id, checked_at: warmupCheckedAt,
      ...(warmupStatus !== "ready" && !canPay ? { needs_balance: true } : {}),
    }, 202);
  });
  // Aprobar o rechazar una terminal: la sesión del navegador viaja como Bearer (no hay cookie que un sitio ajeno
  // pueda reutilizar) y, si el navegador manda Origin, tiene que ser este sitio.
  const sameSite = (c: Context) => {
    const origin = c.req.header("Origin");
    return !origin || origin === publicOrigin || origin === new URL(c.req.url).origin;
  };
  const deviceDecision = async (c: Context<{ Variables: { account: string } }>, decide?: boolean) => {
    const account = c.get("account");
    if (!sameSite(c)) return apiError(403, "forbidden_origin", "Aprueba la vinculación desde Clabe402.");
    if (!await store.rate("device-decide:" + account, 10) || !await store.rate("device-decide:ip:" + clientIp(c), 20)) return limit();
    const input = userCodeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_user_code", "Escribe el código de 8 letras que ves en tu terminal.");
    c.header("Cache-Control", "no-store");
    if (decide === undefined) {
      const found = await store.lookupDeviceAuthorization(input.data.user_code);
      return found ? c.json({ user_code: input.data.user_code, ...found })
        : apiError(404, "device_code_not_found", "Ese código no existe, ya se usó o venció. Pide uno nuevo en tu terminal.");
    }
    if (!await store.decideDeviceAuthorization(input.data.user_code, account, decide)) {
      return apiError(404, "device_code_not_found", "Ese código no existe, ya se usó o venció. Pide uno nuevo en tu terminal.");
    }
    return c.json({ status: decide ? "approved" : "denied" });
  };
  authenticated.post("/device/lookup", (c) => deviceDecision(c));
  authenticated.post("/device/approve", (c) => deviceDecision(c, true));
  authenticated.post("/device/deny", (c) => deviceDecision(c, false));
  authenticated.post("/account/keys/current/revoke", async (c) => {
    const key = bearerKey(c)!;
    if (!await store.revokeTerminalKey(key)) {
      return apiError(409, "not_terminal_key", "Esta llave no es de una terminal; ciérrala desde donde la creaste.");
    }
    return c.json({ revoked: true });
  });
  authenticated.get("/account/balance", async (c) => c.json(await store.snapshot(c.get("account"))));
  // What this key may do right now, for the chat's state (exploration, active, no balance, expired). Reading it
  // validates the key against the database: a paused account or revoked key gets 401 here, like every route.
  authenticated.get("/account/access", async (c) => {
    const account = c.get("account");
    if (!await store.rate("access:" + account, 60)) return limit();
    // Read fresh (and refresh the inference lane's cache): this is what the chat asks right after a payment or a redeem.
    const [block, info, spendable, priority, creditedToday] = await Promise.all([
      accessBlock(account), trialFor(account, true), store.spendableMicros(account),
      isPriority(account), store.topupCreditedTodayMicros(account),
    ]);
    const expired = info?.expiresAt ? info.expiresAt.getTime() <= Date.now() : false;
    const state = block === "payment_pending" ? "pending" : block === "not_granted" ? "not_granted"
      : expired ? "expired" : spendable < minSpendToWake ? "insufficient_balance" : "active";
    return c.json({
      state,
      balance_mxn: money(spendable > 0n ? spendable : 0n),
      trial: info ? { method: info.method, expires_at: info.expiresAt?.toISOString() ?? null } : null,
      can_chat: state === "active",
      // An expired trial can still top up: a CoDi payment of $10 or more turns it into a normal account.
      can_topup: state === "active" || state === "insufficient_balance" || state === "expired",
      topup_pricing: {
        promo_enabled: topupPricing.promoPricingEnabled,
        tiers: topupTiersFor({ promoPricingEnabled: topupPricing.promoPricingEnabled, isPriority: priority })
          .map((t) => ({ credit_mxn: t.creditMxn, charge_mxn: t.chargeMxn })),
        daily_limit_mxn: !priority && topupPricing.dailyLimitMicros > 0n
          ? Number(money(topupPricing.dailyLimitMicros)) : null,
        credited_today_mxn: money(creditedToday),
      },
    });
  });
  authenticated.get("/account/usage/today", async (c) => {
    const account = c.get("account");
    if (!await store.rate("usage-today:" + account, 60)) return limit();
    return c.json(await store.usageToday(account));
  });
  // Reserved for "guarda tu saldo con tu correo" (magic link). The chat already calls it; it answers 501 until built.
  authenticated.post("/account/email", () =>
    apiError(501, "email_not_available", "Muy pronto podrás guardar tu saldo con tu correo."));
  authenticated.post("/account/routing", async (c) => {
    const account = c.get("account");
    if (!await store.rate("routing:" + account, 30)) return limit();
    const input = routingInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_routing", "Elige un modo de selección de modelo válido.");
    await store.updateRouting(account, input.data.routing_mode);
    return c.json(input.data);
  });
  // The secondary model is only a hint to clients on 429/503 ("usa el modelo X"); it never answers in place of another.
  const secondaryModel = models[1];
  // auto_saver may move the default model's long prompts to a dedicated secondary, never to a managed provider (Bedrock).
  const routableSecondary = secondaryModel?.runtime?.hosting === "managed" ? undefined : secondaryModel;
  async function prepareInference(c: Context, account: string, request: Pick<ChatRequest, "model" | "messages"> & Partial<ChatRequest>) {
    const session = threadSessionId.optional().safeParse(c.req.header("X-RefillMX-Session"));
    if (!session.success) return { error: apiError(400, "invalid_session", "X-RefillMX-Session debe ser un UUID.") };
    if (await trialFor(account)) capTrialTokens(request);
    const fits = (model: Model) => fitsContext(request, model.maxContext,
      outputBudget(request, modelOutputLimit(model.maxContext, maxOutputTokens)));
    // A model the chat shows answers itself or fails honestly: no routing mode and no long-context handoff.
    const shown = models.find((m) => m.public.id === request.model);
    if (shown && chatVisible(chatModels, shown.public.id)) {
      if (!fits(shown)) {
        return { error: apiError(400, "context_length_exceeded",
          "Esta conversación ya es demasiado larga para este modelo. Abre un hilo nuevo para seguir.") };
      }
      return { model: shown, sessionId: session.data, fallbackModel: undefined };
    }
    const primary = models[0]!;
    const asked = models.find((m) => m.public.id === request.model);
    if (!asked) return { error: apiError(404, "model_not_found", "El modelo no existe en este catálogo.") };
    const mode = await store.routingMode(account);
    // A specific model answers itself or fails honestly. Only a request for the default model may be rerouted by
    // auto_saver, and only to a dedicated (non-managed) secondary.
    const secondary = routableSecondary;
    let model = asked;
    if (asked === primary) {
      const selected = modelRoutingStrategy(mode, primary.public.id, secondary?.public.id).select(request);
      model = models.find((m) => m.public.id === selected) ?? asked;
    }
    // A model served with a short context (e.g. Nemotron at 64k) never hands a long request to another model when it
    // was asked for by name: it fails with 400. A model auto_saver picked on its own does go back to the primary.
    if (!fits(model)) {
      if (model === asked) return { error: apiError(400, "context_length_exceeded",
        "Esta conversación ya es demasiado larga para este modelo. Abre un hilo nuevo para seguir.") };
      console.log("Contexto largo para", model.public.id, "→", primary.public.id);
      model = primary;
      if (!fits(primary)) {
        return { error: apiError(400, "context_length_exceeded",
          "Esta conversación ya es demasiado larga para este modelo. Abre un hilo nuevo para seguir.") };
      }
    }
    const fallbackModel = mode === "auto_saver" && asked === primary && model === secondary &&
      fits(primary)
      ? primary : undefined;
    return { model, sessionId: session.data, fallbackModel };
  }

  // Priority lane (judges): accounts created from a voucher of PRIORITY_CAMPAIGNS. Cached briefly per account.
  const priorityCache = new Map<string, { value: boolean; until: number }>();
  async function isPriority(account: string) {
    if (!priorityCampaigns.length) return false;
    const cached = priorityCache.get(account);
    if (cached && cached.until > Date.now()) return cached.value;
    const value = await store.redeemedCampaign(account, priorityCampaigns);
    if (priorityCache.size > 10_000) priorityCache.clear();
    priorityCache.set(account, { value, until: Date.now() + 5 * 60_000 });
    return value;
  }

  // Trial accounts (early access): looked up briefly cached per account.
  const trialCache = new Map<string, { value: TrialInfo | null; until: number }>();
  async function trialFor(account: string, fresh = false) {
    const cached = trialCache.get(account);
    if (!fresh && cached && cached.until > Date.now()) return cached.value;
    const value = await store.trialInfo(account);
    if (trialCache.size > 10_000) trialCache.clear();
    trialCache.set(account, { value, until: Date.now() + 30_000 });
    return value;
  }
  // Early-access accounts whose $0.01 bonus is not credited are not an access: no inference, no top-ups, no gifts.
  // Only "not blocked" is cached (a block can only lift, when the webhook grants the bonus).
  const unblocked = new Map<string, number>();
  async function accessBlock(account: string) {
    const until = unblocked.get(account);
    if (until && until > Date.now()) return null;
    const block = await store.earlyAccessBlock(account);
    if (!block) {
      if (unblocked.size > 10_000) unblocked.clear();
      unblocked.set(account, Date.now() + 30_000);
    }
    return block;
  }
  async function blockedAccess(account: string) {
    const block = await accessBlock(account);
    if (block === "payment_pending") {
      return apiError(403, "access_pending", "Tu acceso anticipado aún no se activa: falta confirmar tu pago de $0.01.");
    }
    if (block === "not_granted") {
      return apiError(403, "access_not_granted", "Ese pago de $0.01 no activó un acceso anticipado. Canjea un voucher válido para entrar.");
    }
    return undefined;
  }
  const trialGate = new InflightGate(10_000, trial.maxInflight);
  const trialExpired = () => apiError(403, "trial_expired",
    "Tu acceso anticipado de 24 h terminó. Recarga $10 MXN o más con CoDi para seguir usando Clabe402.");
  /** Caps max tokens for a trial account's request. */
  function capTrialTokens(request: { max_tokens?: number | null; max_completion_tokens?: number | null }) {
    const cap = trial.maxCompletionTokens;
    if (request.max_completion_tokens != null) {
      request.max_completion_tokens = Math.min(request.max_completion_tokens, cap);
    } else {
      request.max_tokens = Math.min(request.max_tokens ?? cap, cap);
    }
  }
  // Trial accounts may use any catalog model as asked. Only the AWS GPU (primary) keeps the no-wake rule, and says so
  // with a 503 instead of switching models. Extra models (Cloud Run) start on demand with the request.
  async function trialModel(model: Model): Promise<Model | Response> {
    if (model === models[0] && !trial.wakesGpu && gpuStatus) {
      const status = await gpuStatus().catch(() => undefined);
      if (status?.state !== "ready") {
        return apiError(503, "gpu_paused",
          "La GPU está en pausa. El acceso anticipado la usa cuando ya está encendida; intenta más tarde.");
      }
    }
    return model;
  }
  /** Trial checks before an inference: expiry, own rate, token cap, allowed model and one request at a time. */
  async function trialLane(c: Context, account: string,
    model: Model, run: (model: Model) => Promise<Response>) {
    const info = await trialFor(account);
    if (!info) return run(model);
    if (info.expiresAt && info.expiresAt.getTime() <= Date.now()) return trialExpired();
    if (!await store.rate("chat:trial:" + account, trial.ratePerMinute, 60) || !await store.rate("chat:ip:" + clientIp(c), 30, 60)) {
      return limit();
    }
    const chosen = await trialModel(model);
    if (!("public" in chosen)) return chosen;
    const release = trialGate.tryAcquire(account);
    if (!release) return apiError(429, "trial_busy", "El acceso anticipado atiende una solicitud a la vez. Espera a que termine la anterior.");
    try {
      return releaseWhenDone(await run(chosen), release);
    } catch (error) {
      release();
      throw error;
    }
  }

  // The public shares one global bucket; a priority account has its own, so nobody can crowd it out.
  async function checkChatRateLimit(c: Context, account: string, priority = false) {
    if (priority) return store.rate("chat:priority:" + account, priorityRatePerMinute, 60);
    return await store.rate("chat:ip:" + clientIp(c), 30, 60) &&
      await store.rate("chat:" + account, 60) &&
      await store.rate("chat:global", 120, 60);
  }

  const publicGate = publicGpuInflight ? new InflightGate(publicGpuInflight.total, publicGpuInflight.perAccount) : undefined;
  const gpuModelId = models[0]!.public.id;
  // Priority accounts skip the public cap. Nobody gets another model's answer: a cold GPU is a 503 that may name an alternative.
  async function inLane(account: string, priority: boolean, model: Model, run: (lane: {
    alternativeModelId?: string;
  }) => Promise<Response>) {
    const onGpu = model.public.id === gpuModelId;
    const lane = onGpu && secondaryModel ? { alternativeModelId: secondaryModel.public.id } : {};
    if (!onGpu || priority || !publicGate) return run(lane);
    const release = publicGate.tryAcquire(account);
    if (!release) {
      return apiError(429, "gpu_busy", secondaryModel
        ? `La GPU está atendiendo a muchas personas. Reintenta en un momento o usa el modelo ${secondaryModel.public.id}.`
        : "La GPU está atendiendo a muchas personas. Reintenta en un momento.",
        secondaryModel ? { alternative_model: secondaryModel.public.id } : {});
    }
    try {
      return releaseWhenDone(await run(lane), release);
    } catch (error) {
      release();
      throw error;
    }
  }

  /** The answer for someone who arrives with every seat they may take held by someone else. Nothing is charged. */
  function gpuFull(refusal: SeatRefusal) {
    const minutes = Math.ceil(refusal.retryAfterSeconds / 60);
    const when = minutes <= 1 ? "en un minuto" : `en unos ${minutes} minutos`;
    const response = apiError(429, "gpu_full",
      `Clabe402 está lleno: la GPU ya atiende a ${refusal.active} personas a la vez, el máximo para que todos reciban ` +
      `respuestas rápidas. Se abre un lugar en cuanto alguien termina; intenta de nuevo ${when}. Este intento no se cobró.`,
      { retry_after_seconds: refusal.retryAfterSeconds });
    response.headers.set("Retry-After", String(refusal.retryAfterSeconds));
    return response;
  }
  /**
   * Seat check for one inference: the owner's accounts and judges sit in their reserved pools first, then in the
   * public one; everyone else only in the public one. A request refused further on (no balance, GPU starting)
   * gives a seat it had just taken straight back.
   */
  async function seatLane(account: string, priority: boolean, model: Model, run: () => Promise<Response>) {
    if (!seats || (activeSeats!.models.length && !activeSeats!.models.includes(model.public.id))) return run();
    const kind = ownerAccounts.has(account) ? "owner" : priority ? "judge" : "public";
    const release = seats.enter(account, kind);
    if (typeof release !== "function") return gpuFull(release);
    let response: Response;
    try {
      response = await run();
    } catch (error) {
      release(false);
      throw error;
    }
    if (!response.ok) {
      release(false);
      return response;
    }
    return releaseWhenDone(response, () => release(true));
  }

  // Resumable live streams (T8): replay frames after `after` and follow the rest live.
  authenticated.post("/chat/streams/:id/cancel", async (c) => {
    return chat.cancelStream(c.req.param("id"), c.get("account"))
      ? c.json({ ok: true })
      : apiError(404, "stream_not_found", "No se encontró esa transmisión.");
  });
  authenticated.get("/chat/streams/:id", async (c) => {
    const afterRaw = c.req.query("after") ?? "0";
    if (!/^\d{1,12}$/.test(afterRaw)) return apiError(400, "invalid_cursor", "El cursor `after` es inválido.");
    const response = chat.resumeStream(c.req.param("id"), c.get("account"), Number(afterRaw));
    return response ?? apiError(404, "stream_not_found", "No se encontró esa transmisión.");
  });
  authenticated.post("/chat/completions", async (c) => {
    const account = c.get("account");
    const blocked = await blockedAccess(account);
    if (blocked) return blocked;
    const priority = await isPriority(account);
    if (!await checkChatRateLimit(c, account, priority)) return limit();
    const input = chatInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa el formato del modelo, mensajes y opciones.", {
      fields: input.error.issues.map((issue) => issue.path.join(".")),
    });
    const resolved = await prepareInference(c, account, input.data);
    if ("error" in resolved) return resolved.error;
    return trialLane(c, account, resolved.model, (model) => seatLane(account, priority, model, () => inLane(account, priority, model, (lane) => chat.run(account, model, input.data, {
      sessionId: resolved.sessionId, fallbackModel: resolved.fallbackModel, ...lane,
      signal: c.req.raw.signal, maxCompletionTokens,
      clabe402Events: c.req.header("X-Clabe402-Events") === "1", liveEligible: true,
      clabe402Web: input.data.clabe402_web === true,
    }))));
  });

  authenticated.post("/responses", async (c) => {
    const account = c.get("account");
    const blocked = await blockedAccess(account);
    if (blocked) return blocked;
    const priority = await isPriority(account);
    if (!await checkChatRateLimit(c, account, priority)) return limit();
    const input = responsesInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa el formato del modelo, input y opciones.", {
      fields: input.error.issues.map((issue) => issue.path.join(".")),
    });
    const chatRequest = toChatRequest(input.data);
    const resolved = await prepareInference(c, account, chatRequest);
    if ("error" in resolved) return resolved.error;
    return trialLane(c, account, resolved.model, (model) => seatLane(account, priority, model, () => inLane(account, priority, model, (lane) => chat.runResponses(account, model, chatRequest, {
      sessionId: resolved.sessionId,
      fallbackModel: resolved.fallbackModel,
      ...lane,
      signal: c.req.raw.signal,
      maxCompletionTokens,
      suggestCharge: publicOrigin ? async (targetAccount: string) => {
        if (!await store.rate("automatic:" + targetAccount, 6) || !await store.rate("automatic:global", 60)) {
          return null;
        }
        const targetPriority = await isPriority(targetAccount);
        const requested = allowTestCent ? 0.01 : 20;
        const pricing = resolveTopupPricing(requested, { promoPricingEnabled: topupPricing.promoPricingEnabled, isPriority: targetPriority });
        if (!targetPriority && topupPricing.dailyLimitMicros > 0n) {
          const creditedToday = await store.topupCreditedTodayMicros(targetAccount);
          if (creditedToday + pricing.creditMicros > topupPricing.dailyLimitMicros) return null;
        }
        return charges.create(targetAccount, {
          method: "link", amount_mxn: pricing.chargeMxn,
          ...(pricing.creditMicros !== pricing.chargeMicros ? { credit_mxn: requested } : {}),
        });
      } : undefined,
    }))));
  });
  // Anthropic Messages for Claude Code (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN). Claude Code also sends
  // background requests for Claude model ids (Haiku) unless ANTHROPIC_DEFAULT_HAIKU_MODEL is set; those, and any
  // id outside the catalog, run on the primary open model so a missing setting does not break the session.
  authenticated.post("/messages", async (c) => {
    const account = c.get("account");
    const blocked = await blockedAccess(account);
    if (blocked) return toAnthropicError(blocked);
    const priority = await isPriority(account);
    if (!await checkChatRateLimit(c, account, priority)) return toAnthropicError(limit());
    const input = messagesInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) {
      return toAnthropicError(apiError(400, "invalid_request", "Revisa el formato de model, messages y max_tokens.", {
        fields: input.error.issues.slice(0, 10).map((issue) => issue.path.join(".")),
      }));
    }
    const chatRequest = messagesToChat(input.data);
    if (!models.some((m) => m.public.id === chatRequest.model)) chatRequest.model = models[0]!.public.id;
    const resolved = await prepareInference(c, account, chatRequest);
    if ("error" in resolved) return toAnthropicError(resolved.error!);
    const nativeMaxUses = nativeMaxUsesOf(input.data);
    const shortcutQuery = webSearchShortcutQuery(input.data);
    const response = await trialLane(c, account, resolved.model, (model) => seatLane(account, priority, model, () => inLane(account, priority, model, (lane) => chat.runMessages(account, model, chatRequest, {
      sessionId: resolved.sessionId,
      fallbackModel: resolved.fallbackModel,
      ...lane,
      signal: c.req.raw.signal,
      maxCompletionTokens,
      nativeMaxUses,
      messagesNative: nativeMaxUses !== undefined,
      shortcutQuery,
      suggestCharge: publicOrigin ? async (targetAccount: string) => {
        if (!await store.rate("automatic:" + targetAccount, 6) || !await store.rate("automatic:global", 60)) {
          return null;
        }
        const targetPriority = await isPriority(targetAccount);
        const requested = allowTestCent ? 0.01 : 20;
        const pricing = resolveTopupPricing(requested, { promoPricingEnabled: topupPricing.promoPricingEnabled, isPriority: targetPriority });
        if (!targetPriority && topupPricing.dailyLimitMicros > 0n) {
          const creditedToday = await store.topupCreditedTodayMicros(targetAccount);
          if (creditedToday + pricing.creditMicros > topupPricing.dailyLimitMicros) return null;
        }
        return charges.create(targetAccount, {
          method: "link", amount_mxn: pricing.chargeMxn,
          ...(pricing.creditMicros !== pricing.chargeMicros ? { credit_mxn: requested } : {}),
        });
      } : undefined,
    }))));
    return response.ok ? response : toAnthropicError(response);
  });
  // Optional for Claude Code (it falls back to its own estimate); a rough count is enough for /context.
  authenticated.post("/messages/count_tokens", async (c) => {
    const raw = await c.req.text();
    return c.json({ input_tokens: Math.ceil(raw.length / 3.5) });
  });
  authenticated.post("/charges/codi", async (c) => {
    const blocked = await blockedAccess(c.get("account"));
    if (blocked) return blocked;
    const input = chargeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_charge", "Elige un método, un monto y un teléfono válido si usas Push.");
    return createCharge(c.get("account"), input.data);
  });
  authenticated.post("/gifts", async (c) => {
    const account = c.get("account");
    const blocked = await blockedAccess(account);
    if (blocked) return blocked;
    if (!await store.rate("gift:" + account, 12)) return limit();
    const input = giftCertificateInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_gift", "Revisa el correo, el monto, el destinatario y la nota.");
    const outcome = await giftService.sendFromBalance(account, input.data);
    if (!outcome.ok) {
      if (outcome.reason === "insufficient_balance") {
        return apiError(402, "insufficient_balance", "Saldo disponible insuficiente para enviar este regalo.", {
          balance_mxn: outcome.balance_mxn,
        });
      }
      if (outcome.reason === "handle_not_found") return unknownHandle();
      return apiError(400, "self_gift", "No puedes regalarte tu propio saldo.");
    }
    return c.json(outcome.value, 201);
  });
  // Turns balance into a gift voucher (code CLBE-XXXX-XXXX). The code is in this response only.
  authenticated.post("/gifts/vouchers", async (c) => {
    const account = c.get("account");
    const blocked = await blockedAccess(account);
    if (blocked) return blocked;
    if (!await store.rate("giftv:" + account, 12)) return limit();
    const input = giftVoucherInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_gift", "Revisa el correo, el monto, tu nombre y la nota.");
    const outcome = await giftVoucherService.issue(account, input.data);
    if (!outcome.ok) {
      return apiError(402, "insufficient_balance", "Saldo disponible insuficiente para emitir este voucher.", {
        balance_mxn: outcome.balance_mxn,
      });
    }
    return c.json(outcome.value, 201);
  });
  // Chat web threads saved per account (017_chat_threads), so the history follows the account across devices.
  const chatThreads = new ChatThreadStore(store.pool);
  const threadId = z.string().uuid();
  authenticated.get("/chat/threads", async (c) => {
    if (!await store.rate("threads:read:" + c.get("account"), 60)) return limit();
    return c.json({ data: await chatThreads.list(c.get("account")) });
  });
  authenticated.put("/chat/threads/:id", async (c) => {
    const account = c.get("account");
    if (!await store.rate("threads:write:" + account, 120)) return limit();
    const id = threadId.safeParse(c.req.param("id"));
    const input = threadBody.safeParse(await c.req.json().catch(() => null));
    if (!id.success || !input.success) return apiError(400, "invalid_thread", "Revisa el hilo que intentas guardar.");
    return c.json(await chatThreads.put(account, id.data, input.data));
  });
  authenticated.delete("/chat/threads/:id", async (c) => {
    const account = c.get("account");
    if (!await store.rate("threads:write:" + account, 120)) return limit();
    const id = threadId.safeParse(c.req.param("id"));
    if (!id.success) return apiError(400, "invalid_thread", "Revisa el hilo que intentas borrar.");
    await chatThreads.remove(account, id.data);
    return c.json({ ok: true });
  });
  authenticated.delete("/chat/threads", async (c) => {
    const account = c.get("account");
    if (!await store.rate("threads:write:" + account, 120)) return limit();
    await chatThreads.clear(account);
    return c.json({ ok: true });
  });
  authenticated.post("/threads/notify", async (c) => {
    const account = c.get("account");
    if (!await store.rate("notify:" + account, 60)) return limit();
    const input = threadInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_thread", "Revisa el título, el UUID y la fecha de inicio.");
    const cost = await store.notify(account, input.data);
    return c.json({ ok: true, cost_mxn: cost });
  });
  authenticated.get("/events", async (c) => {
    const account = c.get("account");
    const result = cursorSchema.safeParse(c.req.header("Last-Event-ID") ?? c.req.query("cursor") ?? "0");
    if (!result.success) return apiError(400, "invalid_cursor", "El cursor de eventos es inválido.");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      let cursor = result.data;
      let lastHeartbeat = Date.now();
      await stream.write(": connected\n\n");
      while (!stream.aborted && !stream.closed) {
        const records = await store.events(account, cursor);
        for (const { id, payload } of records) {
          await stream.writeSSE({ event: payload.type, data: JSON.stringify(payload), id });
          cursor = id;
        }
        if (Date.now() - lastHeartbeat >= 25_000) {
          await stream.write(": heartbeat\n\n");
          lastHeartbeat = Date.now();
        }
        await stream.sleep(records.length === 100 ? 0 : 150);
      }
    }, () => console.error("Flujo de eventos interrumpido"));
  });

  app.route("/v1", authenticated);

  app.post("/webhooks/pey", async (c) => {
    const raw = new Uint8Array(await c.req.arrayBuffer());
    const result = await webhook.process(raw, c.req.header());
    if (result === "unauthorized") return c.json({ error: "signature_invalid" }, 401);
    if (result === "invalid") return c.json({ error: "invalid_event" }, 400);
    if (result === "mismatch") return c.json({ error: "charge_mismatch" }, 422);
    // Someone just paid to use the model: start the GPU now so the ~2.5 min cold start overlaps the wait.
    // A $0.01 early-access payment does not: trial accounts use the GPU only while it is already on.
    if (result === "credited") triggerWarmup("payment");
    return c.json({ ok: true });
  });
  return app;
}

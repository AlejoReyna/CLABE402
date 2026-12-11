import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { setCookie } from "hono/cookie";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import {
  createChargeInput, fundHandle, fundInput, giftCertificateInput, giftVoucherInput, routingInput, threadInput, threadSessionId,
} from "@refillmx/shared";
import type { PostgresStore } from "../adapters/postgres.js";
import type { Charges } from "../application/charges.js";
import { GiftCertificates } from "../application/gifts.js";
import { GiftVouchers } from "../application/gift-vouchers.js";
import type { PaymentWebhook } from "../application/webhook.js";
import { apiError } from "../application/chat.js";
import type { ChatGateway } from "../application/chat.js";
import { createChatInput, defaultMaxCompletionTokens } from "../domain/chat.js";
import { createResponsesInput, toChatRequest } from "../domain/responses.js";
import { createMessagesInput, messagesToChat, toAnthropicError } from "../domain/messages.js";
import { modelRoutingStrategy } from "../domain/model-routing.js";
import { redeemInput } from "../domain/voucher.js";
import { gateCookie, inviteGate, robotsTxt } from "./gate.js";
import { createAdminRouter } from "./admin.js";
import { money } from "../domain/money.js";
import { decimal } from "../domain/money.js";
import { InflightGate, releaseWhenDone } from "../domain/capacity.js";
import type { catalog } from "../domain/catalog.js";

type Model = ReturnType<typeof catalog>[number];
import type { ChatRequest } from "../ports/services.js";
import type { GpuStatus } from "../domain/gpu-status.js";
import { publicPricing } from "../domain/pricing.js";
import type { CostBasis } from "../domain/pricing.js";
import { wakeRequester } from "../domain/wake-guard.js";
import type { WakeGuard } from "../domain/wake-guard.js";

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
  maxCompletionTokens?: number;
  publicOrigin?: string;
  /** Extra browser origins allowed by CORS on /v1/*, e.g. the static voucher terminal. */
  terminalOrigins?: string[];
  /** Max voucher redemptions per network (hashed IP) in 24 h. */
  voucherPerIpDaily?: number;
  allowTestCent?: boolean;
  /** Hide the site behind a redeemed voucher (see gate.ts). Off by default. */
  inviteRequired?: boolean;
  /** Secret for /v1/admin/*. Without it those routes answer 404. */
  adminToken?: string;
  /** ADMIN_API_KEY for the Admin Console; falls back to adminToken. */
  adminApiKey?: string;
  /** Extra browser origins allowed by CORS on /v1/admin/* (standalone admin build). */
  adminOrigins?: string[];
  minChatReserveMxn?: string;
  /**
   * Voucher campaigns whose accounts get the priority lane (the judges): their own rate limit, no
   * public in-flight cap on the GPU, and an automatic answer from the secondary model while the GPU starts.
   */
  priorityCampaigns?: string[];
  /** Public in-flight requests on the GPU model, in total and per account. Undefined = no cap. */
  publicGpuInflight?: { total: number; perAccount: number };
  /** Requests per minute for one priority account. */
  priorityRatePerMinute?: number;
  fundPage?: ReturnType<typeof import("@hono/node-server/serve-static").serveStatic>;
  /** AWS cost each price must cover, published by GET /v1/public/pricing. Defaults to DEFAULT_COST_BASIS. */
  costBasis?: CostBasis;
  /** FX and markup the ledger bills with, so the public price list is the same math. */
  fx?: bigint;
  markup?: bigint;
  /** Caps on cold GPU starts per account and per network. Undefined = no cap. */
  wakeGuard?: WakeGuard;
};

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
  store, charges, chat, webhook, gifts, giftVouchers, models, warmup, publicOrigin, fundPage, maxCompletionTokens, allowTestCent = false,
  terminalOrigins = [], voucherPerIpDaily = 2, inviteRequired = false, adminToken, adminApiKey, adminOrigins = [], minChatReserveMxn,
  priorityCampaigns = [], publicGpuInflight, priorityRatePerMinute = 120, gpuStatus, costBasis,
  fx = 19_770_000n, markup = 1_200_000n, wakeGuard,
}: Deps) {
  const app = new Hono();
  const giftService = gifts ?? new GiftCertificates(store, undefined, publicOrigin);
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
  // Registra cada respuesta de error de /v1/* (sin texto, cuenta ni IP) para ver qué falla en /admin.
  // Tope en memoria para que un barrido de bots no llene la tabla.
  let errorWindow = { minute: 0, count: 0 };
  app.use("/v1/*", async (c, next) => {
    await next();
    const status = c.res.status;
    if (status < 400 || c.req.path.startsWith("/v1/admin") || c.req.path === "/v1/gpu/status") return;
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
    allowHeaders: ["Authorization", "Content-Type", "Last-Event-ID", "X-RefillMX-Session"],
    allowMethods: ["GET", "POST", "PATCH", "OPTIONS"],
    maxAge: 600,
  }));
  if (inviteRequired) {
    app.use("*", inviteGate((key) => store.authenticate(key)));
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
  app.use("*", async (c, next) =>
    (c.req.path.endsWith("/chat/completions") || c.req.path.endsWith("/responses") || c.req.path.endsWith("/messages")
      ? chatBody : smallBody)(c, next));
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
    if (!gpuStatus) {
      const now = new Date().toISOString();
      return c.json({ state: "ready", since: null, normal_seconds: 0, checked_at: now } satisfies GpuStatus);
    }
    return c.json(await gpuStatus());
  });
  app.get("/v1/public/config", (c) => c.json({ allow_test_cent: allowTestCent }));
  // Price list and tokens per recharge for the home page. Same catalog and quote() the ledger bills with, plus the
  // AWS cost each price covers, so anyone can check the figures. Open (no voucher): it reads no account and spends nothing.
  const pricingBody = publicPricing(models, fx, markup, costBasis);
  app.get("/v1/public/pricing", (c) => {
    c.header("Cache-Control", "public, max-age=300");
    return c.json(pricingBody);
  });
  // max_output_tokens tells coding clients the largest max_tokens this gateway accepts, so their config can match it.
  const maxOutputTokens = Math.min(maxCompletionTokens ?? defaultMaxCompletionTokens, 4096);
  app.get("/v1/models", (c) => c.json({
    object: "list", data: models.map((m) => ({ ...m.public, max_output_tokens: maxOutputTokens })),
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
  } as const;
  app.post("/v1/vouchers/redeem", async (c) => {
    const ip = clientIp(c);
    if (!await store.rate("voucher:ip:" + ip, 10, 3600) || !await store.rate("voucher:global", 60)) return limit();
    const input = redeemInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_voucher", "Escribe un código válido.");
    const outcome = await store.redeemVoucher(input.data.code, ip, voucherPerIpDaily);
    if (!outcome.ok) {
      const [status, code, message] = voucherErrors[outcome.reason];
      return apiError(status, code, message);
    }
    if (inviteRequired) {
      setCookie(c, gateCookie, outcome.api_key, {
        httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400,
      });
    }
    return c.json({ api_key: outcome.api_key, handle: outcome.handle, balance_mxn: money(outcome.balance) }, 201);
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

  // Admin Console API (/v1/admin/*): timing-safe ADMIN_API_KEY, 404 when unconfigured.
  // Includes the legacy paid-voucher mint (POST /vouchers with method) and charge lookup.
  app.route("/v1/admin", createAdminRouter({
    store, charges, adminKey: adminApiKey ?? adminToken,
    primaryModelId: models[0]!.public.id, allowTestCent,
    minChatReserveMxn: minChatReserveMxn ?? "0.100000",
    warmupStatus: () => ({ status: warmupStatus, checked_at: warmupCheckedAt }),
    triggerWarmup: () => triggerWarmup("request"),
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
    try {
      const charge = await charges.create(account, input, fund);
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
    // Who is asking, so a cold GPU start can be counted against this account and network (domain/wake-guard.ts).
    await wakeRequester.run({ account, ip: clientIp(c), priority: () => isPriority(account) }, next);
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
    const canPay = await store.spendableMicros(account) >= minSpendToWake;
    if (canPay) triggerWarmup("request");
    // needs_balance tells a waiting client (CLI `clabe402 gpu`, the chat) to stop polling: nothing will wake the GPU.
    // wake_limited: this account used up today's cold starts (domain/wake-guard.ts); the GPU stays off for it.
    const limited = canPay && warmupStatus !== "ready" && wakeGuard?.deniedRecently(account);
    return c.json({
      status: warmupStatus, model: primary.public.id, checked_at: warmupCheckedAt,
      ...(warmupStatus !== "ready" && !canPay ? { needs_balance: true } : {}),
      ...(limited ? { wake_limited: true, ...(models[1] ? { alternative_model: models[1].public.id } : {}) } : {}),
    }, 202);
  });
  authenticated.get("/account/balance", async (c) => c.json(await store.snapshot(c.get("account"))));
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
  async function prepareInference(c: Context, account: string, request: Pick<ChatRequest, "model" | "messages">) {
    const mode = await store.routingMode(account);
    const primary = models[0]!;
    const secondary = models[1];
    const strategy = modelRoutingStrategy(mode, primary.public.id, secondary?.public.id);
    const selected = strategy.select(request);
    const model = models.find((m) => m.public.id === selected);
    if (!model) return { error: apiError(404, "model_not_found", "El modelo no existe en este catálogo.") };
    const session = threadSessionId.optional().safeParse(c.req.header("X-RefillMX-Session"));
    if (!session.success) return { error: apiError(400, "invalid_session", "X-RefillMX-Session debe ser un UUID.") };
    const fallbackModel = mode === "auto_saver" && secondary && selected === secondary.public.id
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

  // The public shares one global bucket; a priority account has its own, so nobody can crowd it out.
  async function checkChatRateLimit(c: Context, account: string, priority = false) {
    if (priority) return store.rate("chat:priority:" + account, priorityRatePerMinute, 60);
    return await store.rate("chat:ip:" + clientIp(c), 30, 60) &&
      await store.rate("chat:" + account, 60) &&
      await store.rate("chat:global", 120, 60);
  }

  const publicGate = publicGpuInflight ? new InflightGate(publicGpuInflight.total, publicGpuInflight.perAccount) : undefined;
  const gpuModelId = models[0]!.public.id;
  const secondaryModel = models[1];
  /**
   * Runs one inference with the lane rules: the public holds at most part of the GPU's slots; a judge
   * skips that cap and, when the GPU is cold, gets the answer from the secondary model right away.
   */
  async function inLane(account: string, priority: boolean, model: Model, run: (lane: {
    coldFallbackModel?: Model; alternativeModelId?: string;
  }) => Promise<Response>) {
    const onGpu = model.public.id === gpuModelId;
    const lane = onGpu && secondaryModel
      ? priority ? { coldFallbackModel: secondaryModel } : { alternativeModelId: secondaryModel.public.id }
      : {};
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

  authenticated.post("/chat/completions", async (c) => {
    const account = c.get("account");
    const priority = await isPriority(account);
    if (!await checkChatRateLimit(c, account, priority)) return limit();
    const input = chatInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa el formato del modelo, mensajes y opciones.", {
      fields: input.error.issues.map((issue) => issue.path.join(".")),
    });
    const resolved = await prepareInference(c, account, input.data);
    if ("error" in resolved) return resolved.error;
    return inLane(account, priority, resolved.model, (lane) => chat.run(account, resolved.model, input.data, {
      sessionId: resolved.sessionId, fallbackModel: resolved.fallbackModel, ...lane,
      signal: c.req.raw.signal, maxCompletionTokens,
    }));
  });

  authenticated.post("/responses", async (c) => {
    const account = c.get("account");
    const priority = await isPriority(account);
    if (!await checkChatRateLimit(c, account, priority)) return limit();
    const input = responsesInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa el formato del modelo, input y opciones.", {
      fields: input.error.issues.map((issue) => issue.path.join(".")),
    });
    const chatRequest = toChatRequest(input.data);
    const resolved = await prepareInference(c, account, chatRequest);
    if ("error" in resolved) return resolved.error;
    return inLane(account, priority, resolved.model, (lane) => chat.runResponses(account, resolved.model, chatRequest, {
      sessionId: resolved.sessionId,
      fallbackModel: resolved.fallbackModel,
      ...lane,
      signal: c.req.raw.signal,
      maxCompletionTokens,
      suggestCharge: publicOrigin ? async (targetAccount: string) => {
        if (!await store.rate("automatic:" + targetAccount, 6) || !await store.rate("automatic:global", 60)) {
          return null;
        }
        return charges.create(targetAccount, { method: "link", amount_mxn: allowTestCent ? 0.01 : 20 });
      } : undefined,
    }));
  });
  // Anthropic Messages for Claude Code (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN). Claude Code also sends
  // background requests for Claude model ids (Haiku) unless ANTHROPIC_DEFAULT_HAIKU_MODEL is set; those, and any
  // id outside the catalog, run on the primary open model so a missing setting does not break the session.
  authenticated.post("/messages", async (c) => {
    const account = c.get("account");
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
    const response = await inLane(account, priority, resolved.model, (lane) => chat.runMessages(account, resolved.model, chatRequest, {
      sessionId: resolved.sessionId,
      fallbackModel: resolved.fallbackModel,
      ...lane,
      signal: c.req.raw.signal,
      maxCompletionTokens,
      suggestCharge: publicOrigin ? async (targetAccount: string) => {
        if (!await store.rate("automatic:" + targetAccount, 6) || !await store.rate("automatic:global", 60)) {
          return null;
        }
        return charges.create(targetAccount, { method: "link", amount_mxn: allowTestCent ? 0.01 : 20 });
      } : undefined,
    }));
    return response.ok ? response : toAnthropicError(response);
  });
  // Optional for Claude Code (it falls back to its own estimate); a rough count is enough for /context.
  authenticated.post("/messages/count_tokens", async (c) => {
    const raw = await c.req.text();
    return c.json({ input_tokens: Math.ceil(raw.length / 3.5) });
  });
  authenticated.post("/charges/codi", async (c) => {
    const input = chargeInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_charge", "Elige un método, un monto y un teléfono válido si usas Push.");
    return createCharge(c.get("account"), input.data);
  });
  authenticated.post("/gifts", async (c) => {
    const account = c.get("account");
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
    if (result === "credited") triggerWarmup("payment");
    return c.json({ ok: true });
  });
  return app;
}

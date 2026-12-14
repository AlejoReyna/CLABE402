import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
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
import { newVoucherCode, redeemInput } from "../domain/voucher.js";
import { gateCookie, inviteGate, robotsTxt } from "./gate.js";
import { decimal, money } from "../domain/money.js";
import type { catalog } from "../domain/catalog.js";
import type { ChatRequest } from "../ports/services.js";

type Deps = {
  store: PostgresStore;
  charges: Charges;
  chat: ChatGateway;
  webhook: PaymentWebhook;
  gifts?: GiftCertificates;
  giftVouchers?: GiftVouchers;
  models: ReturnType<typeof catalog>;
  warmup?: () => Promise<boolean>;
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
  fundPage?: ReturnType<typeof import("@hono/node-server/serve-static").serveStatic>;
};

const chargeId = z.string().uuid();
const cursorSchema = z.string().regex(/^\d{1,19}$/).refine((v) => BigInt(v) <= 9_223_372_036_854_775_807n);
const limit = apiError.bind(null, 429, "rate_limit", "Demasiadas solicitudes. Intenta en un momento.");

function clientIp(c: Context) {
  const ip = c.req.header("X-Forwarded-For")?.split(",").map((value) => value.trim()).find((value) => isIP(value));
  return ip ? createHash("sha256").update(ip).digest("hex").slice(0, 16) : "unknown";
}

export function createApp({
  store, charges, chat, webhook, gifts, giftVouchers, models, warmup, publicOrigin, fundPage, maxCompletionTokens, allowTestCent = false,
  terminalOrigins = [], voucherPerIpDaily = 2, inviteRequired = false, adminToken,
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
  app.use("/v1/*", cors({
    origin: (origin) => ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", publicOrigin,
      ...terminalOrigins].includes(origin) ? origin : undefined,
    allowHeaders: ["Authorization", "Content-Type", "Last-Event-ID", "X-RefillMX-Session"],
    allowMethods: ["GET", "POST", "OPTIONS"],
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
  app.use("*", bodyLimit({
    maxSize: 384 * 1024,
    onError: () => apiError(413, "payload_too_large", "La solicitud supera el tamaño permitido."),
  }));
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
  app.get("/v1/public/config", (c) => c.json({ allow_test_cent: allowTestCent }));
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
  app.post("/v1/warmup", async (c) => {
    if (!await store.rate("warmup:ip:" + clientIp(c), 10, 60)) return limit();
    const primary = models[0]!;
    triggerWarmup("request");
    return c.json({ status: warmupStatus, model: primary.public.id, checked_at: warmupCheckedAt }, 202);
  });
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

  // Paid voucher batches. The batch is backed by one CoDi charge for count × amount × uses, and its codes only
  // redeem once the signed Pey webhook marks that charge PAID. Operator-only: send ADMIN_TOKEN as Bearer.
  const adminDigest = adminToken ? createHash("sha256").update(adminToken).digest() : undefined;
  const matchesAdmin = (given?: string) =>
    Boolean(adminDigest && given && timingSafeEqual(createHash("sha256").update(given).digest(), adminDigest));
  const isAdmin = (c: Context) => matchesAdmin(/^Bearer (\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1]);

  const gateInput = z.object({ token: z.string().trim().min(16).max(200) }).strict();
  app.post("/v1/auth/gate", async (c) => {
    const ip = clientIp(c);
    if (!await store.rate("gate:ip:" + ip, 10, 3600)) return limit();
    const input = gateInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_gate_key", "Escribe una clave de acceso válida.");
    const token = input.data.token;
    const isOperator = matchesAdmin(token);
    let apiKey: string | undefined;
    let handle = "";
    if (isOperator) {
      const session = await store.createSession();
      apiKey = session.api_key;
      handle = session.handle;
    } else if (/^sk-refill-[\w-]{43}$/.test(token) && await store.authenticate(token)) {
      apiKey = token;
    }
    if (!apiKey) return apiError(401, "invalid_gate_key", "Clave de administrador o API key inválida.");
    if (inviteRequired) {
      setCookie(c, gateCookie, apiKey, {
        httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 30 * 86_400,
      });
    }
    return c.json({ api_key: apiKey, handle, admin: isOperator }, 200);
  });
  const mintInput = z.object({
    count: z.number().int().min(1).max(100),
    amount_mxn: z.number().min(1).max(100).multipleOf(0.01),
    uses: z.number().int().min(1).max(10).default(1),
    days: z.number().int().min(1).max(90).default(14),
    campaign: z.string().regex(/^[\w-]{1,40}$/).default("amigos"),
    method: z.enum(["qr", "push"]).default("qr"),
    phone_mx: z.string().regex(/^\d{10}$/).optional(),
  }).strict().refine((v) => (v.method === "push") === Boolean(v.phone_mx));
  app.post("/v1/admin/vouchers", async (c) => {
    if (!adminDigest) return apiError(404, "not_found", "No encontrado.");
    if (!await store.rate("admin:ip:" + clientIp(c), 20, 3600)) return limit();
    if (!isAdmin(c)) return apiError(401, "invalid_admin_token", "Token de administración inválido.");
    const input = mintInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa count, amount_mxn, uses, days, method y phone_mx.");
    const total = Math.round(input.data.count * input.data.amount_mxn * input.data.uses * 100) / 100;
    if (total < 20 || total > 2000) return apiError(400, "invalid_total", "El cobro total debe estar entre $20 y $2000 MXN.");
    const codes = Array.from({ length: input.data.count }, newVoucherCode);
    const charge = await charges.create(await store.voucherPayerAccount(), {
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
  });
  app.get("/v1/admin/vouchers/:chargeId", async (c) => {
    if (!adminDigest) return apiError(404, "not_found", "No encontrado.");
    if (!await store.rate("admin:ip:" + clientIp(c), 600, 3600)) return limit();
    if (!isAdmin(c)) return apiError(401, "invalid_admin_token", "Token de administración inválido.");
    const id = chargeId.safeParse(c.req.param("chargeId"));
    const found = id.success ? await store.getCharge(id.data) : null;
    if (!found) return apiError(404, "not_found", "No se encontró este cobro.");
    return c.json({ status: found.status });
  });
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
    await next();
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

  async function checkChatRateLimit(c: Context, account: string) {
    return await store.rate("chat:ip:" + clientIp(c), 30, 60) &&
      await store.rate("chat:" + account, 60) &&
      await store.rate("chat:global", 120, 60);
  }

  authenticated.post("/chat/completions", async (c) => {
    const account = c.get("account");
    if (!await checkChatRateLimit(c, account)) return limit();
    const input = chatInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa el formato del modelo, mensajes y opciones.", {
      fields: input.error.issues.map((issue) => issue.path.join(".")),
    });
    const resolved = await prepareInference(c, account, input.data);
    if ("error" in resolved) return resolved.error;
    return chat.run(account, resolved.model, input.data, {
      sessionId: resolved.sessionId, fallbackModel: resolved.fallbackModel,
      signal: c.req.raw.signal, maxCompletionTokens,
    });
  });

  authenticated.post("/responses", async (c) => {
    const account = c.get("account");
    if (!await checkChatRateLimit(c, account)) return limit();
    const input = responsesInput.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return apiError(400, "invalid_request", "Revisa el formato del modelo, input y opciones.", {
      fields: input.error.issues.map((issue) => issue.path.join(".")),
    });
    const chatRequest = toChatRequest(input.data);
    const resolved = await prepareInference(c, account, chatRequest);
    if ("error" in resolved) return resolved.error;
    return chat.runResponses(account, resolved.model, chatRequest, {
      sessionId: resolved.sessionId,
      fallbackModel: resolved.fallbackModel,
      signal: c.req.raw.signal,
      maxCompletionTokens,
      suggestCharge: publicOrigin ? async (targetAccount: string) => {
        if (!await store.rate("automatic:" + targetAccount, 6) || !await store.rate("automatic:global", 60)) {
          return null;
        }
        return charges.create(targetAccount, { method: "link", amount_mxn: allowTestCent ? 0.01 : 20 });
      } : undefined,
    });
  });
  // Anthropic Messages for Claude Code (ANTHROPIC_BASE_URL + ANTHROPIC_AUTH_TOKEN). Claude Code also sends
  // background requests for Claude model ids (Haiku) unless ANTHROPIC_DEFAULT_HAIKU_MODEL is set; those, and any
  // id outside the catalog, run on the primary open model so a missing setting does not break the session.
  authenticated.post("/messages", async (c) => {
    const account = c.get("account");
    if (!await checkChatRateLimit(c, account)) return toAnthropicError(limit());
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
    const response = await chat.runMessages(account, resolved.model, chatRequest, {
      sessionId: resolved.sessionId,
      fallbackModel: resolved.fallbackModel,
      signal: c.req.raw.signal,
      maxCompletionTokens,
      suggestCharge: publicOrigin ? async (targetAccount: string) => {
        if (!await store.rate("automatic:" + targetAccount, 6) || !await store.rate("automatic:global", 60)) {
          return null;
        }
        return charges.create(targetAccount, { method: "link", amount_mxn: allowTestCent ? 0.01 : 20 });
      } : undefined,
    });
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

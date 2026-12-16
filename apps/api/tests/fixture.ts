import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import OpenAI from "openai";
import { Webhook } from "standardwebhooks";
import { accountSchema, chargeSchema, sessionSchema } from "@refillmx/shared";
import type { Charge } from "@refillmx/shared";
import { PostgresStore } from "../src/adapters/postgres.js";
import { PeyHttp } from "../src/adapters/pey.js";
import { PeyEventLog } from "../src/adapters/pey-events.js";
import { AuditStore } from "../src/adapters/audit-store.js";
import { UpstreamHttp } from "../src/adapters/upstream.js";
import { ChatGateway } from "../src/application/chat.js";
import { Charges } from "../src/application/charges.js";
import { PaymentWebhook } from "../src/application/webhook.js";
import { catalog } from "../src/domain/catalog.js";
import { createApp } from "../src/http/app.js";
import { mountChatSite } from "../src/http/chat-site.js";
import type { ExtraModelOption } from "../src/domain/catalog.js";
import { defaultPromoPolicy } from "../src/domain/promo.js";

export async function listen(app: { fetch: Hono["fetch"] }) {
  const server = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing test server address");
  return { url: "http://127.0.0.1:" + address.port, close: () => {
    server.close();
    if ("closeAllConnections" in server) server.closeAllConnections();
  } };
}

export type FixtureAppOptions = {
  /** Replaces the default secondary model (e.g. a managed Bedrock one). */
  secondaryModel?: import("../src/domain/catalog.js").SecondaryModelOption;
  webSearch?: import("../src/ports/services.js").WebSearchProvider;
  harness?: import("../src/application/chat.js").HarnessOptions;
  inviteRequired?: boolean; adminToken?: string; adminApiKey?: string; adminOtpEmail?: string;
  adminOtpNotifier?: import("../src/ports/services.js").AdminOtpNotifier;
  cliNpxEnabled?: boolean; priorityCampaigns?: string[]; publicGpuInflight?: { total: number; perAccount: number }; priorityRatePerMinute?: number;
  activeSeats?: { policy: import("../src/domain/capacity.js").SeatPolicy; ownerAccounts: string[]; models: string[] };
  trial?: { maxInflight: number; ratePerMinute: number; maxCompletionTokens: number; wakesGpu: boolean };
  gpuStatus?: () => Promise<import("../src/domain/gpu-status.js").GpuStatus>;
  auditGpuStatus?: () => Promise<import("../src/http/audit.js").AuditGpuStatus>;
  earlyAccessPerIpDaily?: number;
  /** More catalog models (e.g. Gemma on Cloud Run). The fixture's one upstream serves them, keyed by upstream id. */
  extraModels?: ExtraModelOption[];
  chatModels?: { visible: string[]; default?: string };
  /** Email sign-up. With enabled and no notifier, a fake one captures the codes in env.loginCodes. */
  emailLogin?: {
    enabled: boolean;
    notifier?: import("../src/ports/services.js").LoginCodeNotifier;
    signupsPerIpDaily?: number;
    welcomeMxn?: number;
  };
  topupPricing?: import("../src/domain/promo.js").TopupPricingPolicy;
};

export async function fixture(
  enableSecondary = false, bankAccountId?: string, minReservation?: bigint, appOptions: FixtureAppOptions = {},
) {
  const database = process.env.TEST_DATABASE_URL;
  if (!database) throw new Error("Set TEST_DATABASE_URL to a migrated test database");
  const store = new PostgresStore(database);
  await store.health();
  // The test database is shared by every file: no promo budget unless a test sets one.
  store.promo = { ...defaultPromoPolicy, budgetDayMicros: 10n ** 15n, budgetTotalMicros: 10n ** 15n, slotsPerMethod: 0, earlyAccess: {
    ...defaultPromoPolicy.earlyAccess, daily: 1_000_000 } };
  const state = {
    calls: 0,
    modelProbes: 0,
    lastProbeAuth: undefined as string | undefined,
    gate: undefined as undefined | Promise<void>,
    timeout: false,
    upstreamStatus: undefined as number | undefined,
    warmupStatus: 200,
    omitUsage: false,
    secondaryStatus: undefined as number | undefined,
    upstreamBody: {} as Record<string, unknown>,
    upstreamModels: [] as unknown[],
    onChatCompletion: undefined as undefined | ((body: Record<string, unknown>) => Response | undefined),
    peyRequests: [] as { path: string; body: Record<string, unknown> }[],
    /** When set, the fake pey answers every charge with this HTTP status. */
    peyStatus: undefined as number | undefined,
  };
  const provider = new Hono();
  const usage = { prompt_tokens: 220, completion_tokens: 100, total_tokens: 320 };
  const choices = [{ index: 0, message: { role: "assistant", content: "Listo desde el gateway." }, finish_reason: "stop" }];
  provider.get("/models", (c) => {
    state.modelProbes++;
    state.lastProbeAuth = c.req.header("Authorization");
    if (state.warmupStatus !== 200) return c.json({ error: "warming" }, state.warmupStatus as 503);
    return c.json({ object: "list", data: [{ id: "Qwen/Qwen3.6-35B-A3B-FP8", object: "model" }] });
  });
  provider.post("/chat/completions", async (c) => {
    state.calls++;
    state.upstreamBody = await c.req.json();
    state.upstreamModels.push(state.upstreamBody.model);
    await state.gate;
    if (state.timeout) return c.json({ error: "timeout" }, 504);
    if (state.upstreamStatus) return Response.json({ error: "warming" }, { status: state.upstreamStatus });
    if (state.upstreamBody.model === "Qwen/Qwen3.6-35B-A3B-Pro" && state.secondaryStatus) {
      return Response.json({ error: "model unavailable" }, { status: state.secondaryStatus });
    }
    const custom = state.onChatCompletion?.(state.upstreamBody);
    if (custom) return custom;
    if (!state.upstreamBody.stream) return c.json({
      id: "chatcmpl-fixture", object: "chat.completion", created: 0, model: state.upstreamBody.model, choices, usage,
    });
    const base = { id: "chatcmpl-fixture", object: "chat.completion.chunk", created: 0, model: state.upstreamBody.model };
    const frames = [
      { ...base, choices: [{ index: 0, delta: {
        role: "assistant", content: "Listo desde el gateway.",
        ...(state.omitUsage ? { reasoning_content: "analizo", tool_calls: [{ function: { arguments: "{}" } }] } : {}),
      }, finish_reason: null }] },
      ...(state.omitUsage ? [] : [{ ...base, choices: [], usage }]),
    ];
    return c.body(frames.map((value) => "data: " + JSON.stringify(value) + "\n\n").join("") + "data: [DONE]\n\n",
      200, { "Content-Type": "text/event-stream" });
  });
  provider.post("/codi/:channel", async (c) => {
    const body = await c.req.json();
    state.peyRequests.push({ path: c.req.path, body });
    if (state.peyStatus) return Response.json({ error: "rejected" }, { status: state.peyStatus });
    if (c.req.param("channel") === "pn") return c.json({ transactionId: randomUUID(), codiId: "00000000000000000000" });
    return c.json({ id: randomUUID(), qrString: "isolated-test-qr-fixture" }, 201);
  });

  const upstream = await listen(provider);
  const secret = randomBytes(32).toString("base64");
  const signer = new Webhook(secret);
  const { extraModels, secondaryModel, ...createOptions } = appOptions;
  const models = catalog(19_770_000n, 1_200_000n, {
    ...(secondaryModel ? { secondaryModel } : enableSecondary ? { secondaryModel: {
      id: "qwen3.6-35b-a3b-pro",
      label: "Qwen 3.6 35B A3B Pro (Apache 2.0)",
      upstream: "Qwen/Qwen3.6-35B-A3B-Pro",
    } } : {}),
    ...(extraModels ? { extraModels } : {}),
  });
  const peyEvents = new PeyEventLog(store.pool);
  const charges = new Charges(store,
    new PeyHttp(upstream.url, "fixture-only", "https://refill.example", bankAccountId), secret, peyEvents);
  const llm = new UpstreamHttp(upstream.url, "fixture-only");
  const gateway = new ChatGateway(store, llm, async (account) =>
    charges.create(account, { method: "qr", amount_mxn: 20 }), 19_770_000n, 1_200_000n, minReservation,
    appOptions.webSearch ? { searchEnabled: true } : {}, appOptions.webSearch, appOptions.harness);
  const ui = fileURLToPath(new URL("../../ui/dist/", import.meta.url));
  const indexPage = serveStatic({ path: ui + "index.html" });
  // OTP del panel: con adminOtpEmail y sin notifier propio, uno falso captura los codigos en env.otpSent.
  const otpSent: { to: string; code: string; expiresMinutes: number }[] = [];
  const appOptionsWithOtp = createOptions.adminOtpEmail && !createOptions.adminOtpNotifier
    ? { ...createOptions, adminOtpNotifier: { async sendAdminOtp(p: { to: string; code: string; expiresMinutes: number }) { otpSent.push({ ...p }); return true; } } }
    : createOptions;
  const loginCodes: { to: string; code: string; expiresMinutes: number }[] = [];
  if (appOptionsWithOtp.emailLogin?.enabled && !appOptionsWithOtp.emailLogin.notifier) {
    appOptionsWithOtp.emailLogin = { ...appOptionsWithOtp.emailLogin,
      notifier: { async sendLoginCode(p) { loginCodes.push({ ...p }); return true; } } };
  }
  const auditKey = createOptions.adminApiKey ?? createOptions.adminToken;
  const audit = auditKey ? new AuditStore(store.pool, auditKey) : undefined;
  const giftEmails: import("../src/ports/services.js").GiftEmailPayload[] = [];
  const giftEmailNotifier = { async sendGiftCertificate(p: import("../src/ports/services.js").GiftEmailPayload) { giftEmails.push({ ...p }); return true; } };
  const app = createApp({ store, charges, chat: gateway,
    webhook: new PaymentWebhook(secret, store, peyEvents, giftEmailNotifier, "https://refill.example"), models,
    ...(audit ? { audit } : {}),
    warmup: () => llm.warmup(),
    publicOrigin: "https://refill.example", fundPage: indexPage, allowTestCent: minReservation !== undefined, minChatReserveMxn: "0.100000",
    terminalOrigins: ["https://terminal.example"], ...appOptionsWithOtp });
  app.get("/assets/*", serveStatic({ root: ui }));
  app.get("/kubo.svg", serveStatic({ root: ui }));
  app.get("/logo.png", serveStatic({ root: ui }));
  app.get("/favicon.png", serveStatic({ root: ui }));
  app.get("/", indexPage);
  app.get("/pay/:id", indexPage);
  // The web chat exactly as production mounts it (apps/chat/dist; build it first: pnpm --filter chat build).
  mountChatSite(app, fileURLToPath(new URL("../../chat/dist/", import.meta.url)));
  const fixtureIp = "2001:db8::" + randomBytes(8).toString("hex").match(/.{4}/g)!.join(":");
  const server = await listen({
    fetch(request, ...args) {
      if (request.headers.has("X-Forwarded-For")) return app.fetch(request, ...args);
      const headers = new Headers(request.headers);
      headers.set("X-Forwarded-For", fixtureIp);
      return app.fetch(new Request(request, { headers }), ...args);
    },
  });
  const url = server.url;

  async function session() {
    const { api_key: key, handle } = sessionSchema.parse(await (await fetch(url + "/v1/demo/session", { method: "POST" })).json());
    const id = await store.authenticate(key);
    if (!id) throw new Error("Test account missing");
    const headers = { Authorization: "Bearer " + key };
    const client = new OpenAI({ baseURL: url + "/v1", apiKey: key, maxRetries: 0 });
    return { id, key, handle, headers, client, snapshot: async () =>
      accountSchema.parse(await (await fetch(url + "/v1/account/balance", { headers })).json()) };
  }

  async function seed(id: string, balance: bigint) {
    const tx = await store.pool.connect();
    try {
      await tx.query("BEGIN");
      await tx.query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE", [id]);
      await tx.query("INSERT INTO ledger_entries (account_id, type, amount_micros, counterparty, balance_after_micros, idempotency_key) VALUES ($1, 'ADJUSTMENT', $2, 'ADJUSTMENTS', $2, $3)", [id, balance, "fixture:" + id]);
      await tx.query("UPDATE accounts SET balance_micros = $2 WHERE id = $1", [id, balance]);
      await tx.query("COMMIT");
    } catch (error) {
      await tx.query("ROLLBACK");
      throw error;
    } finally {
      tx.release();
    }
  }

  async function makeCharge(charge: Charge) {
    const { rows: [row] } = await store.pool.query<{ pey_charge_id: string; concept: string; reference: string }>(
      "SELECT pey_charge_id, concept, reference FROM codi_charges WHERE id = $1", [charge.id]);
    if (!row?.pey_charge_id) throw new Error("Missing test charge");
    const push = charge.method === "push";
    return {
      type: push ? "codi.pn.payment_received" : "codi.qr.payment_received",
      amount: Number(charge.amount_mxn),
      datePaid: Math.floor(Date.now() / 1000),
      transactionId: push ? row.pey_charge_id : randomUUID(),
      ...(push ? {} : { codiQrId: row.pey_charge_id }),
      concept: row.concept,
      numRef: row.reference,
      metadata: { externalMetadata: { refill_charge_id: charge.id } },
    };
  }

  function sign(body: string, id = "fixture-" + randomUUID(), when = new Date()) {
    return {
      "Content-Type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": String(Math.floor(when.getTime() / 1000)),
      "webhook-signature": signer.sign(id, when, body),
    };
  }

  async function postWebhook(body: string, headers: Record<string, string> = sign(body)) {
    return fetch(url + "/webhooks/pey", { method: "POST", body, headers });
  }

  const postCharge = async (headers: Record<string, string>, method: Charge["method"] = "qr") => {
    const response = await fetch(url + "/v1/charges/codi", {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ method, amount_mxn: 20, ...(method === "push" ? { phone_mx: "5500000000" } : {}) }),
    });
    return chargeSchema.parse(await response.json());
  };

  return { url, store, state, session, seed, makeCharge, postCharge, postWebhook, sign, otpSent, peyEvents, audit, loginCodes, giftEmails,
    lastOtpCode: () => otpSent[otpSent.length - 1]?.code, close: async () => {
    server.close();
    upstream.close();
    await peyEvents.pending;
    await store.pool.end();
  } };
}

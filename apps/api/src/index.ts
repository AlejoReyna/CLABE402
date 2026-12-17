import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { config } from "./config.js";
import { PostgresStore } from "./adapters/postgres.js";
import { PeyHttp } from "./adapters/pey.js";
import { PeyEventLog } from "./adapters/pey-events.js";
import { AuditStore } from "./adapters/audit-store.js";
import { LambdaGiftEmailAdapter } from "./adapters/lambda-gift-email.js";
import { SesGiftEmailAdapter } from "./adapters/ses-gift-email.js";
import { SesAdminOtpAdapter, SesLoginCodeAdapter } from "./adapters/ses-otp-email.js";
import { logEmailSender } from "./adapters/ses-delivery.js";
import { UpstreamHttp } from "./adapters/upstream.js";
import { RoutedProvider } from "./adapters/routed-provider.js";
import { HttpWebSearch } from "./adapters/web-search.js";
import { Ec2GpuWaker, WakingProvider } from "./adapters/gpu-waker.js";
import { gpuStatus } from "./domain/gpu-status.js";
import { AwsFederatedToken, ServiceAccountToken, parseServiceAccount, parseWorkloadIdentityConfig } from "./adapters/cloud-run-status.js";
import { auditGpuSource } from "./application/audit-gpu.js";
import { catalog } from "./domain/catalog.js";
import { Charges } from "./application/charges.js";
import { ChatGateway } from "./application/chat.js";
import { GiftCertificates } from "./application/gifts.js";
import { GiftVouchers } from "./application/gift-vouchers.js";
import { PaymentWebhook } from "./application/webhook.js";
import { createApp } from "./http/app.js";
import { mountChatSite } from "./http/chat-site.js";
import { pesosToMicros, resolveTopupPricing } from "./domain/promo.js";

const settings = config(process.env);
const store = new PostgresStore(settings.DATABASE_URL);
store.promo = {
  voucherAccessHours: settings.VOUCHER_ACCESS_HOURS,
  budgetDayMicros: pesosToMicros(settings.PROMO_BUDGET_MXN_DAY),
  budgetTotalMicros: pesosToMicros(settings.PROMO_BUDGET_MXN_TOTAL),
  priorityCampaigns: settings.PRIORITY_CAMPAIGNS,
  slotsPerMethod: settings.EARLY_ACCESS_SLOTS,
  earlyAccess: {
    enabled: settings.EARLY_ACCESS_ENABLED,
    priceMicros: 10_000n,
    bonusMicros: pesosToMicros(settings.EARLY_ACCESS_BONUS_MXN),
    daily: settings.EARLY_ACCESS_DAILY,
    accessHours: settings.VOUCHER_ACCESS_HOURS,
  },
};
const pey = new PeyHttp(settings.PEY_BASE_URL, settings.PEY_API_KEY, settings.PUBLIC_ORIGIN, settings.PEY_BANK_ACCOUNT_ID);
const vllm = new UpstreamHttp(
  settings.UPSTREAM_LLM_BASE_URL,
  settings.UPSTREAM_LLM_API_KEY,
  settings.UPSTREAM_TIMEOUT_MS,
);
const gpuWaker = settings.GPU_INSTANCE_ID
  ? new Ec2GpuWaker(
    settings.GPU_INSTANCE_ID,
    settings.GPU_AWS_REGION ?? process.env.AWS_REGION ?? "us-east-2",
    settings.GPU_AWS_ACCESS_KEY_ID && settings.GPU_AWS_SECRET_ACCESS_KEY
      ? { accessKeyId: settings.GPU_AWS_ACCESS_KEY_ID, secretAccessKey: settings.GPU_AWS_SECRET_ACCESS_KEY }
      : undefined,
  )
  : undefined;
const gpu = gpuWaker ? new WakingProvider(vllm, gpuWaker) : vllm;
// Estado público de la GPU: pregunta a EC2 y sondea vLLM directo (sin WakingProvider, para no prenderla).
// Se guarda 5 s para que muchos chats abiertos hagan una sola consulta.
let gpuStatusCache: { at: number; value: ReturnType<typeof gpuStatus> } | undefined;
const readGpuStatus = gpuWaker ? async () => {
  if (gpuStatusCache && Date.now() - gpuStatusCache.at < 5_000) return gpuStatusCache.value;
  const [instance, modelReady] = await Promise.all([gpuWaker.describe(), vllm.warmup(2_000).catch(() => false)]);
  const value = gpuStatus({ instance, modelReady, lastStart: gpuWaker.lastStart, now: new Date() });
  gpuStatusCache = { at: Date.now(), value };
  return value;
} : undefined;
// A secondary model with its own base URL (Amazon Bedrock) gets its own client and identity; it never wakes the GPU.
const secondaryHost = settings.UPSTREAM_SECONDARY_BASE_URL ? new URL(settings.UPSTREAM_SECONDARY_BASE_URL).hostname : undefined;
const secondaryOwn = Boolean(settings.UPSTREAM_SECONDARY_MODEL_ID && settings.UPSTREAM_SECONDARY_BASE_URL);
if (settings.UPSTREAM_SECONDARY_BASE_URL && !settings.UPSTREAM_SECONDARY_API_KEY) {
  throw new Error("Configuración inválida: UPSTREAM_SECONDARY_API_KEY");
}
const secondaryProvider = secondaryOwn
  ? settings.UPSTREAM_SECONDARY_PROVIDER ?? (/(^|\.)bedrock[\w-]*\./.test(secondaryHost ?? "") ? "Amazon Bedrock" : "un servicio administrado")
  : undefined;
const secondaryRegion = settings.UPSTREAM_SECONDARY_REGION ?? /\.([a-z]{2}-[a-z]+-\d)\./.exec(secondaryHost ?? "")?.[1];
// Extra models (e.g. Google Cloud Run): each is its own vLLM with its own URL and key. Cloud Run scales to
// zero, so the first request (or /v1/warmup) starts it; nothing here keeps it on.
const extraClients = settings.UPSTREAM_EXTRA_MODELS.map((extra) => ({
  extra,
  client: new UpstreamHttp(extra.baseUrl, extra.apiKey, settings.UPSTREAM_EXTRA_TIMEOUT_MS),
}));
const routes = new Map<string, UpstreamHttp>([
  ...(secondaryOwn ? [[settings.UPSTREAM_SECONDARY_MODEL_ID!, new UpstreamHttp(
    settings.UPSTREAM_SECONDARY_BASE_URL!, settings.UPSTREAM_SECONDARY_API_KEY!, settings.UPSTREAM_TIMEOUT_MS,
    { vllmExtras: false, emulateStream: settings.UPSTREAM_SECONDARY_STREAM === "emulate" },
  )] as const] : []),
  ...extraClients.map(({ extra, client }) => [extra.upstream, client] as const),
]);
const upstream = routes.size ? new RoutedProvider(gpu, routes) : gpu;
const models = catalog(settings.fx, settings.markup, {
  upstreamModelId: settings.UPSTREAM_MODEL_ID,
  primaryMaxContext: settings.UPSTREAM_MODEL_MAX_CONTEXT,
  inputUsd: settings.UPSTREAM_MODEL_INPUT_USD,
  outputUsd: settings.UPSTREAM_MODEL_OUTPUT_USD,
  ...(settings.UPSTREAM_SECONDARY_MODEL_ID ? {
    secondaryModel: {
      id: settings.UPSTREAM_SECONDARY_PUBLIC_ID ?? settings.UPSTREAM_SECONDARY_MODEL_ID,
      upstream: settings.UPSTREAM_SECONDARY_MODEL_ID,
      inputUsd: settings.UPSTREAM_SECONDARY_INPUT_USD,
      outputUsd: settings.UPSTREAM_SECONDARY_OUTPUT_USD,
      ...(settings.UPSTREAM_SECONDARY_LABEL ? { label: settings.UPSTREAM_SECONDARY_LABEL } : {}),
      serverTools: settings.UPSTREAM_SECONDARY_SERVER_TOOLS,
      ...(secondaryOwn ? {
        runtime: {
          hosting: "managed" as const,
          provider: secondaryProvider,
          region: secondaryRegion,
          gpu: undefined,
          servedBy: secondaryProvider,
          visionEnabled: settings.UPSTREAM_SECONDARY_VISION,
        },
        textOnly: !settings.UPSTREAM_SECONDARY_VISION,
      } : {}),
    },
  } : {}),
  extraModels: settings.UPSTREAM_EXTRA_MODELS.map((extra) => ({
    id: extra.id,
    upstream: extra.upstream,
    inputUsd: extra.inputUsd,
    outputUsd: extra.outputUsd,
    ...(extra.label ? { label: extra.label } : {}),
    ...(extra.maxContext ? { maxContext: extra.maxContext } : {}),
    serverTools: extra.serverTools,
    runtime: {
      hosting: "dedicated" as const,
      provider: extra.provider ?? "Google Cloud Run",
      gpu: extra.gpu,
      region: extra.region,
      visionEnabled: extra.vision,
    },
    textOnly: !extra.vision,
  })),
});
for (const id of settings.CHAT_VISIBLE_MODELS) {
  if (!models.some((m) => m.public.id === id)) console.warn("CHAT_VISIBLE_MODELS:", id, "no está en el catálogo; el chat lo muestra como no disponible");
}
// Jury's Estado tab: the GPU in production is the Cloud Run one (UPSTREAM_EXTRA_MODELS); EC2 only if none runs there.
const auditGpuStatus = auditGpuSource({
  extras: extraClients,
  ...(settings.CHAT_DEFAULT_MODEL ? { defaultModel: settings.CHAT_DEFAULT_MODEL } : {}),
  ...(settings.GPU_CLOUD_RUN_SERVICE ? { service: settings.GPU_CLOUD_RUN_SERVICE } : {}),
  auth: (() => {
    // Bad Google settings must not take the gateway down during judging: the jury view just loses the Google reading.
    try {
      const account = parseServiceAccount(settings.GCP_SERVICE_ACCOUNT_JSON);
      if (account) return new ServiceAccountToken(account);
      const federation = parseWorkloadIdentityConfig(settings.GCP_WIF_CONFIG);
      if (!federation) return undefined;
      if (!settings.GPU_AWS_ACCESS_KEY_ID || !settings.GPU_AWS_SECRET_ACCESS_KEY) {
        console.warn("Auditoría: GCP_WIF_CONFIG necesita GPU_AWS_ACCESS_KEY_ID y GPU_AWS_SECRET_ACCESS_KEY");
        return undefined;
      }
      return new AwsFederatedToken(federation, {
        accessKeyId: settings.GPU_AWS_ACCESS_KEY_ID, secretAccessKey: settings.GPU_AWS_SECRET_ACCESS_KEY,
        region: settings.GPU_AWS_REGION ?? process.env.AWS_REGION ?? "us-east-2",
      });
    } catch (error) {
      console.warn("Auditoría:", error instanceof Error ? error.message : error, "; la GPU de Cloud Run se mostrará sin dato de Google");
      return undefined;
    }
  })(),
  ...(readGpuStatus ? { ec2: {
    read: readGpuStatus, model: models[0]!.public.id,
    provider: settings.INFERENCE_PROVIDER ?? (settings.GPU_INSTANCE_ID ? "AWS EC2" : undefined),
    gpu: settings.GPU_MODEL ?? (settings.GPU_INSTANCE_ID ? "NVIDIA L40S 48 GB" : undefined),
  } } : {}),
});
const peyEvents = new PeyEventLog(store.pool);
// Jury links and account aliases are keyed with the admin key: rotating it revokes every link at once.
const adminKey = settings.ADMIN_API_KEY ?? settings.ADMIN_TOKEN;
const audit = adminKey ? new AuditStore(store.pool, adminKey) : undefined;
const charges = new Charges(store, pey, settings.PEY_WEBHOOK_SECRET, peyEvents);
// Runtime facts the model will state about itself: explicit env wins; otherwise the known
// deployments of this repo (AWS g6e L40S / Modal L40S) are inferred, and anything else is
// honestly reported as unconfigured instead of guessed.
const inferredProvider = settings.INFERENCE_PROVIDER
  ?? (settings.GPU_INSTANCE_ID ? "AWS EC2" : /modal\.run$/.test(new URL(settings.UPSTREAM_LLM_BASE_URL).hostname) ? "Modal" : undefined);
const runtime = {
  provider: inferredProvider,
  gpu: settings.GPU_MODEL ?? (inferredProvider ? "NVIDIA L40S 48 GB" : undefined),
  region: settings.GPU_AWS_REGION ?? (settings.GPU_INSTANCE_ID ? process.env.AWS_REGION ?? "us-east-2" : undefined),
  visionEnabled: settings.UPSTREAM_VISION_ENABLED,
  // No Tavily key → web tools are off entirely (the identity block says there is no internet).
  searchEnabled: settings.WEB_SEARCH_ENABLED && Boolean(settings.WEB_SEARCH_API_KEY),
  about: settings.PROJECT_ABOUT,
};
const topupPricing = {
  promoPricingEnabled: settings.PROMO_TOPUP_PRICING_ENABLED,
  dailyLimitMicros: pesosToMicros(settings.TOPUP_DAILY_LIMIT_MXN),
};
const chat = new ChatGateway(store, upstream, async (account) => {
  if (!await store.rate("automatic:" + account, 6) || !await store.rate("automatic:global", 60)) return null;
  const priority = settings.PRIORITY_CAMPAIGNS.length
    ? await store.redeemedCampaign(account, settings.PRIORITY_CAMPAIGNS) : false;
  const requested = settings.ALLOW_TEST_CENT ? 0.01 : 20;
  const pricing = resolveTopupPricing(requested, { promoPricingEnabled: topupPricing.promoPricingEnabled, isPriority: priority });
  if (!priority && topupPricing.dailyLimitMicros > 0n) {
    const creditedToday = await store.topupCreditedTodayMicros(account);
    if (creditedToday + pricing.creditMicros > topupPricing.dailyLimitMicros) return null;
  }
  return charges.create(account, {
    method: "qr", amount_mxn: pricing.chargeMxn,
    ...(pricing.creditMicros !== pricing.chargeMicros ? { credit_mxn: requested } : {}),
  });
}, settings.fx, settings.markup, settings.minReservation, runtime,
settings.WEB_SEARCH_ENABLED && settings.WEB_SEARCH_API_KEY
  ? new HttpWebSearch({ apiKey: settings.WEB_SEARCH_API_KEY }) : undefined,
{ webSearchMaxPerRequest: settings.WEB_SEARCH_MAX_PER_REQUEST,
  webToolPriceUsdMicros: settings.webToolPriceUsdMicros,
  resumableMaxRecords: settings.RESUMABLE_STREAMS_MAX,
  resumableMaxBytes: settings.RESUMABLE_STREAM_MAX_BYTES });
const emailRegion = settings.GIFT_EMAIL_AWS_REGION ?? process.env.AWS_REGION ?? "us-east-2";
const awsEmailCredentials = settings.GPU_AWS_ACCESS_KEY_ID && settings.GPU_AWS_SECRET_ACCESS_KEY
  ? { accessKeyId: settings.GPU_AWS_ACCESS_KEY_ID, secretAccessKey: settings.GPU_AWS_SECRET_ACCESS_KEY }
  : undefined;
const loginFromEmail = settings.EMAIL_LOGIN_FROM_EMAIL ?? settings.ADMIN_2FA_FROM_EMAIL;
logEmailSender(loginFromEmail, settings.ADMIN_2FA_FROM_EMAIL, emailRegion);
const giftEmail = settings.GIFT_EMAIL_LAMBDA_NAME
  ? new LambdaGiftEmailAdapter(
    settings.GIFT_EMAIL_LAMBDA_NAME,
    emailRegion,
    undefined,
    awsEmailCredentials,
  )
  : loginFromEmail
    ? new SesGiftEmailAdapter(
      loginFromEmail,
      emailRegion,
      settings.PUBLIC_ORIGIN ?? "https://www.clabe402.xyz",
      undefined,
      awsEmailCredentials,
    )
    : undefined;
const webhook = new PaymentWebhook(settings.PEY_WEBHOOK_SECRET, store, peyEvents, giftEmail, settings.PUBLIC_ORIGIN);
const adminOtpNotifier = settings.ADMIN_2FA_FROM_EMAIL
  ? new SesAdminOtpAdapter(
    settings.ADMIN_2FA_FROM_EMAIL,
    emailRegion,
    undefined,
    awsEmailCredentials,
  )
  : undefined;
const loginCodeNotifier = settings.EMAIL_LOGIN_ENABLED && loginFromEmail
  ? new SesLoginCodeAdapter(
    loginFromEmail,
    emailRegion,
    undefined,
    awsEmailCredentials,
  )
  : undefined;
const gifts = new GiftCertificates(
  store,
  giftEmail,
  settings.PUBLIC_ORIGIN,
  (email) => charges.recipientKey("login-email:" + email.trim().toLowerCase()),
);
const giftVouchers = new GiftVouchers(store, giftEmail, settings.PUBLIC_ORIGIN);
const ui = fileURLToPath(new URL("../../ui/dist/", import.meta.url));
const docsDist = fileURLToPath(new URL("../../docs/dist/", import.meta.url));
const indexPage = serveStatic({ path: ui + "index.html" });
const app = createApp({
  store, charges, chat, webhook, gifts, giftVouchers, models, ...(audit ? { audit } : {}), warmup: () => {
    // Wake every model at once: the EC2 GPU and each Cloud Run service start in parallel while the judge reads.
    for (const { client } of extraClients) void client.warmup(10_000);
    return gpu.warmup();
  },
  ...(readGpuStatus ? { gpuStatus: readGpuStatus } : {}),
  ...(auditGpuStatus ? { auditGpuStatus } : {}),
  publicOrigin: settings.PUBLIC_ORIGIN, fundPage: indexPage, docsDist,
  maxCompletionTokens: settings.MAX_COMPLETION_TOKENS, allowTestCent: settings.ALLOW_TEST_CENT, cliNpxEnabled: settings.CLI_NPX_ENABLED,
  terminalOrigins: settings.TERMINAL_ORIGINS, inviteRequired: settings.INVITE_REQUIRED, adminToken: settings.ADMIN_TOKEN,
  adminApiKey: settings.ADMIN_API_KEY, adminOtpEmail: settings.ADMIN_2FA_EMAIL, adminOtpNotifier, adminOrigins: settings.ADMIN_ORIGINS, minChatReserveMxn: settings.MIN_CHAT_RESERVE_MXN, voucherPerIpDaily: settings.VOUCHER_MAX_PER_IP_DAY,
  priorityCampaigns: settings.PRIORITY_CAMPAIGNS, priorityRatePerMinute: settings.PRIORITY_RATE_PER_MINUTE,
  emailLogin: {
    enabled: settings.EMAIL_LOGIN_ENABLED, signupsPerIpDaily: settings.EMAIL_LOGIN_SIGNUPS_PER_IP_DAY,
    welcomeMxn: settings.EMAIL_LOGIN_WELCOME_MXN,
    ...(loginCodeNotifier ? { notifier: loginCodeNotifier } : {}),
  },
  topupPricing,
  chatModels: { visible: settings.CHAT_VISIBLE_MODELS, ...(settings.CHAT_DEFAULT_MODEL ? { default: settings.CHAT_DEFAULT_MODEL } : {}) },
  trial: {
    maxInflight: settings.TRIAL_MAX_INFLIGHT, ratePerMinute: settings.TRIAL_RATE_PER_MINUTE,
    maxCompletionTokens: settings.TRIAL_MAX_COMPLETION_TOKENS, wakesGpu: settings.TRIAL_WAKES_GPU,
  },
  ...(settings.GPU_ACTIVE_USERS_MAX > 0 ? {
    activeSeats: {
      policy: {
        total: settings.GPU_ACTIVE_USERS_MAX, judgeSeats: settings.GPU_ACTIVE_USERS_JUDGE_SEATS,
        ownerSeats: settings.GPU_ACTIVE_USERS_OWNER_SEATS, idleMs: settings.GPU_ACTIVE_USERS_IDLE_SECONDS * 1000,
      },
      ownerAccounts: settings.GPU_OWNER_ACCOUNT_IDS, models: settings.GPU_ACTIVE_USERS_MODELS,
    },
  } : {}),
  ...(settings.PUBLIC_GPU_MAX_INFLIGHT > 0 ? {
    publicGpuInflight: { total: settings.PUBLIC_GPU_MAX_INFLIGHT, perAccount: settings.PUBLIC_GPU_MAX_INFLIGHT_PER_ACCOUNT },
  } : {}),
});
app.get("/assets/*", serveStatic({ root: ui }));
app.get("/kubo.svg", serveStatic({ root: ui }));
app.get("/logo.png", serveStatic({ root: ui }));
app.get("/favicon.png", serveStatic({ root: ui }));
// One-line installer for coding apps (Kubo → Conectar). Static and readable: curl it and read it before running.
app.get("/install.sh", serveStatic({
  path: ui + "install.sh",
  onFound: (_path, c) => { c.header("Content-Type", "text/plain; charset=utf-8"); },
}));
// Home = the landing (apps/ui/public/home.html): hero in dots (eagle, Arco, ajolote, Sor Juana), pitch, the five
// chapters with the two drawn GPUs and install. Early access (apps/ui/acceso.html: voucher, QR CoDi, push CoDi)
// lives at /acceso; /portada keeps serving the landing for existing links. The old web panel is /demo, behind the voucher.
app.get("/", serveStatic({ path: ui + "home.html" }));
app.get("/acceso", serveStatic({ path: ui + "acceso.html" }));
// Approval page for `clabe402` in a terminal (device linking). Opening it approves nothing.
app.get("/vincular", (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Cache-Control", "no-store");
  return serveStatic({ path: ui + "vincular.html" })(c, next);
});
app.get("/portada", (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  return serveStatic({ path: ui + "home.html" })(c, next);
});
app.get("/demo", indexPage);
// Web chat (apps/chat built with CHAT_BASE=/chat/). Same origin as /v1, so it needs no CORS entry.
mountChatSite(app, fileURLToPath(new URL("../../chat/dist/", import.meta.url)));
app.get("/pay/:id", indexPage);
// Admin Console (apps/admin built with ADMIN_BASE=/admin/). Same origin as /v1; login is email OTP, then a 12h session in sessionStorage.
const adminDist = fileURLToPath(new URL("../../admin/dist/", import.meta.url));
const adminPage = serveStatic({ path: adminDist + "index.html" });
app.get("/admin", (c) => c.redirect("/admin/"));
app.get("/admin/", adminPage);
app.get("/admin/assets/*", serveStatic({ root: adminDist, rewriteRequestPath: (path) => path.replace(/^\/admin/, "") }));
app.get("/admin/favicon.png", serveStatic({ path: adminDist + "favicon.png" }));
// Jury view: same build, its own page. The link carries its secret after #, which never reaches the server.
const auditPage = serveStatic({ path: adminDist + "auditoria.html" });
app.get("/auditoria", (c) => c.redirect("/auditoria/"));
app.get("/auditoria/", (c, next) => {
  c.header("X-Robots-Tag", "noindex, nofollow");
  c.header("Referrer-Policy", "no-referrer");
  return auditPage(c, next);
});

const server = serve({ fetch: app.fetch, port: settings.PORT }, ({ port }) => console.log("Clabe402 · puerto", port));

// Expired gift vouchers nobody redeemed go back to their sender. Idempotent, so a restart or a second
// instance cannot refund twice.
const refundGifts = () => store.refundExpiredGiftVouchers()
  .then((count) => { if (count) console.log("Vouchers de regalo reembolsados:", count); })
  .catch(() => console.error("No se pudieron reembolsar vouchers de regalo vencidos"));
void refundGifts();
const refundTimer = setInterval(refundGifts, 3_600_000);
refundTimer.unref();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close(() => void store.pool.end());
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

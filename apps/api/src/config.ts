import { z } from "zod";
import { DEFAULT_UPSTREAM_MODEL_ID } from "./domain/catalog.js";
import { decimal } from "./domain/money.js";
import { maxCompletionTokensSetting } from "./domain/chat.js";

const https = z.string().url().refine((value) => value.startsWith("https://"), "HTTPS required");
const decimalSetting = z.string().regex(/^\d{1,4}(\.\d{1,6})?$/).refine((v) => Number(v) > 0);
const optionalString = z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().trim().min(1).optional());

const extraModelSchema = z.object({
  id: z.string().trim().regex(/^[\w.:-]{1,64}$/),
  label: z.string().trim().min(1).max(80).optional(),
  upstream: z.string().trim().min(1),
  baseUrl: https,
  apiKey: z.string().trim().min(1),
  inputUsd: decimalSetting.default("0.40"),
  outputUsd: decimalSetting.default("1.20"),
  vision: z.boolean().default(false),
  /** Web access mode for this extra model: "loop" (tool loop), "prefetch" (gateway search first) or "off". */
  serverTools: z.enum(["loop", "prefetch", "off"]).default("loop"),
  /** Context the vLLM was started with (--max-model-len). Longer requests go to the primary model. */
  maxContext: z.number().int().min(1024).max(10_000_000).optional(),
  provider: z.string().trim().min(1).max(60).optional(),
  gpu: z.string().trim().min(1).max(60).optional(),
  region: z.string().trim().min(1).max(40).optional(),
});

const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DATABASE_URL: z.string().url().refine((value) => /^postgres(ql)?:\/\//.test(value)),
  PEY_BASE_URL: https.default("https://api.pey.mx"),
  PEY_API_KEY: z.string().trim().min(1),
  PEY_BANK_ACCOUNT_ID: z.string().trim().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/).optional(),
  PEY_WEBHOOK_SECRET: z.string().regex(/^(whsec_)?[A-Za-z0-9+/]+={0,2}$/)
    .refine((value) => Buffer.from(value.replace(/^whsec_/, ""), "base64").length >= 16),
  UPSTREAM_LLM_BASE_URL: https,
  UPSTREAM_LLM_API_KEY: z.string().trim().min(1),
  UPSTREAM_MODEL_MAX_CONTEXT: z.coerce.number().int().min(1024).max(10_000_000).default(16_384),
  UPSTREAM_MODEL_ID: z.string().trim().min(1).default(DEFAULT_UPSTREAM_MODEL_ID),
  UPSTREAM_MODEL_INPUT_USD: decimalSetting.default("0.40"),
  UPSTREAM_MODEL_OUTPUT_USD: decimalSetting.default("1.20"),
  UPSTREAM_SECONDARY_MODEL_ID: optionalString,
  UPSTREAM_SECONDARY_PUBLIC_ID: optionalString,
  UPSTREAM_SECONDARY_INPUT_USD: decimalSetting.default("1.20"),
  UPSTREAM_SECONDARY_OUTPUT_USD: decimalSetting.default("3.60"),
  // Secondary model on its own OpenAI-compatible service (e.g. Amazon Bedrock bedrock-mantle). Without a base
  // URL the secondary shares UPSTREAM_LLM_BASE_URL, as before.
  UPSTREAM_SECONDARY_BASE_URL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    https.optional()),
  UPSTREAM_SECONDARY_API_KEY: optionalString,
  UPSTREAM_SECONDARY_LABEL: optionalString,
  UPSTREAM_SECONDARY_SERVER_TOOLS: z.enum(["loop", "prefetch", "off"]).default("loop"),
  // Where the secondary runs, for its identity block. Defaults to "Amazon Bedrock" for a bedrock host.
  UPSTREAM_SECONDARY_PROVIDER: optionalString,
  UPSTREAM_SECONDARY_REGION: optionalString,
  // "1" when the secondary model reads images. Bedrock's Qwen3 Next is text only.
  // How the secondary answers stream: true. "native" (default) streams token by token; bedrock-mantle closes
  // after its usage chunk without [DONE], which the stream readers accept. "emulate" makes one normal call and
  // replays it as SSE: a switch to flip if a provider's native stream breaks again.
  UPSTREAM_SECONDARY_STREAM: z.enum(["emulate", "native"]).default("native"),
  UPSTREAM_SECONDARY_VISION: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  // More catalog models, each on its own OpenAI-compatible vLLM (e.g. Google Cloud Run). JSON array; see
  // extraModelSchema. Each gets its own client, is woken by /v1/warmup and can cap its context.
  UPSTREAM_EXTRA_MODELS: z.preprocess((value) => {
    if (typeof value !== "string" || value.trim() === "") return [];
    try { return JSON.parse(value); } catch { return value; }
  }, z.array(extraModelSchema).max(8)),
  // Chat web (apps/chat): public model ids it shows, comma-separated, in catalog order. Empty = the whole catalog.
  // A listed model is served exactly as asked (no silent switch to another model) and trial accounts may use it,
  // so listing an on-demand GPU (e.g. Gemma on Cloud Run) lets the early-access winners start it.
  CHAT_VISIBLE_MODELS: z.string().default("").transform((value) => value.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[\w.:-]{1,64}$/)).max(8)),
  // Model the chat selects by default; one of CHAT_VISIBLE_MODELS. Unset = the first one.
  CHAT_DEFAULT_MODEL: optionalString.pipe(z.string().regex(/^[\w.:-]{1,64}$/).optional()),
  // Judging lane: comma-separated voucher campaigns whose accounts skip the public limits (e.g. "jurado").
  PRIORITY_CAMPAIGNS: z.string().default("").transform((value) => value.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[\w-]{1,40}$/))),
  PRIORITY_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(1000).default(120),
  // Public in-flight requests on the GPU model (vLLM serves MAX_NUM_SEQS=64 at once). 0 = no cap.
  PUBLIC_GPU_MAX_INFLIGHT: z.coerce.number().int().min(0).max(1000).default(40),
  PUBLIC_GPU_MAX_INFLIGHT_PER_ACCOUNT: z.coerce.number().int().min(1).max(100).default(3),
  // Cap on people using the GPU at once (0 = off; 5 by default: 3 public, 1 judge, 1 owner). An account counts as active from its first request until
  // GPU_ACTIVE_USERS_IDLE_SECONDS after its last answer ends. Seats in the total: GPU_ACTIVE_USERS_JUDGE_SEATS kept
  // for judges (PRIORITY_CAMPAIGNS), GPU_ACTIVE_USERS_OWNER_SEATS kept for GPU_OWNER_ACCOUNT_IDS, the rest public.
  GPU_ACTIVE_USERS_MAX: z.coerce.number().int().min(0).max(1000).default(5),
  GPU_ACTIVE_USERS_JUDGE_SEATS: z.coerce.number().int().min(0).max(100).default(1),
  GPU_ACTIVE_USERS_OWNER_SEATS: z.coerce.number().int().min(0).max(100).default(1),
  GPU_ACTIVE_USERS_IDLE_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  // Comma-separated account ids (UUID) that sit in the owner's seats.
  GPU_OWNER_ACCOUNT_IDS: z.string().default("").transform((value) => value.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(z.string().uuid()).max(20)),
  // Public model ids the cap applies to (those served by the capped GPU). Empty = every model.
  GPU_ACTIVE_USERS_MODELS: z.string().default("").transform((value) => value.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(z.string().regex(/^[\w.:-]{1,64}$/)).max(16)),
  UPSTREAM_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(180_000),
  // On-demand models (UPSTREAM_EXTRA_MODELS, e.g. Gemma on Cloud Run with min instances 0) wait out a cold start:
  // ~8 min from zero, so the first request after idle is answered instead of failing at 180 s.
  UPSTREAM_EXTRA_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(900_000).default(600_000),
  // Runtime facts injected into the model's system prompt (domain/identity.ts). Free text on
  // purpose: the right values depend on the deployment (Modal vs AWS EC2), not the binary.
  INFERENCE_PROVIDER: optionalString,
  GPU_MODEL: optionalString,
  // "Sobre Clabe402" paragraph of that system prompt: what the project is and who made it. Empty = the default
  // text in domain/identity.ts. Public: the model tells it to anyone who asks. Billed on every request, so keep it short.
  PROJECT_ABOUT: optionalString.pipe(z.string().max(2000).optional()),
  // "1" declares the upstream was started with vision enabled (no --language-model-only).
  UPSTREAM_VISION_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  // Server-executed web_search/web_fetch tools (domain/web-tools.ts). On unless "0".
  WEB_SEARCH_ENABLED: z.enum(["0", "1"]).default("1").transform((value) => value === "1"),
  // Tavily key (secret). Without it web tools stay disabled: not announced, not executed.
  WEB_SEARCH_API_KEY: z.string().trim().min(1).optional(),
  // Max web tool executions (web_search/web_fetch) per request, across all loop rounds.
  WEB_SEARCH_MAX_PER_REQUEST: z.coerce.number().int().min(0).max(100).default(5),
  // Price per executed web_search/web_fetch call (Tavily), in USD. Cache hits and duplicates excluded.
  WEB_SEARCH_PRICE_USD: decimalSetting.default("0.008"),
  // Resumable live streams (F4): memory caps for the in-RAM frame store on small instances.
  RESUMABLE_STREAMS_MAX: z.coerce.number().int().min(1).max(1_000).default(50),
  RESUMABLE_STREAM_MAX_BYTES: z.coerce.number().int().min(1_024).max(10_000_000).default(512 * 1024),
  USD_TO_MXN_RATE: decimalSetting.default("19.77"),
  MARKUP_MULTIPLIER: decimalSetting.default("1.20"),
  // Smallest hold per chat request. Lower it to 0.01 only to prove a 0.01 MXN top-up end to end.
  MIN_CHAT_RESERVE_MXN: decimalSetting.default("0.10"),
  // "1" accepts 0.01 MXN self top-ups and shows the $0.01 option in the web demo. Testing only.
  ALLOW_TEST_CENT: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  // 1 = la portada ofrece `npx clabe402 <app>` como forma principal de configurar las apps. Déjalo en 0 hasta que
  // el paquete clabe402 esté publicado y verificado en npm; mientras tanto se muestra la configuración manual.
  CLI_NPX_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  MAX_COMPLETION_TOKENS: maxCompletionTokensSetting,
  PUBLIC_ORIGIN: https.transform((value) => new URL(value).origin).optional(),
  // Comma-separated https origins of the static voucher terminal (apps/terminal), allowed by CORS.
  TERMINAL_ORIGINS: z.string().default("").transform((value) => value.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(https.transform((value) => new URL(value).origin))),
  // "1" hides the whole site behind a redeemed voucher (invite-only testing). Turn off for the public demo.
  INVITE_REQUIRED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  // Operator secret for POST /v1/admin/vouchers (paid voucher batches). Unset = those routes answer 404.
  ADMIN_TOKEN: z.string().trim().min(32).optional(),
  // Admin Console key (Bearer). Falls back to ADMIN_TOKEN when unset. Unset = /v1/admin/* answers 404.
  ADMIN_API_KEY: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().min(16).optional()),
  // La llave permanece en servidor para firmar códigos. El panel solo acepta sesiones por correo.
  ADMIN_2FA_EMAIL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().email().max(254).optional()),
  // Remitente SES verificado (identidad en SES de la misma region que GIFT_EMAIL_AWS_REGION).
  ADMIN_2FA_FROM_EMAIL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().email().max(254).optional()),
  // 1 = cualquiera puede abrir cuenta en la plataforma con su correo: correo -> código de 6 dígitos -> entra con saldo 0.
  // Solo da acceso al chat y a la API, nunca al panel admin. Requiere un remitente SES fuera del sandbox.
  EMAIL_LOGIN_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  // Remitente SES verificado para esos códigos. Sin él se usa ADMIN_2FA_FROM_EMAIL.
  EMAIL_LOGIN_FROM_EMAIL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().email().max(254).optional()),
  // Cuentas nuevas por correo que puede abrir una misma red (IP) en 24 h. Entrar a una cuenta existente no cuenta.
  EMAIL_LOGIN_SIGNUPS_PER_IP_DAY: z.coerce.number().int().min(1).max(1000).default(20),
  // Saldo de bienvenida (MXN) para cuentas nuevas creadas con correo (0 = sin saldo inicial).
  EMAIL_LOGIN_WELCOME_MXN: z.coerce.number().min(0).max(100).default(3),
  // "1" cobra $0.01/$0.02/$0.05 por CoDi para recargas de $10/$20/$50 ($0.01 en las tres para jueces).
  PROMO_TOPUP_PRICING_ENABLED: z.enum(["0", "1"]).default("1").transform((value) => value === "1"),
  // Límite de saldo recargado por día (hora CDMX) por usuario en MXN (0 = sin límite). No aplica a jueces.
  TOPUP_DAILY_LIMIT_MXN: z.coerce.number().min(0).max(100_000).default(50),
  // Comma-separated https origins of a standalone Admin Console build, allowed by CORS.
  ADMIN_ORIGINS: z.string().default("").transform((value) => value.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(https.transform((value) => new URL(value).origin))),
  VOUCHER_MAX_PER_IP_DAY: z.coerce.number().int().min(1).max(50).default(2),
  // Acceso anticipado (portada /). Un voucher de prueba da acceso por estas horas desde que se canjea (0 = sin
  // vencimiento). No aplica a vouchers de jurado (PRIORITY_CAMPAIGNS), de regalo ni pagados.
  VOUCHER_ACCESS_HOURS: z.coerce.number().int().min(0).max(8760).default(24),
  // Tope de saldo regalado (vouchers de prueba + bonos de $0.01): en 24 h móviles y en total. Al llegar, se pausa.
  PROMO_BUDGET_MXN_DAY: z.coerce.number().min(0).max(100_000).default(300),
  PROMO_BUDGET_MXN_TOTAL: z.coerce.number().min(0).max(1_000_000).default(1500),
  // Pagar $0.01 MXN por CoDi (QR o push) da un saldo de prueba de este monto, como mucho EARLY_ACCESS_DAILY veces al día.
  EARLY_ACCESS_ENABLED: z.enum(["0", "1"]).default("1").transform((value) => value === "1"),
  EARLY_ACCESS_BONUS_MXN: z.coerce.number().min(1).max(100).default(20),
  EARLY_ACCESS_DAILY: z.coerce.number().int().min(0).max(1000).default(15),
  // Canjes totales por tarjeta de la portada (voucher, QR, push). 1 = solo la primera persona de cada una; 0 = sin límite.
  EARLY_ACCESS_SLOTS: z.coerce.number().int().min(0).max(100000).default(1),
  // Cuentas de prueba: solicitudes a la vez, por minuto, tokens de salida por respuesta y si pueden prender la GPU.
  TRIAL_MAX_INFLIGHT: z.coerce.number().int().min(1).max(10).default(1),
  TRIAL_RATE_PER_MINUTE: z.coerce.number().int().min(1).max(120).default(8),
  TRIAL_MAX_COMPLETION_TOKENS: z.coerce.number().int().min(64).max(4096).default(1024),
  TRIAL_WAKES_GPU: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  GIFT_EMAIL_LAMBDA_NAME: optionalString,
  GIFT_EMAIL_AWS_REGION: optionalString,
  // GPU propia bajo demanda: si está, el gateway prende esta EC2 cuando vLLM no responde.
  GPU_INSTANCE_ID: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().regex(/^i-[0-9a-f]{8,17}$/).optional()),
  GPU_AWS_REGION: optionalString,
  GPU_AWS_ACCESS_KEY_ID: optionalString,
  GPU_AWS_SECRET_ACCESS_KEY: optionalString,
  // GPU en Google Cloud Run (modelo de UPSTREAM_EXTRA_MODELS): la vista del jurado lee su estado en solo lectura.
  // Llave JSON (o en base64) de una cuenta de servicio con roles/run.viewer y roles/monitoring.viewer. Sin ella,
  // la vista solo sabe si el modelo contestó hace poco a través del gateway.
  GCP_SERVICE_ACCOUNT_JSON: optionalString,
  // Sin llaves (organizaciones con iam.disableServiceAccountKeyCreation): JSON de
  // `gcloud iam workload-identity-pools create-cred-config ... --aws`. Usa GPU_AWS_ACCESS_KEY_ID/SECRET del gateway.
  GCP_WIF_CONFIG: optionalString,
  // projects/<proyecto>/locations/<región>/services/<servicio>. Vacío = se deduce de la URL *.run.app del modelo.
  GPU_CLOUD_RUN_SERVICE: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().trim().regex(/^projects\/[\w-]+\/locations\/[a-z0-9-]+\/services\/[a-z][a-z0-9-]*$/).optional()),
});

export function config(env: NodeJS.ProcessEnv) {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error("Configuración inválida: " +
    result.error.issues.map((issue) => issue.path.join(".")).join(", "));
  const values = result.data;
  if (values.CHAT_DEFAULT_MODEL && values.CHAT_VISIBLE_MODELS.length && !values.CHAT_VISIBLE_MODELS.includes(values.CHAT_DEFAULT_MODEL)) {
    throw new Error("Configuración inválida: CHAT_DEFAULT_MODEL (debe ser uno de CHAT_VISIBLE_MODELS)");
  }
  if ((values.ADMIN_API_KEY ?? values.ADMIN_TOKEN) && !values.ADMIN_2FA_EMAIL) {
    throw new Error("Configuración inválida: ADMIN_2FA_EMAIL (el panel admin exige acceso por correo; configúralo junto con ADMIN_2FA_FROM_EMAIL)");
  }
  if (values.EMAIL_LOGIN_ENABLED && !(values.EMAIL_LOGIN_FROM_EMAIL ?? values.ADMIN_2FA_FROM_EMAIL)) {
    throw new Error("Configuración inválida: EMAIL_LOGIN_FROM_EMAIL (remitente SES verificado para el código de entrada)");
  }
  if (values.GPU_ACTIVE_USERS_MAX > 0 &&
    values.GPU_ACTIVE_USERS_MAX <= values.GPU_ACTIVE_USERS_JUDGE_SEATS + values.GPU_ACTIVE_USERS_OWNER_SEATS) {
    throw new Error("Configuración inválida: GPU_ACTIVE_USERS_MAX (debe dejar al menos un lugar público además de los de jueces y dueño)");
  }
  if (values.ADMIN_2FA_EMAIL && !values.ADMIN_2FA_FROM_EMAIL) {
    throw new Error("Configuración inválida: ADMIN_2FA_FROM_EMAIL (remitente SES verificado para el código OTP)");
  }
  return {
    ...values,
    fx: decimal(values.USD_TO_MXN_RATE),
    markup: decimal(values.MARKUP_MULTIPLIER),
    minReservation: decimal(values.MIN_CHAT_RESERVE_MXN),
    webToolPriceUsdMicros: decimal(values.WEB_SEARCH_PRICE_USD),
  };
}

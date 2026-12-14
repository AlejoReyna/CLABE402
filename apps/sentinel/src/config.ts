import { z } from "zod";
import type { MonitorProfile } from "./domain/types.js";

const csvIds = z.string().default("").transform((v) =>
  v.split(",").map((x) => x.trim()).filter(Boolean).map((x) => Number(x)).filter((n) => Number.isFinite(n)));

const schema = z.object({
  TELEGRAM_BOT_TOKEN: z.string().trim().min(1).optional(),
  TELEGRAM_ALLOW_USER_IDS: csvIds,
  TELEGRAM_ALLOW_CHAT_IDS: csvIds,
  TZ_DISPLAY: z.string().default("America/Monterrey"),
  SENTINEL_PROFILE: z.enum(["normal", "grabacion", "jurado"]).default("normal"),
  GRABACION_DURATION_SEC: z.coerce.number().int().min(0).default(21_600),
  GATEWAY_ORIGIN: z.string().url().refine((u) => u.startsWith("https://"), "HTTPS requerido")
    .default("https://www.clabe402.xyz"),
  GATEWAY_MINI_MODEL_ID: z.string().default("gemma-4-26b"),
  GATEWAY_NANO_MODEL_ID: z.string().default("qwen3-1.7b"),
  /** single = solo Mini en producción; dual = Mini+Nano compartiendo media RTX (cuando estén en catálogo). */
  GCP_DEPLOYMENT_MODE: z.enum(["single", "dual"]).default("single"),
  SENTINEL_ALLOW_PROBE: z.enum(["0", "1"]).default("0").transform((v) => v === "1"),
  PROBE_API_KEY: z.string().trim().min(1).optional(),
  PROBE_MAX_TOKENS: z.coerce.number().int().min(1).max(64).default(8),
  PROBE_BUDGET_MXN: z.coerce.number().min(0).max(100).default(0.5),
  GCP_PROJECT: z.string().trim().min(1).optional(),
  GCP_REGION: z.string().default("us-central1"),
  GCP_MINI_SERVICE: z.string().default("clabe402-mini"),
  GCP_MINI_MODEL_ID: z.string().default("nvidia/Gemma-4-26B-A4B-NVFP4"),
  GCP_GPU_LABEL: z.string().default("NVIDIA RTX PRO 6000 Blackwell"),
  GCP_MINI_GPU_FRACTION: z.coerce.number().min(0).max(1).default(0.5),
  GOOGLE_APPLICATION_CREDENTIALS: z.string().trim().min(1).optional(),
  SENTINEL_MOCK: z.enum(["0", "1"]).default("1").transform((v) => v === "1"),
  SENTINEL_FIXTURE_PATH: z.string().trim().min(1).optional(),
  VENTANA_INICIO: z.string().trim().min(1).optional(),
  VENTANA_FIN: z.string().trim().min(1).optional(),
  VENTANA_MIN_INSTANCES: z.coerce.number().int().min(0).max(10).default(1),
  ALERT_RAM_PCT: z.coerce.number().min(50).max(100).default(90),
  ALERT_RAM_MINUTES: z.coerce.number().min(1).max(60).default(5),
  ALERT_TTFT_SEC: z.coerce.number().min(1).max(120).default(10),
  ALERT_FAIL_STREAK: z.coerce.number().int().min(1).max(20).default(3),
  ALERT_ERROR_RATE_PCT: z.coerce.number().min(1).max(100).default(5),
  ALERT_QUEUE_MINUTES: z.coerce.number().min(1).max(30).default(3),
  ALERT_CREDIT_PCT_1: z.coerce.number().min(1).max(100).default(60),
  ALERT_CREDIT_PCT_2: z.coerce.number().min(1).max(100).default(75),
  ALERT_CREDIT_PCT_3: z.coerce.number().min(1).max(100).default(90),
  ALERT_MODEL_LOAD_MINUTES: z.coerce.number().int().min(1).max(60).default(12),
  ALERT_COOLDOWN_SEC: z.coerce.number().int().min(30).max(3600).default(300),
  COST_GCP_MINI_USD_H: z.coerce.number().positive().default(1.593396),
  COST_GCP_CONSERVATIVE_USD_H: z.coerce.number().positive().default(2.2508),
  COST_AWS_G6E_USD_H: z.coerce.number().positive().default(1.861),
  USD_TO_MXN: z.coerce.number().positive().default(19.77),
  GCP_CREDITS_USD_REMAINING: z.coerce.number().min(0).optional(),
  SENTINEL_DATA_DIR: z.string().default("./data"),
  AWS_REGION: z.string().default("us-east-2"),
  AWS_GPU_INSTANCE_ID: z.string().trim().min(1).optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  MONITOR_TICK_NORMAL_MS: z.coerce.number().int().min(5_000).default(60_000),
  MONITOR_TICK_GRABACION_MS: z.coerce.number().int().min(5_000).default(15_000),
  MONITOR_TICK_JURADO_MS: z.coerce.number().int().min(3_000).default(10_000),
});

export type Settings = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Settings {
  return schema.parse(env);
}

export function tickMs(profile: MonitorProfile, s: Settings): number {
  if (profile === "grabacion") return s.MONITOR_TICK_GRABACION_MS;
  if (profile === "jurado") return s.MONITOR_TICK_JURADO_MS;
  return s.MONITOR_TICK_NORMAL_MS;
}

export function inProtectedWindow(s: Settings, now = new Date()): boolean {
  if (!s.VENTANA_INICIO || !s.VENTANA_FIN) return false;
  const start = Date.parse(s.VENTANA_INICIO);
  const end = Date.parse(s.VENTANA_FIN);
  if (Number.isNaN(start) || Number.isNaN(end)) return false;
  const t = now.getTime();
  return t >= start && t <= end;
}
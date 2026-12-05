import { z } from "zod";
import { decimal } from "./domain/money.js";
import { maxCompletionTokensSetting } from "./domain/chat.js";

const https = z.string().url().refine((value) => value.startsWith("https://"), "HTTPS required");
const decimalSetting = z.string().regex(/^\d{1,4}(\.\d{1,6})?$/).refine((v) => Number(v) > 0);
const schema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  DATABASE_URL: z.string().url().refine((value) => /^postgres(ql)?:\/\//.test(value)),
  PEY_BASE_URL: https.default("https://api.pey.mx"),
  PEY_API_KEY: z.string().trim().min(1),
  PEY_BANK_ACCOUNT_ID: z.string().trim().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/).optional(),
  PEY_WEBHOOK_SECRET: z.string().regex(/^(whsec_)?[A-Za-z0-9+/]+={0,2}$/)
    .refine((value) => Buffer.from(value.replace(/^whsec_/, ""), "base64").length >= 16),
  UPSTREAM_LLM_BASE_URL: https.default("https://api.moonshot.ai/v1"),
  UPSTREAM_LLM_API_KEY: z.string().trim().min(1),
  MOONSHOT_K3_ENABLED: z.enum(["0", "1"]).default("0").transform((value) => value === "1"),
  USD_TO_MXN_RATE: decimalSetting.default("19.77"),
  MARKUP_MULTIPLIER: decimalSetting.default("1.20"),
  MAX_COMPLETION_TOKENS: maxCompletionTokensSetting,
  PUBLIC_ORIGIN: https.transform((value) => new URL(value).origin).optional(),
});

export function config(env: NodeJS.ProcessEnv) {
  const result = schema.safeParse(env);
  if (!result.success) throw new Error("Configuración inválida: " +
    result.error.issues.map((issue) => issue.path.join(".")).join(", "));
  const values = result.data;
  return {
    ...values,
    fx: decimal(values.USD_TO_MXN_RATE),
    markup: decimal(values.MARKUP_MULTIPLIER),
  };
}

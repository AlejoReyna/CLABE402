import { z } from "zod";

export const moneySchema = z.string().regex(/^-?\d+\.\d{6}$/);
export const chargeMethod = z.enum(["qr", "push", "link"]);
export const chargeSchema = z.object({
  id: z.string().uuid(),
  method: chargeMethod,
  amount_mxn: moneySchema,
  credit_mxn: moneySchema.optional(),
  status: z.enum(["CREATING", "PENDING", "PAID", "FAILED", "EXPIRED"]),
  qr_payload: z.string().nullable(),
  payment_url: z.string().url().nullable(),
  expires_at: z.string().datetime().nullable(),
});
const fundAmount = z.union([z.literal(10), z.literal(20), z.literal(50)]);
// 0.01 MXN lets the owner verify the production CoDi flow end to end with a real payment (ALLOW_TEST_CENT).
const testCentAmount = z.union([z.literal(0.01), fundAmount]);
const chargeFields = {
  method: chargeMethod,
  amount_mxn: fundAmount,
  phone_mx: z.string().regex(/^\d{10}$/).optional(),
};
const hasPushPhone = (value: { method: string; phone_mx?: string }) =>
  (value.method === "push") === Boolean(value.phone_mx);
/** Self top-up validator; fixed MXN tiers unless the gateway enables the 0.01 MXN test charge. */
export function createChargeInput(allowTestCent = false) {
  return z.object({ ...chargeFields, amount_mxn: allowTestCent ? testCentAmount : fundAmount }).strict().refine(hasPushPhone);
}
export const chargeInput = createChargeInput(true);
export const publicConfigSchema = z.object({
  allow_test_cent: z.boolean(),
  cli_npx: z.boolean().optional(),
  email_login: z.boolean().optional(),
  welcome_mxn: z.number().nonnegative().optional(),
  promo_topup_pricing: z.boolean().optional(),
  topup_daily_limit_mxn: z.number().positive().nullable().optional(),
});
export const fundHandle = z.string().regex(/^@?[a-zA-Z0-9_-]{1,64}$/).transform((handle) => handle.replace(/^@/, ""));
const supporterText = z.string().trim().max(140).optional();
export const fundInput = z.object({
  ...chargeFields, handle: fundHandle, supporter_name: supporterText, supporter_note: supporterText,
}).strict().refine(hasPushPhone);
export type FundDetails = Pick<z.infer<typeof fundInput>, "supporter_name" | "supporter_note">;
/** CoDi gift to someone identified by email (and optional display name) before payment. */
export const giftCodiInput = z.object({
  ...chargeFields,
  recipient_email: z.string().trim().email().max(254),
  recipient_name: z.string().trim().max(80).optional(),
  supporter_name: supporterText,
  supporter_note: supporterText,
}).strict().refine(hasPushPhone);
export type GiftCodiInput = z.infer<typeof giftCodiInput>;
export const giftCertificateInput = z.object({
  recipient_email: z.string().trim().email().max(254),
  recipient_name: z.string().trim().max(80).optional(),
  recipient_handle: fundHandle.optional(),
  amount_mxn: fundAmount,
  note: supporterText,
}).strict();
export type GiftCertificateInput = z.infer<typeof giftCertificateInput>;
export const giftCertificateResponseSchema = z.object({
  gift_id: z.string().uuid(),
  amount_mxn: moneySchema,
  balance_mxn: moneySchema,
  recipient_email: z.string().email(),
  recipient_name: z.string().optional(),
  recipient_handle: z.string().optional(),
  recipient_invited: z.boolean().optional(),
  email_dispatched: z.boolean(),
});
export type GiftCertificateResponse = z.infer<typeof giftCertificateResponseSchema>;
export const giftVoucherInput = z.object({
  recipient_email: z.string().trim().email().max(254),
  amount_mxn: fundAmount,
  note: supporterText,
  sender_name: z.string().trim().max(60).optional(),
}).strict();
export type GiftVoucherInput = z.infer<typeof giftVoucherInput>;
export const giftVoucherResponseSchema = z.object({
  gift_id: z.string().uuid(),
  code: z.string().regex(/^CLBE-[0-9A-Z]{4}-[0-9A-Z]{4}$/),
  amount_mxn: moneySchema,
  balance_mxn: moneySchema,
  recipient_email: z.string().email(),
  sender_handle: z.string(),
  sender_name: z.string().optional(),
  note: z.string().optional(),
  issued_at: z.string(),
  expires_at: z.string(),
  email_dispatched: z.boolean(),
});
export type GiftVoucherResponse = z.infer<typeof giftVoucherResponseSchema>;
export const routingModeSchema = z.enum(["manual", "auto_saver"]);
export const routingInput = z.object({ routing_mode: routingModeSchema }).strict();
export type RoutingMode = z.infer<typeof routingModeSchema>;
const codiTotals = z.object({
  confirmed_topups_mxn: moneySchema,
  estimated_savings_mxn: moneySchema,
});
const usageReceipt = z.object({
  model: z.string(),
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  cost_mxn: moneySchema,
  created_at: z.string().datetime(),
});
/** Recent LLM spend so the companion can estimate how many more requests the balance covers. */
export const usageStatsSchema = z.object({
  samples: z.number().int().nonnegative(),
  avg_cost_mxn: moneySchema,
  last: usageReceipt.nullable(),
});
export type UsageStats = z.infer<typeof usageStatsSchema>;
export const accountSchema = z.object({
  handle: z.string(),
  routing_mode: routingModeSchema.default("manual"),
  codi: codiTotals.optional(),
  usage_stats: usageStatsSchema.optional(),
  balance_mxn: moneySchema,
  low_balance_threshold_mxn: moneySchema,
  recent: z.array(z.object({
    type: z.enum(["TOPUP_CODI", "USAGE_LLM", "ADJUSTMENT", "ADMIN_ADJUST"]),
    amount_mxn: moneySchema,
    balance_after_mxn: moneySchema,
    created_at: z.string().datetime(),
  })),
  pending_charge: chargeSchema.nullable(),
  event_cursor: z.string().regex(/^\d+$/),
});
export const sessionSchema = z.object({ api_key: z.string(), handle: z.string() });
export const warmupSchema = z.object({
  status: z.enum(["warming", "ready"]),
  model: z.string(),
  /** When the gateway last finished probing the GPU; null before the first probe. */
  checked_at: z.string().datetime().nullable().optional(),
});
export type WarmupResponse = z.infer<typeof warmupSchema>;
export const modelListSchema = z.object({
  object: z.literal("list"),
  data: z.array(z.object({
    id: z.string(),
    object: z.literal("model"),
    created: z.number(),
    owned_by: z.string(),
    label: z.string(),
    pricing_mxn_per_million: z.object({ input: moneySchema, output: moneySchema }),
    context_length: z.number().int().positive().optional(),
    max_output_tokens: z.number().int().positive().optional(),
  })),
});
export const usageSchema = z.object({
  prompt_tokens: z.number().int().nonnegative().max(4_000_000),
  completion_tokens: z.number().int().nonnegative().max(1_000_000),
}).passthrough();
export const threadSessionId = z.string().uuid().transform((value) => value.toLowerCase());
export const threadInput = z.object({
  session_id: threadSessionId.optional(),
  started_at: z.string().datetime({ offset: true }).optional(),
  title: z.string().trim().min(1).max(100).optional(),
}).strict();
export type ThreadInput = z.infer<typeof threadInput>;
const moneyEvent = { balance_mxn: moneySchema };
const topupEvent = { ...moneyEvent, codi: codiTotals.optional() };
const requestEvent = { request_id: z.string().uuid() };
export const eventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("WORKING"), ...requestEvent, model: z.string().optional(), reserved_mxn: moneySchema.optional() }),
  z.object({ type: z.literal("BALANCE_LOW"), ...moneyEvent }),
  z.object({ type: z.literal("PAYMENT_REQUIRED_402"), ...moneyEvent, charge: chargeSchema.nullable() }),
  z.object({ type: z.literal("CHARGE_PAID"), ...topupEvent, charge_id: z.string().uuid(), amount_mxn: moneySchema }),
  z.object({ type: z.literal("GIFT_RECEIVED"), ...topupEvent, charge_id: z.string().uuid(),
    amount_mxn: moneySchema, supporter_name: supporterText, supporter_note: supporterText }),
  z.object({ type: z.literal("THREAD_DONE"), request_id: requestEvent.request_id.optional(),
    title: z.string().optional(), ...moneyEvent, cost_mxn: moneySchema.optional(), model: z.string().optional(),
    prompt_tokens: z.number().int().nonnegative().optional(), completion_tokens: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal("THREAD_FAILED"), ...requestEvent, ...moneyEvent }),
]);
export type Charge = z.infer<typeof chargeSchema>;
export type ChargeInput = z.infer<typeof chargeInput>;
export type Account = z.infer<typeof accountSchema>;
export type DomainEvent = z.infer<typeof eventSchema>;
export type Usage = z.infer<typeof usageSchema>;

export async function* readSse(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let id: string | undefined;
  let event: string | undefined;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).replace(/\r$/, "");
        buffer = buffer.slice(end + 1);
        if (line === "") {
          if (data.length) yield { data: data.join("\n"), id, event };
          [data, id, event] = [[], undefined, undefined];
          continue;
        }
        if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        if (line.startsWith("id:")) id = line.slice(3).trimStart();
        if (line.startsWith("event:")) event = line.slice(6).trimStart();
      }
      if (buffer.length > 4_000_000 || data.length > 5000) throw new Error("SSE frame exceeds limits");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** GET /v1/account/usage/today: spend per model since midnight in Mexico City. */
export const usageTodaySchema = z.object({
  total_mxn: moneySchema,
  models: z.array(z.object({
    model: z.string(),
    requests: z.number().int().nonnegative(),
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    cost_mxn: moneySchema,
  })),
});
export type UsageToday = z.infer<typeof usageTodaySchema>;

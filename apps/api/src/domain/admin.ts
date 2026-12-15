import { z } from "zod";
import { fundHandle, routingModeSchema } from "@refillmx/shared";
import { decimal } from "./money.js";

export const accountStatusSchema = z.enum(["active", "paused"]);
export type AccountStatus = z.infer<typeof accountStatusSchema>;
export const voucherStatusSchema = z.enum(["active", "paused"]);
export type VoucherStatus = z.infer<typeof voucherStatusSchema>;

const micropesos = z.string().regex(/^-?\d{1,19}$/)
  .refine((value) => {
    const amount = BigInt(value);
    return amount <= 9_223_372_036_854_775_807n && amount >= -9_223_372_036_854_775_807n;
  }, "Out of bigint range");

export const createAccountInput = z.object({
  handle: fundHandle.optional(),
  name: z.string().trim().min(1).max(120).optional(),
  display_name: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().max(254).nullish(),
  routing_mode: routingModeSchema.optional(),
  status: accountStatusSchema.optional(),
  // Opening balance as a decimal MXN string, credited through an ADMIN_ADJUST ledger entry.
  balance_mxn: z.string().regex(/^\d{1,9}(\.\d{1,6})?$/).optional(),
}).strict();
export type CreateAccountInput = z.infer<typeof createAccountInput>;

export const updateAccountInput = z.object({
  name: z.string().trim().min(1).max(120).nullish(),
  display_name: z.string().trim().min(1).max(120).nullish(),
  email: z.string().trim().email().max(254).nullish(),
  routing_mode: routingModeSchema.optional(),
  status: accountStatusSchema.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Empty patch");
export type UpdateAccountInput = z.infer<typeof updateAccountInput>;

/**
 * Admin adjustment input. Amount is exact integer micropesos (1 MXN = 1_000_000n)
 * sent as `amount_micros`; `amount_mxn` (decimal string, max 6 places) is a convenience
 * alias converted with the same bigint scale — never binary floats.
 */
export const adjustInput = z.object({
  amount_micros: micropesos.optional(),
  amount_mxn: z.string().regex(/^-?\d{1,9}(\.\d{1,6})?$/).optional(),
  reason: z.string().trim().max(280).optional(),
  idempotency_key: z.string().trim().min(1).max(200).optional(),
}).strict().refine((value) => Boolean(value.amount_micros ?? value.amount_mxn), "Amount required");
export type AdjustInput = z.infer<typeof adjustInput>;

export function adjustmentMicros(input: AdjustInput): bigint {
  if (input.amount_micros !== undefined) return BigInt(input.amount_micros);
  const raw = input.amount_mxn!;
  const negative = raw.startsWith("-");
  const value = decimal(negative ? raw.slice(1) : raw);
  return negative ? -value : value;
}

/** Pure rule: an ADMIN_ADJUST may never drive the balance below zero. Returns the new balance or null. */
export function adjustedBalance(balanceMicros: bigint, amountMicros: bigint): bigint | null {
  if (amountMicros === 0n) return null;
  const after = balanceMicros + amountMicros;
  return after >= 0n ? after : null;
}

export const updateVoucherInput = z.object({
  status: voucherStatusSchema.optional(),
  paused: z.boolean().optional(),
  campaign: z.string().trim().regex(/^[\w-]{1,40}$/).optional(),
  max_redemptions: z.number().int().min(1).max(1000).optional(),
  max_uses: z.number().int().min(1).max(1000).optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, "Empty patch");
export type UpdateVoucherInput = z.infer<typeof updateVoucherInput>;

/** Free (non-paid) voucher creation from the console. Codes are stored only as SHA-256. */
export const createVoucherInput = z.object({
  amount_mxn: z.union([z.number().positive().max(10000), z.string().regex(/^\d{1,9}(\.\d{1,6})?$/)]),
  campaign: z.string().trim().regex(/^[\w-]{1,40}$/).default("admin"),
  max_redemptions: z.number().int().min(1).max(1000).default(1),
  uses: z.number().int().min(1).max(1000).optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
  days: z.number().int().min(1).max(365).optional(),
  count: z.number().int().min(1).max(100).default(1),
  /** Hours of access after redemption (0 = never expires). Omitted = VOUCHER_ACCESS_HOURS. */
  access_hours: z.number().int().min(0).max(8760).optional(),
}).strict();
export type CreateVoucherInput = z.infer<typeof createVoucherInput>;

export function voucherAmountMicros(amount: CreateVoucherInput["amount_mxn"]): bigint {
  if (typeof amount === "string") return decimal(amount);
  // Numbers come from JSON; round to cents in micros space without trusting float cents.
  return decimal(amount.toFixed(6));
}

export type AdminAccount = {
  id: string;
  handle: string;
  name: string | null;
  email: string | null;
  balance_micros: string;
  balance_mxn: string;
  low_balance_threshold_mxn: string;
  routing_mode: string;
  status: string;
  registration_source: string;
  claimed_at: string | null;
  key_prefix: string | null;
  created_at: string;
};

export type AdminVoucher = {
  id: string;
  code_hash: string;
  campaign: string;
  amount_micros: string;
  amount_mxn: string;
  max_redemptions: number;
  redemptions: number;
  status: string;
  expires_at: string;
  created_at: string;
  charge_id: string | null;
  gift_id: string | null;
};

export type AdminCharge = {
  id: string;
  account_id: string;
  handle: string | null;
  pey_charge_id: string | null;
  method: string;
  kind: string;
  type: string;
  amount_micros: string;
  amount_mxn: string;
  status: string;
  supporter_name: string | null;
  supporter_note: string | null;
  created_at: string | null;
  paid_at: string | null;
};

export type AdminLedgerEntry = {
  id: string;
  account_id: string;
  handle: string | null;
  type: string;
  amount_micros: string;
  amount_mxn: string;
  balance_after_micros: string;
  balance_after_mxn: string;
  idempotency_key: string;
  metadata: unknown;
  created_at: string;
};

export type AdjustResult =
  | { ok: true; account_id: string; handle: string; amount_micros: string; balance_micros: string; balance_mxn: string; entry_id: string }
  | { ok: false; reason: "not_found" | "insufficient_balance" | "invalid_amount"; balance_micros?: string };

export type AdminListResult<T> = { rows: T[]; total: number };

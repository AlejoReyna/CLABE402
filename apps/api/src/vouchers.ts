// Creates free-trial voucher codes and prints them once. Only their SHA-256 is stored.
// Usage: pnpm --filter api vouchers -- --count 20 --amount 10 --uses 1 --days 14 --campaign linkedin [--horas 24]
// --horas: horas de acceso desde el canje (por defecto VOUCHER_ACCESS_HOURS del gateway; 0 = sin vencimiento).
import { parseArgs } from "node:util";
import { z } from "zod";
import { PostgresStore } from "./adapters/postgres.js";
import { decimal } from "./domain/money.js";
import { newVoucherCode } from "./domain/voucher.js";

const { values } = parseArgs({
  args: process.argv.slice(2).filter((arg) => arg !== "--"),
  options: {
    count: { type: "string", default: "10" },
    amount: { type: "string", default: "10" },
    uses: { type: "string", default: "1" },
    days: { type: "string", default: "14" },
    campaign: { type: "string", default: "linkedin" },
    horas: { type: "string" },
  },
});
const options = z.object({
  count: z.coerce.number().int().min(1).max(500),
  amount: z.string().regex(/^\d{1,3}(\.\d{1,2})?$/).refine((v) => Number(v) > 0 && Number(v) <= 100, "1–100 MXN"),
  uses: z.coerce.number().int().min(1).max(1000),
  days: z.coerce.number().int().min(1).max(90),
  campaign: z.string().regex(/^[\w-]{1,40}$/),
  horas: z.coerce.number().int().min(0).max(8760).optional(),
}).parse(values);

const store = new PostgresStore(z.string().url().parse(process.env.DATABASE_URL));
const codes = Array.from({ length: options.count }, newVoucherCode);
try {
  const inserted = await store.createVouchers({
    codes: codes.map((code) => code.normalized),
    campaign: options.campaign,
    amount: decimal(options.amount),
    maxRedemptions: options.uses,
    expiresAt: new Date(Date.now() + options.days * 86_400_000),
    ...(options.horas !== undefined ? { accessHours: options.horas } : {}),
  });
  const total = Number(options.amount) * options.uses * inserted;
  console.error(`${inserted} códigos · $${options.amount} MXN c/u · ${options.uses} uso(s) · vencen en ${options.days} días`
    + ` · gasto máximo $${total.toFixed(2)} MXN`);
  for (const code of codes) console.log(code.display);
} finally {
  await store.pool.end();
}

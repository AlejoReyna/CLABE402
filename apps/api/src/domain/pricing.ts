import { SCALE, money, quote } from "./money.js";
import type { Price } from "./money.js";
import type { catalog } from "./catalog.js";

/** Recharge amounts a visitor can pay (the same three that POST /v1/charges accepts). */
export const RECHARGES_MXN = [10, 20, 50] as const;

/**
 * Token mix used to turn a recharge into one "tokens" figure: in a chat every turn resends the history,
 * so a conversation reads about 3 tokens for each 1 it writes. The endpoint publishes the mix with the
 * figure, and also the pure-output count, so anyone can redo the math with their own mix.
 */
export const TYPICAL_MIX = { input: 3, output: 1 } as const;

export type CostBasis = {
  /** The dedicated GPU (the first catalog model): billed by the hour whether or not it answers. */
  gpu: {
    instance: string;
    region: string;
    usdPerHour: string;
    /** Minutes the GPU stays on with no traffic before it turns itself off. */
    idleMinutes: number;
    /** Minutes from StartInstances to the first answer (EC2 boot plus loading the model). */
    coldStartMinutes: number;
  };
  /** What the provider of the secondary (managed) model charges per million tokens, in USD. */
  managedUsdPerMillion?: { input: string; output: string };
};

export const DEFAULT_COST_BASIS: CostBasis = {
  gpu: { instance: "g6e.xlarge", region: "us-east-2", usdPerHour: "1.861", idleMinutes: 10, coldStartMinutes: 2.5 },
  managedUsdPerMillion: { input: "0.15", output: "1.20" },
};

export const PRICE_SOURCES = [
  { label: "Precio por hora de EC2 g6e (bajo demanda, Linux)", url: "https://aws.amazon.com/ec2/pricing/on-demand/" },
  { label: "Precio por token de Amazon Bedrock (Qwen3 Next 80B A3B)", url: "https://aws.amazon.com/bedrock/pricing/" },
];

type Model = ReturnType<typeof catalog>[number];

/** USD per million (6 decimals, as `decimal()` stores them) to MXN micros per million, without markup. */
function mxnPerMillion(usd: Price, fx: bigint, markup: bigint) {
  return {
    input: quote(usd, 1_000_000, 0, fx, markup).mxn,
    output: quote(usd, 0, 1_000_000, fx, markup).mxn,
  };
}

/** Largest token count, at TYPICAL_MIX, whose charge (the same `quote` the ledger settles with) fits in `amount`. */
export function tokensForAmount(price: Price, amountMicros: bigint, fx: bigint, markup: bigint) {
  const parts = TYPICAL_MIX.input + TYPICAL_MIX.output;
  // Price of one million "mix units" (each unit = parts tokens), priced exactly as settlement prices them.
  const perMillionUnits = quote(price, TYPICAL_MIX.input * 1_000_000, TYPICAL_MIX.output * 1_000_000, fx, markup).mxn;
  let units = Number((amountMicros * 1_000_000n) / perMillionUnits);
  // quote() rounds to the micro-peso: step back if rounding pushed the exact charge over the amount.
  while (units > 0 && quote(price, units * TYPICAL_MIX.input, units * TYPICAL_MIX.output, fx, markup).mxn > amountMicros) units--;
  const outputPerMillion = quote(price, 0, 1_000_000, fx, markup).mxn;
  let outputOnly = Number((amountMicros * 1_000_000n) / outputPerMillion);
  while (outputOnly > 0 && quote(price, 0, outputOnly, fx, markup).mxn > amountMicros) outputOnly--;
  return {
    tokens: units * parts,
    input_tokens: units * TYPICAL_MIX.input,
    output_tokens: units * TYPICAL_MIX.output,
    output_only_tokens: outputOnly,
  };
}

/**
 * Everything the landing shows about "how many tokens does my recharge buy", computed from the same catalog
 * prices and `quote()` the ledger bills with, plus the AWS cost each price has to cover. Public on purpose:
 * judges and users can check that the figures add up.
 */
export function publicPricing(models: Model[], fx: bigint, markup: bigint, costs: CostBasis = DEFAULT_COST_BASIS) {
  const gpuMxnPerHour = (decimalMul(costs.gpu.usdPerHour, fx) + SCALE / 2n) / SCALE;
  const wakeOverheadMinutes = costs.gpu.idleMinutes + costs.gpu.coldStartMinutes;
  return {
    object: "pricing",
    currency: "MXN",
    usd_to_mxn: money(fx),
    markup: money(markup),
    formula: "MXN por millón = USD por millón × tipo de cambio × margen. Cada solicitud se cobra con los tokens que reporta el modelo.",
    mix: { ...TYPICAL_MIX },
    recharges_mxn: [...RECHARGES_MXN],
    models: models.map((model, index) => {
      const managed = model.runtime?.hosting === "managed" || index > 0;
      const priced = mxnPerMillion(model.price, fx, markup);
      const recharges = RECHARGES_MXN.map((amount) => ({
        amount_mxn: amount,
        ...tokensForAmount(model.price, BigInt(amount) * SCALE, fx, markup),
      }));
      let cost: Record<string, unknown> | undefined;
      if (!managed) {
        // Output tokens per hour the GPU must sell to pay its own hour (input is cheap to read on a GPU).
        const breakEvenPerHour = Number((gpuMxnPerHour * 1_000_000n) / priced.output);
        cost = {
          kind: "gpu_hour",
          instance: costs.gpu.instance,
          region: costs.gpu.region,
          usd_per_hour: costs.gpu.usdPerHour,
          mxn_per_hour: money(gpuMxnPerHour),
          break_even_output_tokens_per_hour: breakEvenPerHour,
          break_even_output_tokens_per_second: Math.ceil(breakEvenPerHour / 3600),
          idle_minutes: costs.gpu.idleMinutes,
          cold_start_minutes: costs.gpu.coldStartMinutes,
          mxn_per_unused_start: money((gpuMxnPerHour * BigInt(Math.round(wakeOverheadMinutes * 10)) + 300n) / 600n),
        };
      } else if (costs.managedUsdPerMillion) {
        const usd = { input: decimalOf(costs.managedUsdPerMillion.input), output: decimalOf(costs.managedUsdPerMillion.output) };
        const paid = mxnPerMillion(usd, fx, SCALE);
        cost = {
          kind: "per_token",
          usd_per_million: costs.managedUsdPerMillion,
          mxn_per_million: { input: money(paid.input), output: money(paid.output) },
          margin_percent: {
            input: marginPercent(priced.input, paid.input),
            output: marginPercent(priced.output, paid.output),
          },
        };
      }
      return {
        id: model.public.id,
        label: model.public.label,
        hosting: managed ? "managed" : "dedicated",
        usd_per_million: { input: money(model.price.input), output: money(model.price.output) },
        mxn_per_million: { input: money(priced.input), output: money(priced.output) },
        recharges,
        ...(cost ? { cost } : {}),
      };
    }),
    sources: PRICE_SOURCES,
  };
}

function decimalOf(value: string) {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, "0").slice(0, 6));
}

/** A decimal string times a micro-scaled bigint, still micro-scaled ×SCALE (caller divides). */
function decimalMul(value: string, scaled: bigint) {
  return decimalOf(value) * scaled;
}

function marginPercent(price: bigint, cost: bigint) {
  if (cost === 0n) return null;
  return Number(((price - cost) * 1000n) / cost) / 10;
}

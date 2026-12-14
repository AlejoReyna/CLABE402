import { SCALE, money, quote, webToolUnitMxn } from "./money.js";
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

/** What the dedicated EC2 GPU (the first catalog model) costs: billed by the hour whether or not it answers. */
export type GpuCost = { instance: string; region: string; usdPerHour: string };

export const DEFAULT_GPU_COST: GpuCost = { instance: "g6e.xlarge", region: "us-east-2", usdPerHour: "1.861" };

export const PRICE_SOURCES = [
  { label: "Precio por hora de EC2 g6e (bajo demanda, Linux)", url: "https://aws.amazon.com/ec2/pricing/on-demand/" },
];

type Model = ReturnType<typeof catalog>[number];

function mxnPerMillion(usd: Price, fx: bigint, markup: bigint) {
  return {
    input: quote(usd, 1_000_000, 0, fx, markup).mxn,
    output: quote(usd, 0, 1_000_000, fx, markup).mxn,
  };
}

/** Largest token count, at TYPICAL_MIX, whose charge (the same `quote` the ledger settles with) fits in `amount`. */
export function tokensForAmount(price: Price, amountMicros: bigint, fx: bigint, markup: bigint) {
  const parts = TYPICAL_MIX.input + TYPICAL_MIX.output;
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
 * Everything the landing shows about "how do my pesos turn into tokens", computed from the same catalog prices,
 * `quote()` and web tool price the ledger bills with. Public on purpose: anyone can check that the figures add up.
 * Models served by a managed per-token provider are left out: the hackathon build serves its own GPUs only.
 */
export function publicPricing(models: Model[], fx: bigint, markup: bigint, webToolPriceUsdMicros: bigint, gpu: GpuCost = DEFAULT_GPU_COST) {
  const gpuMxnPerHour = (decimalOf(gpu.usdPerHour) * fx + SCALE / 2n) / SCALE;
  const webToolMxn = webToolUnitMxn(webToolPriceUsdMicros, fx, markup);
  return {
    object: "pricing",
    currency: "MXN",
    usd_to_mxn: money(fx),
    markup: money(markup),
    formula: "MXN por millón = USD por millón × tipo de cambio × margen.",
    rounding: "Cada respuesta se cobra con los tokens que reporta el modelo: (leídos × precio de lectura + escritos × precio de escritura) / 1,000,000, redondeado al millonésimo de peso más cercano.",
    web_tool: { usd_per_call: money(webToolPriceUsdMicros), mxn_per_call: money(webToolMxn) },
    mix: { ...TYPICAL_MIX },
    recharges_mxn: [...RECHARGES_MXN],
    models: models.flatMap((model, index) => {
      if (model.runtime?.hosting === "managed") return [];
      const priced = mxnPerMillion(model.price, fx, markup);
      const recharges = RECHARGES_MXN.map((amount) => ({
        amount_mxn: amount,
        ...tokensForAmount(model.price, BigInt(amount) * SCALE, fx, markup),
      }));
      // Only the first model runs on the EC2 GPU whose hourly price is public; the others run elsewhere.
      const ec2 = index === 0;
      const breakEvenPerHour = Number((gpuMxnPerHour * 1_000_000n) / priced.output);
      return [{
        id: model.public.id,
        label: model.public.label,
        served_on: ec2 ? `AWS EC2 ${gpu.instance}` : model.public.served_on ?? model.runtime?.provider ?? null,
        usd_per_million: { input: money(model.price.input), output: money(model.price.output) },
        mxn_per_million: { input: money(priced.input), output: money(priced.output) },
        recharges,
        ...(ec2 ? {
          cost: {
            kind: "gpu_hour",
            instance: gpu.instance,
            region: gpu.region,
            usd_per_hour: gpu.usdPerHour,
            mxn_per_hour: money(gpuMxnPerHour),
            break_even_output_tokens_per_hour: breakEvenPerHour,
            break_even_output_tokens_per_second: Math.ceil(breakEvenPerHour / 3600),
          },
        } : {}),
      }];
    }),
    sources: PRICE_SOURCES,
  };
}

function decimalOf(value: string) {
  const [whole = "0", fraction = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, "0").slice(0, 6));
}

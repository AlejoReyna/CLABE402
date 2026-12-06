import { decimal, money, quote } from "./money.js";

export const DEFAULT_PUBLIC_MODEL_ID = "qwen3.6-35b-a3b";
export const DEFAULT_UPSTREAM_MODEL_ID = "Qwen/Qwen3.6-35B-A3B-FP8";

export type SecondaryModelOption = {
  id: string;
  label?: string;
  upstream: string;
  inputUsd?: string;
  outputUsd?: string;
};

export type CatalogOptions = {
  upstreamModelId?: string;
  inputUsd?: string;
  outputUsd?: string;
  secondaryModel?: SecondaryModelOption;
};

export function catalog(fx: bigint, markup: bigint, options: CatalogOptions = {}) {
  const models = [
    {
      id: DEFAULT_PUBLIC_MODEL_ID,
      label: "Qwen 3.6 35B A3B (Apache 2.0)",
      upstream: options.upstreamModelId ?? DEFAULT_UPSTREAM_MODEL_ID,
      input: options.inputUsd ?? "0.40",
      output: options.outputUsd ?? "1.20",
    },
  ];
  if (options.secondaryModel) {
    models.push({
      id: options.secondaryModel.id,
      label: options.secondaryModel.label ?? options.secondaryModel.id,
      upstream: options.secondaryModel.upstream,
      input: options.secondaryModel.inputUsd ?? "1.20",
      output: options.secondaryModel.outputUsd ?? "3.60",
    });
  }
  return models.map(({ input, output, upstream, ...model }) => {
    const price = { input: decimal(input), output: decimal(output) };
    return {
      upstream,
      price,
      public: {
        ...model,
        object: "model" as const,
        created: 0,
        owned_by: "refillmx",
        pricing_mxn_per_million: {
          input: money(quote(price, 1_000_000, 0, fx, markup).mxn),
          output: money(quote(price, 0, 1_000_000, fx, markup).mxn),
        },
      },
    };
  });
}

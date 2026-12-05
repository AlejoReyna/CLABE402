import { decimal, money, quote } from "./money.js";

export function catalog(fx: bigint, markup: bigint, enableK3 = false) {
  const models = [
    { id: "kimi-k2.6", label: "Kimi K2.6", input: "0.95", output: "4.00" },
  ];
  if (enableK3) models.push({ id: "kimi-k3", label: "Kimi K3", input: "3.00", output: "15.00" });
  return models.map(({ input, output, ...model }) => {
    const price = { input: decimal(input), output: decimal(output) };
    return { upstream: model.id, price, public: {
      ...model,
      object: "model" as const,
      created: 0,
      owned_by: "moonshot",
      pricing_mxn_per_million: {
        input: money(quote(price, 1_000_000, 0, fx, markup).mxn),
        output: money(quote(price, 0, 1_000_000, fx, markup).mxn),
      },
    } };
  });
}

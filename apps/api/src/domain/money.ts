export const SCALE = 1_000_000n;

export function decimal(value: string) {
  if (!/^\d+(\.\d{1,6})?$/.test(value)) throw new Error("Invalid monetary precision");
  const [whole = "", fraction = ""] = value.split(".");
  return BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, "0"));
}

export function money(value: bigint) {
  const absolute = value < 0n ? -value : value;
  return (value < 0n ? "-" : "") + absolute / SCALE + "." +
    (absolute % SCALE).toString().padStart(6, "0");
}

export type Price = { input: bigint; output: bigint };

export function estimate(usdPrice: Price, prompt: number, completion: number, fx: bigint, markup: bigint) {
  const usdNumerator = usdPrice.input * BigInt(prompt) + usdPrice.output * BigInt(completion);
  return { numerator: usdNumerator * fx * markup, usdMicros: (usdNumerator + SCALE / 2n) / SCALE };
}

export function quote(usdPrice: Price, prompt: number, completion: number, fx: bigint, markup: bigint) {
  const { numerator, usdMicros } = estimate(usdPrice, prompt, completion, fx, markup);
  const denominator = SCALE ** 3n;
  return { mxn: (numerator + denominator / 2n) / denominator, usdMicros };
}

/** MXN micros (with fx/markup applied) for one executed web tool call priced in USD micros. */
export function webToolUnitMxn(priceUsdMicros: bigint, fx: bigint, markup: bigint): bigint {
  const denominator = SCALE ** 2n;
  return (priceUsdMicros * fx * markup + denominator / 2n) / denominator;
}

export function estimatedCardSavings(confirmedTopups: bigint) {
  return (confirmedTopups * 55n + 500n) / 1000n;
}

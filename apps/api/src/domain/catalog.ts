import { decimal, money, quote } from "./money.js";
import type { RuntimeContext } from "./identity.js";

export const DEFAULT_PUBLIC_MODEL_ID = "qwen3.6-35b-a3b";
export const DEFAULT_UPSTREAM_MODEL_ID = "Qwen/Qwen3.6-35B-A3B-FP8";

/** How this model gets web access: model-driven tool loop, gateway prefetch, or none. */
export type ServerToolsMode = "loop" | "prefetch" | "off";

export type SecondaryModelOption = {
  id: string;
  label?: string;
  upstream: string;
  inputUsd?: string;
  outputUsd?: string;
  serverTools?: ServerToolsMode;
  /** Deployment facts for this model when they differ from the gateway's (e.g. Amazon Bedrock). */
  runtime?: Partial<RuntimeContext>;
  /** The model cannot read images: requests with image parts are refused before reaching it. */
  textOnly?: boolean;
};

export type ExtraModelOption = SecondaryModelOption & {
  /** Longest prompt + completion the upstream accepts; longer requests are sent to the primary model. */
  maxContext?: number;
};

export type CatalogOptions = {
  upstreamModelId?: string;
  primaryMaxContext?: number;
  inputUsd?: string;
  outputUsd?: string;
  secondaryModel?: SecondaryModelOption;
  /** More models after the secondary, each on its own upstream (e.g. Google Cloud Run). */
  extraModels?: ExtraModelOption[];
};

export function catalog(fx: bigint, markup: bigint, options: CatalogOptions = {}) {
  const models: {
    id: string; label: string; upstream: string; input: string; output: string;
    runtime?: Partial<RuntimeContext>; textOnly?: boolean; maxContext?: number; serverTools?: ServerToolsMode;
  }[] = [
    {
      id: DEFAULT_PUBLIC_MODEL_ID,
      label: "Qwen 3.6 35B A3B (Apache 2.0)",
      upstream: options.upstreamModelId ?? DEFAULT_UPSTREAM_MODEL_ID,
      ...(options.primaryMaxContext ? { maxContext: options.primaryMaxContext } : {}),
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
      ...(options.secondaryModel.runtime ? { runtime: options.secondaryModel.runtime } : {}),
      ...(options.secondaryModel.textOnly ? { textOnly: true } : {}),
      ...(options.secondaryModel.serverTools ? { serverTools: options.secondaryModel.serverTools } : {}),
    });
  }
  for (const extra of options.extraModels ?? []) {
    if (models.some((m) => m.id === extra.id)) continue;
    models.push({
      id: extra.id,
      label: extra.label ?? extra.id,
      upstream: extra.upstream,
      input: extra.inputUsd ?? "0.40",
      output: extra.outputUsd ?? "1.20",
      ...(extra.runtime ? { runtime: extra.runtime } : {}),
      ...(extra.textOnly ? { textOnly: true } : {}),
      ...(extra.maxContext ? { maxContext: extra.maxContext } : {}),
      ...(extra.serverTools ? { serverTools: extra.serverTools } : {}),
    });
  }
  return models.map(({ input, output, upstream, runtime, textOnly, maxContext, serverTools, ...model }) => {
    const price = { input: decimal(input), output: decimal(output) };
    const toolsMode: ServerToolsMode = serverTools ?? "loop";
    return {
      upstream,
      price,
      runtime,
      textOnly: textOnly ?? false,
      maxContext,
      serverTools: toolsMode,
      public: {
        ...model,
        object: "model" as const,
        created: 0,
        owned_by: "refillmx",
        server_tools: toolsMode,
        ...(maxContext ? { context_length: maxContext } : {}),
        // Where it runs, for the chat's model menu. The primary (dedicated GPU) has none: the chat shows its live status.
        ...(runtime?.hosting === "managed" ? { always_on: true, served_on: runtime.provider ?? "servicio administrado" }
          : runtime?.provider ? { always_on: false, served_on: [runtime.provider, runtime.gpu].filter(Boolean).join(" · ") } : {}),
        vision: textOnly === true ? false : undefined,
        pricing_mxn_per_million: {
          input: money(quote(price, 1_000_000, 0, fx, markup).mxn),
          output: money(quote(price, 0, 1_000_000, fx, markup).mxn),
        },
      },
    };
  });
}

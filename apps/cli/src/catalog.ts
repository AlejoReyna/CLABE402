import type { CatalogModel } from "./api.js";

/** "gemini" is the Gemini API (generateContent); the gateway does not serve it yet. */
export type AgentInterface = "responses" | "messages" | "chat_completions" | "gemini";

/** What an adapter needs to know about the model it starts with. Comes from GET /v1/models, never hardcoded. */
export type ModelInfo = {
  id: string;
  label: string;
  contextWindow: number;
  maxOutputTokens: number;
  tools: boolean;
  /** A managed model that needs no GPU to start. */
  alwaysOn: boolean;
  /** Where extra/secondary models run (e.g. "Google Cloud Run · ..."). Absent for the primary EC2 GPU. */
  servedOn?: string;
};

/** When the gateway does not publish max_output_tokens. It caps answers at this many tokens itself. */
const FALLBACK_OUTPUT_TOKENS = 4096;

export class ModelError extends Error {}

/**
 * Picks the model: the one asked for (--modelo or the saved choice), else the gateway's default, else the
 * first in the catalog. The gateway still decides at request time what each account may use.
 */
export function pickModel(catalog: CatalogModel[], options: {
  requested?: string | undefined; fallbackContext: number; interface?: AgentInterface;
}): ModelInfo {
  if (!catalog.length) throw new ModelError("El gateway no tiene modelos disponibles ahora mismo.");
  const usable = options.interface
    ? catalog.filter((model) => !model.interfaces || model.interfaces.includes(options.interface!))
    : catalog;
  let model: CatalogModel | undefined;
  if (options.requested) {
    model = catalog.find((entry) => entry.id === options.requested);
    if (!model) {
      throw new ModelError(`El modelo "${options.requested}" no está en el catálogo. Disponibles: ${catalog.map((m) => m.id).join(", ")}.`);
    }
    if (!usable.includes(model)) {
      throw new ModelError(`El modelo "${model.id}" no se puede usar con esta app (${options.interface}).`);
    }
  } else {
    model = usable.find((entry) => entry.default) ?? usable[0];
    if (!model) throw new ModelError("Ningún modelo del catálogo funciona con esta app.");
  }
  return {
    id: model.id,
    label: model.label || model.id,
    contextWindow: model.context_length && model.context_length > 0 ? model.context_length : options.fallbackContext,
    maxOutputTokens: model.max_output_tokens && model.max_output_tokens > 0 ? model.max_output_tokens : FALLBACK_OUTPUT_TOKENS,
    tools: model.supports_tools !== false,
    alwaysOn: model.always_on === true,
    ...(model.served_on ? { servedOn: model.served_on } : {}),
  };
}

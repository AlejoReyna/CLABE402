import type { RoutingMode } from "@refillmx/shared";
import type { z } from "zod";
import { defaultResponseTokens, type chatInput } from "./chat.js";
import { DEFAULT_PUBLIC_MODEL_ID } from "./catalog.js";

type Chat = z.infer<typeof chatInput>;
type RoutingInput = Pick<Chat, "model" | "messages">;

export interface ModelRoutingStrategy {
  select(request: RoutingInput): string;
}

const architecture = /\b(arquitectura|architecture|system design|diseño de sistemas?|diseño (?:del|de un) sistema)\b/iu;
const manual: ModelRoutingStrategy = { select: ({ model }) => model };

export function modelRoutingStrategy(
  mode: RoutingMode,
  primaryModelId = DEFAULT_PUBLIC_MODEL_ID,
  secondaryModelId?: string,
): ModelRoutingStrategy {
  if (mode === "manual") return manual;
  if (!secondaryModelId) return { select: () => primaryModelId };
  return {
    select({ messages }) {
      const prompts = messages.filter(({ role }) => role === "user").map(({ content }) =>
        typeof content === "string" ? content : content?.map((p) => p.type === "text" ? p.text : "").join(" ") ?? "");
      const latest = prompts.at(-1) ?? "";
      const long = latest.length >= 2000 || prompts.join("\n").length >= 8000;
      return long || architecture.test(latest) ? secondaryModelId : primaryModelId;
    },
  };
}

/** Room kept for the answer when checking whether a prompt fits a model's context. */
export const CONTEXT_ANSWER_RESERVE = defaultResponseTokens;

/**
 * Rough prompt size in tokens (~3.5 characters per token, images counted as 1k each), used only to decide
 * whether a request fits a model whose vLLM was started with a short --max-model-len.
 */
export function estimatePromptTokens(request: unknown): number {
  let images = 0;
  const text = JSON.stringify(request).replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]*/g, () => {
    images += 1;
    return "data:,";
  });
  return Math.ceil(text.length / 3.5) + images * 1024;
}

export function fitsContext(request: unknown, maxContext?: number, outputTokens = CONTEXT_ANSWER_RESERVE): boolean {
  if (!maxContext) return true;
  return estimatePromptTokens(request) + outputTokens <= maxContext;
}

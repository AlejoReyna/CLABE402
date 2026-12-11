import type { RoutingMode } from "@refillmx/shared";
import type { z } from "zod";
import type { chatInput } from "./chat.js";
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

import type { RoutingMode } from "@refillmx/shared";
import type { z } from "zod";
import type { chatInput } from "./chat.js";

type Chat = z.infer<typeof chatInput>;
type RoutingInput = Pick<Chat, "model" | "messages">;

export interface ModelRoutingStrategy {
  select(request: RoutingInput): string;
}

const architecture = /\b(arquitectura|architecture|system design|diseño de sistemas?|diseño (?:del|de un) sistema)\b/iu;
const manual: ModelRoutingStrategy = { select: ({ model }) => model };

const autoSaver: ModelRoutingStrategy = {
  select({ messages }) {
    const prompts = messages.filter(({ role }) => role === "user").map(({ content }) =>
      typeof content === "string" ? content : content?.map(({ text }) => text).join(" ") ?? "");
    const latest = prompts.at(-1) ?? "";
    const long = latest.length >= 2000 || prompts.join("\n").length >= 8000;
    return long || architecture.test(latest) ? "kimi-k3" : "kimi-k2.6";
  },
};

export function modelRoutingStrategy(mode: RoutingMode, k3Enabled: boolean): ModelRoutingStrategy {
  if (mode === "manual") return manual;
  return k3Enabled ? autoSaver : { select: () => "kimi-k2.6" };
}

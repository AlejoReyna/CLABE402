import { modelOutputLimit } from "./chat.js";
import type { catalog } from "./catalog.js";

type Model = ReturnType<typeof catalog>[number];

/** Which catalog models the web chat shows and which one it starts on (CHAT_VISIBLE_MODELS / CHAT_DEFAULT_MODEL). */
export type ChatModelPolicy = { visible: readonly string[]; default?: string };

/**
 * Name and short detail the chat shows for a model, read from its upstream id: "nvidia/Gemma-4-26B-A4B-NVFP4" →
 * "Gemma 4" · "26B · A4B". The upstream id itself never leaves the server. Other models keep their catalog label.
 */
export function chatPresentation(model: Pick<Model, "upstream"> & { public: { id: string; label: string } }) {
  const gemma = /gemma[-_ ]?(\d+(?:\.\d+)?)/i.exec(model.upstream);
  if (gemma) {
    const size = /(\d+(?:\.\d+)?B)[-_](A\d+(?:\.\d+)?B)/i.exec(model.upstream);
    return { name: "Gemma " + gemma[1], ...(size ? { detail: size[1]!.toUpperCase() + " · " + size[2]!.toUpperCase() } : {}) };
  }
  const qwen = /qwen[-_ ]?(\d+(?:\.\d+)?)/i.exec(model.upstream);
  if (qwen) {
    const size = /(\d+(?:\.\d+)?)B/i.exec(model.upstream);
    return { name: "Qwen" + qwen[1], ...(size ? { detail: size[1]!.toUpperCase() } : {}) };
  }
  const label = model.public.label.replace(/^(?:Mini|Nano|Pro)\s*·\s*/i, "").trim();
  return { name: label || model.public.id };
}

/**
 * The chat's catalog: only the visible models, from the gateway's own catalog (never from the upstream, so reading
 * it wakes no GPU). A configured id that the catalog lacks comes back as unavailable instead of disappearing, so the
 * chat can say so honestly. Without a policy every catalog model is visible, as before.
 */
export function chatCatalog(models: Model[], policy: ChatModelPolicy, maxOutputTokens: number) {
  const ids = policy.visible.length ? [...policy.visible] : models.map((m) => m.public.id);
  const defaultId = policy.default && ids.includes(policy.default) ? policy.default : ids[0];
  const primary = models[0];
  return {
    object: "list" as const,
    default: defaultId ?? null,
    data: ids.map((id) => {
      const model = models.find((m) => m.public.id === id);
      if (!model) return { id, available: false as const, default: id === defaultId };
      const { label: _label, ...rest } = model.public;
      return {
        ...rest,
        ...chatPresentation(model),
        available: true as const,
        default: id === defaultId,
        // primary = the gateway's own GPU with a live status; managed = always on; on_demand = starts when used.
        tier: model === primary ? "primary" as const : model.runtime?.hosting === "managed" ? "managed" as const : "on_demand" as const,
        max_output_tokens: modelOutputLimit(model.maxContext, maxOutputTokens),
      };
    }),
  };
}

/** True when the chat lists this model: then it is served exactly as asked, with no silent switch. */
export const chatVisible = (policy: ChatModelPolicy, id: string) => policy.visible.includes(id);

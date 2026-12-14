import { z } from "zod";

const textPart = z.object({ type: z.literal("text"), text: z.string() }).strict();
/* OpenAI-compatible image part: https URL or data URL from the web chat. The URL cap (~2.6 MB of
 * base64) matches the chat route's body limit; whether the upstream checkpoint can see it depends
 * on how vLLM was started (see UPSTREAM_VISION_ENABLED / --language-model-only). */
const IMAGE_MIMES = ["png", "jpeg", "jpg", "webp", "gif"];
export function isAllowedImageUrl(url: string): boolean {
  if (url.startsWith("https://") && url.length <= 8_192) return true;
  const match = /^data:image\/([a-z]+);base64,([A-Za-z0-9+/=]+)$/.exec(url);
  return Boolean(match && IMAGE_MIMES.includes(match[1]!) && match[2]!.length % 4 === 0);
}
const imagePart = z.object({
  type: z.literal("image_url"),
  image_url: z.object({
    url: z.string().min(1).max(2_600_000).refine(isAllowedImageUrl, "La imagen debe ser https:// o un data URL de imagen válido."),
    detail: z.enum(["auto", "low", "high"]).optional(),
  }).strict(),
}).strict();
export type ImagePart = z.infer<typeof imagePart>;
const message = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.array(z.union([textPart, imagePart])), z.null()]).optional(),
  name: z.string().max(64).optional(),
  tool_call_id: z.string().max(256).optional(),
  tool_calls: z.array(z.object({
    id: z.string(),
    type: z.literal("function"),
    function: z.object({ name: z.string(), arguments: z.string() }),
  })).optional(),
}).strict();
const tool = z.object({
  type: z.literal("function"),
  function: z.object({
    name: z.string().max(64),
    description: z.string().optional(),
    parameters: z.record(z.unknown()).optional(),
    strict: z.boolean().nullable().optional(),
  }).strict(),
}).strict();
export const defaultMaxCompletionTokens = 16_384;
export const defaultResponseTokens = 4_096;

/** A shorter window keeps at least half available for the prompt and tools at the advertised cap. */
export function modelOutputLimit(maxContext?: number, cap = defaultMaxCompletionTokens) {
  return Math.min(cap, defaultMaxCompletionTokens, maxContext === undefined ? Infinity : Math.floor(maxContext / 2));
}

export function outputBudget(
  request: { max_completion_tokens?: number | null; max_tokens?: number | null },
  cap = defaultMaxCompletionTokens,
) {
  return Math.min(request.max_completion_tokens ?? request.max_tokens ?? defaultResponseTokens, cap);
}
export const maxCompletionTokensSetting = z.coerce.number().int().min(1).max(defaultMaxCompletionTokens).default(defaultMaxCompletionTokens);
const chatFields = z.object({
  model: z.string().min(1).max(120),
  messages: z.array(message).min(1).max(512),
  stream: z.boolean().nullable().optional(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).nullable().optional(),
  temperature: z.number().min(0).max(2).nullable().optional(),
  top_p: z.number().min(0).max(1).nullable().optional(),
  n: z.literal(1).nullable().optional(),
  presence_penalty: z.number().min(-2).max(2).nullable().optional(),
  frequency_penalty: z.number().min(-2).max(2).nullable().optional(),
  stop: z.union([z.string(), z.array(z.string()).max(4)]).nullable().optional(),
  seed: z.number().int().nullable().optional(),
  tools: z.array(tool).max(128).optional(),
  tool_choice: z.union([z.enum(["auto", "none", "required"]), z.object({
    type: z.literal("function"), function: z.object({ name: z.string() }),
  })]).optional(),
  parallel_tool_calls: z.boolean().optional(),
  response_format: z.discriminatedUnion("type", [
    z.object({ type: z.literal("text") }),
    z.object({ type: z.literal("json_object") }),
    z.object({ type: z.literal("json_schema"), json_schema: z.record(z.unknown()) }),
  ]).optional(),
  reasoning_effort: z.enum(["none", "minimal", "low", "medium", "high", "xhigh"]).nullable().optional(),
  user: z.string().max(128).optional(),
  // Sent by coding agents (Kimi Code, Codex-style clients) as a cache hint. Accepted and not forwarded.
  prompt_cache_key: z.string().max(256).optional(),
  // Our chat's "Buscar en la web" toggle for prefetch models (T7). Consumed by the gateway, never forwarded.
  clabe402_web: z.boolean().optional(),
});

export function createChatInput(maxCompletionTokens = defaultMaxCompletionTokens) {
  const tokenLimit = z.number().int().min(1).max(modelOutputLimit(undefined, maxCompletionTokens)).nullish();
  return chatFields.extend({ max_tokens: tokenLimit, max_completion_tokens: tokenLimit }).strict()
    .refine((req) => req.max_tokens == null || req.max_completion_tokens == null, {
      message: "Usa solo un límite de tokens de salida.",
    });
}

export const chatInput = createChatInput();

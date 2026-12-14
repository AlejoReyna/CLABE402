import { z } from "zod";

const textPart = z.object({ type: z.literal("text"), text: z.string() }).strict();
const message = z.object({
  role: z.enum(["system", "developer", "user", "assistant", "tool"]),
  content: z.union([z.string(), z.array(textPart), z.null()]).optional(),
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
export const defaultMaxCompletionTokens = 2048;
export const maxCompletionTokensSetting = z.coerce.number().int().min(1).max(4096).default(defaultMaxCompletionTokens);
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
  // Opt-in server-side web_search / fetch_url tool loop for the web app. Accepted and not forwarded.
  web_search: z.boolean().nullable().optional(),
});

export function createChatInput(maxCompletionTokens = defaultMaxCompletionTokens) {
  const tokenLimit = z.number().int().min(1).max(Math.min(maxCompletionTokens, 4096)).nullish();
  return chatFields.extend({ max_tokens: tokenLimit, max_completion_tokens: tokenLimit }).strict()
    .refine((req) => req.max_tokens == null || req.max_completion_tokens == null, {
      message: "Usa solo un límite de tokens de salida.",
    });
}

export const chatInput = createChatInput();

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { ChatRequest } from "../ports/services.js";
import { defaultMaxCompletionTokens, isAllowedImageUrl, modelOutputLimit } from "./chat.js";
import { webToolDefinitions, type ServerToolExecution } from "./web-tools.js";

/**
 * Anthropic Messages API (POST /v1/messages), the only format Claude Code speaks through ANTHROPIC_BASE_URL.
 * Translated to Chat Completions for vLLM. Claude Code adds fields its newer models understand (thinking,
 * context_management, output_config, cache_control, beta tool fields); an open-weights model can't use them, so
 * they are accepted and dropped rather than rejected: Claude Code changes often and a 400 would stop it.
 */
const textBlock = z.object({ type: z.literal("text"), text: z.string() }).passthrough();
const toolUseBlock = z.object({
  type: z.literal("tool_use"), id: z.string().min(1).max(256), name: z.string().min(1).max(128), input: z.unknown(),
}).passthrough();
const toolResultBlock = z.object({
  type: z.literal("tool_result"),
  tool_use_id: z.string().min(1).max(256),
  content: z.union([z.string(), z.array(z.object({ type: z.string() }).passthrough())]).optional(),
  is_error: z.boolean().optional(),
}).passthrough();
const otherBlock = z.object({ type: z.string() }).passthrough();
const block = z.union([textBlock, toolUseBlock, toolResultBlock, otherBlock]);
const message = z.object({
  role: z.enum(["user", "assistant", "system"]),
  content: z.union([z.string(), z.array(block).max(4096)]),
}).passthrough();
const tool = z.object({
  name: z.string().min(1).max(128),
  description: z.string().optional(),
  input_schema: z.record(z.unknown()).optional(),
  type: z.string().optional(),
  max_uses: z.number().int().min(0).optional(),
}).passthrough();

/** Anthropic native server web_search tools carry a type like `web_search_20250305`. */
export const isNativeWebSearchTool = (entry: { type?: string }) => Boolean(entry.type?.startsWith("web_search_"));

/** Smallest max_uses among the native web_search tools declared, when any. */
export function nativeMaxUsesOf(request: MessagesRequest): number | undefined {
  const uses = (request.tools ?? []).filter(isNativeWebSearchTool)
    .map((tool) => tool.max_uses).filter((value): value is number => value !== undefined);
  return uses.length ? Math.min(...uses) : undefined;
}

export const WEB_SEARCH_SHORTCUT_PREFIX = "Perform a web search for the query:";

/**
 * Claude Code short-circuit shape (LiteLLM interception): every tool is the native
 * web_search and the last user message starts with the search prefix. The gateway then
 * searches directly without calling the model.
 */
export function webSearchShortcutQuery(request: MessagesRequest): string | undefined {
  const tools = request.tools ?? [];
  if (!tools.length || !tools.every(isNativeWebSearchTool)) return undefined;
  const lastUser = [...request.messages].reverse().find((m) => m.role === "user");
  if (!lastUser) return undefined;
  const text = blockText(lastUser.content).trim();
  if (!text.startsWith(WEB_SEARCH_SHORTCUT_PREFIX)) return undefined;
  const query = text.slice(WEB_SEARCH_SHORTCUT_PREFIX.length).trim().split("\n")[0]?.trim() ?? "";
  return query || undefined;
}

export function createMessagesInput(maxCompletionTokens = defaultMaxCompletionTokens) {
  return z.object({
    model: z.string().min(1).max(120),
    messages: z.array(message).min(1).max(2048),
    system: z.union([z.string(), z.array(otherBlock)]).optional(),
    // Claude Code asks for 32k; the gateway caps output at its own limit instead of refusing.
    max_tokens: z.number().int().min(1).transform((value) => Math.min(value, modelOutputLimit(undefined, maxCompletionTokens))),
    stream: z.boolean().optional(),
    tools: z.array(tool).max(256).optional(),
    tool_choice: z.object({ type: z.string(), name: z.string().optional() }).passthrough().optional(),
    temperature: z.number().min(0).max(2).optional(),
    top_p: z.number().min(0).max(1).optional(),
    stop_sequences: z.array(z.string()).max(4).optional(),
  }).passthrough();
}
export type MessagesRequest = z.infer<ReturnType<typeof createMessagesInput>>;

type ChatMessage = ChatRequest["messages"][number];
type ChatTool = NonNullable<ChatRequest["tools"]>[number];

function blockText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { type?: string; text?: unknown }) =>
    part?.type === "text" && typeof part.text === "string" ? part.text
      : part?.type === "image" ? "[imagen omitida: el modelo no ve imágenes]" : "").filter(Boolean).join("\n");
}

/** Tool names in Chat Completions allow at most 64 characters. */
const toolName = (name: string) => name.length <= 64 ? name : name.slice(0, 64);

export function messagesToChat(request: MessagesRequest): ChatRequest {
  const messages: ChatMessage[] = [];
  const system = blockText(request.system);
  if (system) messages.push({ role: "system", content: system });
  for (const entry of request.messages) {
    if (entry.role === "system") {
      // Mid-conversation reminders. Qwen's template wants a single leading system message, so they ride as user text.
      const text = blockText(entry.content);
      if (text) messages.push({ role: "user", content: text });
      continue;
    }
    if (typeof entry.content === "string") {
      messages.push({ role: entry.role, content: entry.content });
      continue;
    }
    if (entry.role === "assistant") {
      const text = entry.content.filter((part) => part.type === "text").map((part) => (part as { text: string }).text).join("");
      const calls = entry.content.filter((part): part is z.infer<typeof toolUseBlock> => part.type === "tool_use")
        .map((part) => ({
          id: part.id, type: "function" as const,
          function: { name: toolName(part.name), arguments: JSON.stringify(part.input ?? {}) },
        }));
      // thinking and redacted_thinking blocks are dropped: they are signed by the model that wrote them.
      if (!text && calls.length === 0) continue;
      messages.push({ role: "assistant", content: text || null, ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    let pending: Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }> = [];
    const flushText = () => {
      if (!pending.length) return;
      const hasImage = pending.some((p) => p.type === "image_url");
      messages.push(hasImage
        ? { role: "user", content: pending }
        : { role: "user", content: pending.map((p) => (p as { text: string }).text).join("\n") });
      pending = [];
    };
    for (const part of entry.content) {
      if (part.type === "tool_result") {
        const result = part as z.infer<typeof toolResultBlock>;
        flushText();
        const text = blockText(result.content);
        messages.push({ role: "tool", tool_call_id: result.tool_use_id, content: result.is_error ? "Error: " + text : text });
      } else if (part.type === "text") {
        pending.push({ type: "text", text: (part as { text: string }).text });
      } else if (part.type === "image") {
        // Anthropic image block: base64 source or public URL. Converted to the chat image_url part
        // the upstream vLLM sees; anything else stays as a text placeholder.
        const source = (part as { source?: { type?: string; media_type?: string; data?: string; url?: string } }).source;
        const url = source?.type === "base64" && source.media_type && source.data
          ? `data:${source.media_type};base64,${source.data}`
          : source?.type === "url" ? source.url : undefined;
        if (url && isAllowedImageUrl(url)) pending.push({ type: "image_url", image_url: { url } });
        else pending.push({ type: "text", text: "[imagen omitida: formato no soportado]" });
      } else if (part.type === "document") {
        pending.push({ type: "text", text: "[documento omitido: el modelo no lo puede leer]" });
      }
    }
    flushText();
  }

  const tools: ChatTool[] = [];
  for (const entry of request.tools ?? []) {
    // Anthropic native web_search (web_search_…) maps to the gateway-executed server tools.
    if (isNativeWebSearchTool(entry)) {
      for (const def of webToolDefinitions) {
        if (!tools.some((t) => t.function.name === def.function.name)) tools.push(def);
      }
      continue;
    }
    // Other server tools (advisor…) carry a type and no input_schema; vLLM can't run them.
    if (entry.type && entry.type !== "custom" && !entry.input_schema) continue;
    tools.push({
      type: "function",
      function: {
        name: toolName(entry.name),
        ...(entry.description ? { description: entry.description } : {}),
        parameters: entry.input_schema ?? { type: "object", properties: {} },
      },
    });
  }
  const choice = request.tool_choice;
  const toolChoice: ChatRequest["tool_choice"] | undefined = !choice || tools.length === 0 ? undefined
    : choice.type === "any" ? "required"
    : choice.type === "none" ? "none"
    : choice.type === "tool" && choice.name ? { type: "function", function: { name: toolName(choice.name) } }
    : "auto";

  return {
    model: request.model,
    messages,
    max_tokens: request.max_tokens,
    ...(request.stream ? { stream: true } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.top_p !== undefined ? { top_p: request.top_p } : {}),
    ...(request.stop_sequences?.length ? { stop: request.stop_sequences } : {}),
    ...(tools.length ? { tools } : {}),
    ...(toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
  };
}

export const newMessageId = () => "msg_" + randomUUID().replaceAll("-", "");

/** Anthropic requires server tool ids to start with `srvtoolu_` or it rejects replayed history. */
export const newServerToolId = () => "srvtoolu_" + randomUUID().replaceAll("-", "");

export type NativeSearchBlock =
  | { type: "server_tool_use"; id: string; name: "web_search"; input: { query: string } }
  | { type: "web_search_tool_result"; tool_use_id: string;
      content: Array<{ type: "web_search_result"; url: string; title: string; page_age: null; encrypted_content: string }>
        | { type: "web_search_tool_result_error"; error_code: string } };

function executionResults(text: string): Array<{ title: string; url: string; snippet?: string }> {
  try {
    const parsed = JSON.parse(text) as { results?: Array<{ title?: string; url?: string; snippet?: string }> };
    return (parsed.results ?? []).filter((r) => r.url).map((r) => ({ title: r.title ?? "", url: r.url!, snippet: r.snippet }));
  } catch {
    return [];
  }
}

/** Plain-text rendering of search results for the short-circuit text block. */
export function searchResultsText(executions: Array<ServerToolExecution & { name: string }>): string {
  const lines: string[] = [];
  for (const execution of executions.filter((e) => e.name === "web_search")) {
    for (const result of executionResults(execution.text)) {
      lines.push(`${result.title}\n${result.url}${result.snippet ? "\n" + result.snippet : ""}`);
    }
  }
  return lines.join("\n\n");
}

/**
 * Native Anthropic block pairs (server_tool_use + web_search_tool_result) for every executed
 * web_search, in execution order. Failures carry the web_search_tool_result_error block.
 */
export function nativeSearchBlocks(executions: Array<ServerToolExecution & { name: string }>): NativeSearchBlock[] {
  const blocks: NativeSearchBlock[] = [];
  for (const execution of executions.filter((e) => e.name === "web_search")) {
    const id = newServerToolId();
    blocks.push({ type: "server_tool_use", id, name: "web_search", input: { query: execution.query ?? "" } });
    if (execution.failed) {
      blocks.push({
        type: "web_search_tool_result", tool_use_id: id,
        content: { type: "web_search_tool_result_error", error_code: "unavailable" },
      });
    } else {
      blocks.push({
        type: "web_search_tool_result", tool_use_id: id,
        content: executionResults(execution.text).map((r) => ({
          type: "web_search_result" as const, url: r.url, title: r.title, page_age: null, encrypted_content: "",
        })),
      });
    }
  }
  return blocks;
}

export function stopReason(finish: string | null | undefined, sawTool: boolean) {
  if (finish === "tool_calls" || (sawTool && finish !== "length")) return "tool_use";
  if (finish === "length") return "max_tokens";
  if (finish === "stop_sequence") return "stop_sequence";
  return "end_turn";
}

/** Parses a tool call's JSON arguments; models sometimes emit invalid JSON, which Claude Code would reject. */
export function toolInput(argumentsText: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(argumentsText || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : { value: parsed };
  } catch {
    return { _raw: argumentsText };
  }
}

const errorTypes: Record<number, string> = {
  400: "invalid_request_error", 401: "authentication_error", 402: "billing_error", 403: "permission_error",
  404: "not_found_error", 413: "request_too_large", 429: "rate_limit_error", 529: "overloaded_error",
};

/**
 * Re-shapes a gateway error (OpenAI format) as an Anthropic error. A GPU that is still booting answers 529
 * overloaded with retry-after, which Claude Code retries on its own while the instance starts.
 */
export async function toAnthropicError(response: Response) {
  const body = await response.json().catch(() => ({})) as { error?: { message?: string; code?: string } & Record<string, unknown> };
  const warming = body.error?.code === "gpu_warming_up";
  const status = warming ? 529 : response.status;
  const { message: text = "Error del gateway.", code, type: _type, param: _param, ...details } = body.error ?? {};
  return Response.json({
    type: "error",
    error: { type: errorTypes[status] ?? (status >= 500 ? "api_error" : "invalid_request_error"), message: text, code, ...details },
  }, {
    status,
    headers: warming ? { "retry-after": "20", "x-should-retry": "true" }
      : body.error?.code === "gpu_busy" ? { "retry-after": "10", "x-should-retry": "true" }
      // Every seat is held: the client may wait it out, the gateway says how long.
      : body.error?.code === "gpu_full" ? { "retry-after": String(Number(body.error.retry_after_seconds) || 60) } : {},
  });
}

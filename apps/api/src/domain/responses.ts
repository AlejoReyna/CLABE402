import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Usage } from "@refillmx/shared";
import type { ChatRequest } from "../ports/services.js";
import { defaultMaxCompletionTokens } from "./chat.js";

const inputTextPart = z.discriminatedUnion("type", [
  z.object({ type: z.literal("input_text"), text: z.string() }).passthrough(),
  z.object({ type: z.literal("output_text"), text: z.string() }).passthrough(),
  z.object({ type: z.literal("text"), text: z.string() }).passthrough(),
  z.object({ type: z.literal("refusal"), refusal: z.string() }).passthrough(),
]);

const messageItem = z.object({
  type: z.literal("message").optional(),
  role: z.enum(["system", "developer", "user", "assistant"]),
  content: z.union([z.string(), z.array(z.union([inputTextPart, z.object({ type: z.string() }).passthrough()]))]),
}).passthrough();

const functionCallItem = z.object({
  type: z.literal("function_call"),
  call_id: z.string().min(1).max(256),
  name: z.string().min(1).max(64),
  arguments: z.string(),
}).passthrough();

const functionCallOutputItem = z.object({
  type: z.literal("function_call_output"),
  call_id: z.string().min(1).max(256),
  output: z.union([z.string(), z.array(z.union([inputTextPart, z.object({ type: z.string() }).passthrough()]))]),
}).passthrough();

const reasoningItem = z.object({
  type: z.literal("reasoning"),
}).passthrough();

const inputItem = z.union([
  functionCallItem,
  functionCallOutputItem,
  reasoningItem,
  messageItem,
]);

const functionTool = z.object({
  type: z.literal("function"),
  name: z.string().min(1).max(64),
  description: z.string().nullish(),
  parameters: z.record(z.unknown()).nullish(),
  strict: z.boolean().nullish(),
}).passthrough();

const unknownTool = z.object({
  type: z.string().refine((value) => value !== "function"),
}).passthrough();

const toolChoice = z.union([
  z.enum(["none", "auto", "required"]),
  z.object({ type: z.literal("function"), name: z.string().min(1).max(64) }).passthrough(),
  z.object({ type: z.string().refine((value) => value !== "function") }).passthrough(),
]);

export function createResponsesInput(maxCompletionTokens = defaultMaxCompletionTokens) {
  const tokenLimit = z.number().int().min(1).max(Math.min(maxCompletionTokens, 4096)).nullish();
  return z.object({
    model: z.string().min(1).max(120),
    input: z.union([z.string(), z.array(inputItem).max(1024)]).optional(),
    instructions: z.string().nullish(),
    tools: z.array(z.union([functionTool, unknownTool])).max(128).nullish(),
    tool_choice: toolChoice.nullish(),
    stream: z.boolean().nullish(),
    max_output_tokens: tokenLimit,
    temperature: z.number().min(0).max(2).nullish(),
    top_p: z.number().min(0).max(1).nullish(),
  }).passthrough().refine((req) => {
    if (typeof req.input === "string") return true;
    const hasInstructions = typeof req.instructions === "string" && req.instructions.length > 0;
    const hasItems = Array.isArray(req.input) && req.input.some((item) => item.type !== "reasoning");
    return hasInstructions || hasItems;
  }, { message: "La solicitud requiere input o instructions.", path: ["input"] });
}

export const responsesInput = createResponsesInput();
export type ResponsesRequest = z.infer<typeof responsesInput>;

type ChatMessage = ChatRequest["messages"][number];
type ChatTool = NonNullable<ChatRequest["tools"]>[number];
type ChatToolCall = NonNullable<ChatMessage["tool_calls"]>[number];

function extractText(content: string | Array<{ type: string; text?: unknown; refusal?: unknown }>): string {
  if (typeof content === "string") return content;
  const parts: string[] = [];
  for (const part of content) {
    if ((part.type === "input_text" || part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
      parts.push(part.text);
    } else if (part.type === "refusal" && typeof part.refusal === "string") {
      parts.push(part.refusal);
    }
  }
  return parts.join("\n");
}

function translateToolChoice(
  choice: ResponsesRequest["tool_choice"],
  hasTools: boolean,
): ChatRequest["tool_choice"] | undefined {
  if (!choice) return undefined;
  if (typeof choice === "string") return hasTools || choice === "none" || choice === "auto" ? choice : undefined;
  if (choice.type === "function" && typeof choice.name === "string" && hasTools) {
    return { type: "function", function: { name: choice.name } };
  }
  return undefined;
}

/** Translates a validated Responses API request into an internal Chat Completions request. */
export function toChatRequest(request: ResponsesRequest): ChatRequest {
  const messages: ChatMessage[] = [];
  if (request.instructions) {
    messages.push({ role: "system", content: request.instructions });
  }
  if (typeof request.input === "string") {
    messages.push({ role: "user", content: request.input });
  } else if (Array.isArray(request.input)) {
    for (const item of request.input) {
      if (item.type === "reasoning") continue;
      if (item.type === "function_call") {
        const call: ChatToolCall = {
          id: item.call_id,
          type: "function",
          function: { name: item.name, arguments: item.arguments },
        };
        const previous = messages.at(-1);
        if (previous?.role === "assistant") {
          previous.tool_calls = [...(previous.tool_calls ?? []), call];
        } else {
          messages.push({ role: "assistant", content: null, tool_calls: [call] });
        }
        continue;
      }
      if (item.type === "function_call_output") {
        messages.push({
          role: "tool",
          tool_call_id: item.call_id,
          content: extractText(item.output),
        });
        continue;
      }
      messages.push({
        role: item.role,
        content: extractText(item.content),
      });
    }
  }

  const tools: ChatTool[] = [];
  for (const tool of request.tools ?? []) {
    if (tool.type !== "function") continue;
    const fn = tool as z.infer<typeof functionTool>;
    tools.push({
      type: "function",
      function: {
        name: fn.name,
        ...(fn.description != null ? { description: fn.description } : {}),
        ...(fn.parameters != null ? { parameters: fn.parameters } : {}),
        ...(fn.strict !== undefined ? { strict: fn.strict } : {}),
      },
    });
  }

  const mappedChoice = translateToolChoice(request.tool_choice, tools.length > 0);
  return {
    model: request.model,
    messages,
    ...(request.stream != null ? { stream: request.stream } : {}),
    ...(request.max_output_tokens != null ? { max_tokens: request.max_output_tokens } : {}),
    ...(request.temperature != null ? { temperature: request.temperature } : {}),
    ...(request.top_p != null ? { top_p: request.top_p } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(mappedChoice !== undefined ? { tool_choice: mappedChoice } : {}),
  };
}

export type ResponseOutputTextContent = {
  type: "output_text";
  text: string;
  annotations: [];
};

export type ResponseMessageItem = {
  id: string;
  type: "message";
  status: "in_progress" | "completed";
  role: "assistant";
  content: ResponseOutputTextContent[];
};

export type ResponseFunctionCallItem = {
  id: string;
  type: "function_call";
  status: "in_progress" | "completed";
  call_id: string;
  name: string;
  arguments: string;
};

export type ResponseOutputItem = ResponseMessageItem | ResponseFunctionCallItem;

export type ResponseUsageBody = {
  input_tokens: number;
  input_tokens_details: { cached_tokens: number };
  output_tokens: number;
  output_tokens_details: { reasoning_tokens: number };
  total_tokens: number;
};

export function toResponseUsage(usage: Usage): ResponseUsageBody {
  return {
    input_tokens: usage.prompt_tokens,
    input_tokens_details: { cached_tokens: 0 },
    output_tokens: usage.completion_tokens,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: usage.prompt_tokens + usage.completion_tokens,
  };
}

export function newResponseId(prefix: "resp" | "msg" | "fc" | "call") {
  return prefix + "_" + randomUUID().replaceAll("-", "");
}

export function buildResponseObject(params: {
  id: string;
  model: string;
  createdAt: number;
  status: "in_progress" | "completed" | "failed";
  output: ResponseOutputItem[];
  usage?: Usage;
  error?: { code: string; message: string } | null;
}) {
  const outputText = params.output
    .filter((item): item is ResponseMessageItem => item.type === "message")
    .flatMap((item) => item.content.map((part) => part.text))
    .join("");
  return {
    id: params.id,
    object: "response" as const,
    created_at: params.createdAt,
    status: params.status,
    error: params.error ?? null,
    incomplete_details: null,
    model: params.model,
    output: params.output,
    output_text: outputText,
    ...(params.usage ? { usage: toResponseUsage(params.usage) } : {}),
  };
}

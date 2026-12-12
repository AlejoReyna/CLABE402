import { markInferenceFailure, markInferenceResponse } from "../application/inference-observability.js";
import type { ChatRequest, LlmProvider } from "../ports/services.js";

// Qwen3.6 thinks by default and every thinking token is billed to the user.
// Only an explicit medium+ reasoning_effort turns it on; vLLM's qwen3 reasoning
// parser then keeps the chain of thought in `reasoning_content`, out of `content`.
const thinkingEfforts = new Set(["medium", "high", "xhigh"]);

export type UpstreamOptions = {
  /**
   * vLLM-only request fields (chat_template_kwargs). On by default; off for OpenAI-compatible
   * services that are not vLLM, such as Amazon Bedrock, which may reject unknown fields.
   */
  vllmExtras?: boolean;
  /**
   * Answer `stream: true` with one non-streaming upstream call replayed as OpenAI SSE chunks
   * (content, tool calls, finish_reason, then a usage-only chunk). For services whose native stream
   * the gateway cannot read reliably, such as Amazon Bedrock bedrock-mantle: billing then always
   * comes from the provider's own usage. The client sees the answer at once instead of token by token.
   */
  emulateStream?: boolean;
};

export class UpstreamHttp implements LlmProvider {
  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly timeoutMs = 180_000,
    private readonly options: UpstreamOptions = {},
  ) {}

  async complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
    if (request.stream && this.options.emulateStream) {
      const response = await this.send({ ...request, stream: false, stream_options: undefined }, upstreamModel, maxTokens, signal);
      if (!response.ok) return response;
      const headersAt = performance.now();
      try {
        return replayAsStream(await response.json() as Record<string, unknown>, upstreamModel, headersAt);
      } catch (error) {
        markInferenceFailure(error, { headersAt, status: response.status });
        throw error;
      }
    }
    return this.send(request, upstreamModel, maxTokens, signal);
  }

  private send(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
    const {
      max_completion_tokens: _maxCompletion, max_tokens: _maxTokens, stream_options: _options,
      reasoning_effort: effort, prompt_cache_key: _cacheKey, ...forward
    } = request;
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return fetch(this.url.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + this.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...forward,
        model: upstreamModel,
        max_tokens: maxTokens,
        ...(request.stream ? { stream_options: { include_usage: true } } : {}),
        ...(this.options.vllmExtras === false ? {} : {
          chat_template_kwargs: { enable_thinking: thinkingEfforts.has(effort ?? "") },
        }),
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }

  async warmup(timeoutMs = 5_000): Promise<boolean> {
    try {
      const response = await fetch(this.url.replace(/\/$/, "") + "/models", {
        method: "GET",
        redirect: "error",
        headers: { Authorization: "Bearer " + this.key },
        signal: AbortSignal.timeout(timeoutMs),
      });
      await response.body?.cancel().catch(() => undefined);
      return response.ok;
    } catch {
      return false;
    }
  }
}

type ReplyChoice = { index?: number; message?: Record<string, unknown>; finish_reason?: string | null };

/** One chat.completion replayed as the chat.completion.chunk frames a native stream would have sent. */
export function replayAsStream(reply: Record<string, unknown>, upstreamModel: string, replayHeadersAt = performance.now()): Response {
  const base = {
    id: typeof reply.id === "string" ? reply.id : "chatcmpl-replay",
    object: "chat.completion.chunk",
    created: typeof reply.created === "number" ? reply.created : Math.floor(Date.now() / 1000),
    model: typeof reply.model === "string" ? reply.model : upstreamModel,
  };
  const choices = Array.isArray(reply.choices) ? reply.choices as ReplyChoice[] : [];
  const frames: unknown[] = [];
  for (const [position, choice] of choices.entries()) {
    const index = choice.index ?? position;
    const { role: _role, tool_calls: calls, ...message } = choice.message ?? {};
    const delta: Record<string, unknown> = { role: "assistant" };
    for (const [key, value] of Object.entries(message)) if (value !== null && value !== undefined) delta[key] = value;
    if (Array.isArray(calls) && calls.length) {
      delta.tool_calls = calls.map((call: Record<string, unknown>, i: number) => ({ index: i, ...call }));
    }
    frames.push({ ...base, choices: [{ index, delta, finish_reason: null }] });
    frames.push({ ...base, choices: [{ index, delta: {}, finish_reason: choice.finish_reason ?? "stop" }] });
  }
  if (reply.usage) frames.push({ ...base, choices: [], usage: reply.usage });
  const text = frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("") + "data: [DONE]\n\n";
  return markInferenceResponse(
    new Response(text, { status: 200, headers: { "Content-Type": "text/event-stream; charset=utf-8" } }),
    { replayHeadersAt },
  );
}

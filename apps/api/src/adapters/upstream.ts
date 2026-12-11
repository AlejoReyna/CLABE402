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
};

export class UpstreamHttp implements LlmProvider {
  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly timeoutMs = 180_000,
    private readonly options: UpstreamOptions = {},
  ) {}

  complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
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

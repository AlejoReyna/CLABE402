import type { ChatRequest, LlmProvider } from "../ports/services.js";

export class UpstreamHttp implements LlmProvider {
  constructor(
    private readonly url: string,
    private readonly key: string,
    private readonly timeoutMs = 180_000,
  ) {}

  complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
    const {
      max_completion_tokens: _maxCompletion, max_tokens: _maxTokens, stream_options: _options,
      reasoning_effort: effort, ...forward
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
        ...(effort ? { reasoning_effort: effort } : {}),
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

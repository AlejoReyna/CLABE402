import type { ChatRequest, LlmProvider } from "../ports/services.js";

export class UpstreamHttp implements LlmProvider {
  constructor(private readonly url: string, private readonly key: string) {}

  complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
    const {
      max_completion_tokens: _maxCompletion, max_tokens: _maxTokens, stream_options: _options,
      reasoning_effort: effort, ...forward
    } = request;
    const timeout = AbortSignal.timeout(90_000);
    return fetch(this.url.replace(/\/$/, "") + "/chat/completions", {
      method: "POST",
      redirect: "error",
      headers: { Authorization: "Bearer " + this.key, "Content-Type": "application/json" },
      body: JSON.stringify({
        ...forward,
        model: upstreamModel,
        max_tokens: maxTokens,
        ...(request.stream ? { stream_options: { include_usage: true } } : {}),
        ...(upstreamModel === "kimi-k2.6" ? {
          thinking: { type: effort && effort !== "none" ? "enabled" : "disabled" },
        } : effort ? { reasoning_effort: effort } : {}),
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  }
}

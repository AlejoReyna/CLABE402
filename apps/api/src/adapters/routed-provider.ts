import type { ChatRequest, LlmProvider } from "../ports/services.js";

/**
 * Sends each request to the client of its model. The catalog's primary model runs on the
 * dedicated GPU (vLLM behind WakingProvider); a secondary model can live on another
 * OpenAI-compatible service (Amazon Bedrock) with its own URL and key. Models without an
 * entry use the default provider, so a single-upstream deployment behaves as before.
 */
export class RoutedProvider implements LlmProvider {
  constructor(
    private readonly fallback: LlmProvider,
    private readonly byUpstreamModel: ReadonlyMap<string, LlmProvider>,
  ) {}

  complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
    return (this.byUpstreamModel.get(upstreamModel) ?? this.fallback).complete(request, upstreamModel, maxTokens, signal);
  }
}

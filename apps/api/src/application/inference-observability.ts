import { readSse } from "@refillmx/shared";
import type { Usage } from "@refillmx/shared";

export type Outcome = "ok" | "provider_error" | "gpu_warming" | "timeout" | "network_error"
  | "cancelled" | "interrupted" | "invalid_response" | "processing_error" | "uninspected";
type Protocol = "chat" | "responses" | "messages";
type Fallback = "provider_rejected" | "gpu_warming" | "provider_unavailable";
type StreamMode = "none" | "native" | "emulated";
type Inspection = "valid" | "invalid" | "incomplete" | "uninspected_limit" | "not_applicable";
type Transport = "no_headers" | "headers_only" | "body_started" | "eof" | "terminal_frame" | "aborted" | "body_error";
type UsageSource = "provider" | "estimated" | "aggregate" | "synthetic";
type Dimensions = {
  model_id: string;
  upstream_model_id: string;
  provider: string | null;
  gpu: string | null;
  region: string | null;
  round: number;
  attempt: number;
  fallback_reason: Fallback | null;
  upstream_stream_requested: boolean;
};

export type InferenceAttempt = Dimensions & {
  request_id: string;
  ordinal: number;
  started_at: string;
  outcome: Outcome;
  transport: Transport;
  gateway_outcome: "accepted" | "rejected" | "failed" | "cancelled";
  inspection: Inspection;
  stream_mode: StreamMode;
  http_status: number | null;
  headers_ms: number | null;
  first_output_ms: number | null;
  first_text_ms: number | null;
  last_output_ms: number | null;
  duration_ms: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  cached_input_tokens: number | null;
  tool_output: boolean;
  gpu_start_dispatched: boolean;
};

export type InferenceRequest = {
  request_id: string;
  started_at: string;
  protocol: Protocol;
  requested_model_id: string;
  stream_requested: boolean;
  stream_effective: boolean;
  workload: "image" | "tool_history" | "tools_declared" | "text";
  model_id: string | null;
  final_ordinal: number | null;
  attempts_started: number;
  rounds: number;
  tools_executed: number;
  tool_output: boolean;
  outcome: Outcome | "rejected";
  http_status: number;
  duration_ms: number;
  billing_usage_source: UsageSource | null;
};

export interface InferenceMetrics {
  record(attempt: InferenceAttempt): void;
  recordRequest?(request: InferenceRequest): void;
}

// Reuse parsed values from the gateway. Large frames can still be consumed by the
// gateway, but telemetry skips optional output inspection above this limit.
const inspectionLimit = 256 * 1024;
const attempts = new WeakMap<ReadableStream<Uint8Array>, Attempt>();
const responseAttempts = new WeakMap<Response, Attempt>();
type ResponseMetadata = { replayHeadersAt?: number; warming?: boolean; startDispatched?: boolean };
const metadata = new WeakMap<Response, ResponseMetadata>();
const failures = new WeakMap<object, { headersAt?: number; status?: number; startDispatched?: boolean }>();

export function markInferenceResponse(response: Response, value: ResponseMetadata) {
  metadata.set(response, { ...metadata.get(response), ...value });
  return response;
}

export function markInferenceFailure(error: unknown, value: NonNullable<ReturnType<typeof failures.get>>) {
  if (error && typeof error === "object") failures.set(error, { ...failures.get(error), ...value });
}

export function isWarmingResponse(response: Response) {
  return metadata.get(response)?.warming === true;
}

export function inferenceFailure(error: unknown, signal: AbortSignal | undefined, fallback: Outcome): Outcome {
  const reason = signal?.aborted ? signal.reason : error;
  if (reason instanceof Error && reason.name === "TimeoutError") return "timeout";
  if (signal?.aborted || (error instanceof Error && error.name === "AbortError")) return "cancelled";
  return fallback;
}

function token(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 2147483647 ? value : null;
}

function safely(write: () => void) {
  try { write(); } catch { /* A failing telemetry sink cannot fail inference. */ }
}

export class InferenceTrace {
  private readonly started_at = new Date().toISOString();
  private readonly start = performance.now();
  private readonly active = new Set<Attempt>();
  private ordinal = 0;
  private rounds = 0;
  private model_id: string | null = null;
  private finished = false;
  lastOutcome?: Outcome;
  toolOutput = false;
  toolsExecuted = 0;
  aggregated = false;
  streamEffective = false;

  get hasAttempts() { return this.ordinal > 0; }
  billingSource: UsageSource | null = null;

  constructor(
    private readonly metrics: InferenceMetrics,
    private readonly request_id: string,
    private readonly protocol: Protocol,
    private readonly requested_model_id: string,
    private readonly stream_requested: boolean,
    private readonly workload: InferenceRequest["workload"],
  ) {}

  async complete(dimensions: Dimensions, complete: () => Promise<Response>, signal?: AbortSignal) {
    const ordinal = ++this.ordinal;
    this.rounds = Math.max(this.rounds, dimensions.round);
    this.model_id = dimensions.model_id;
    this.lastOutcome = undefined;
    const attempt = new Attempt((result) => {
      this.active.delete(attempt);
      if (ordinal === this.ordinal) this.lastOutcome = result.outcome;
      this.toolOutput ||= result.tool_output;
      safely(() => this.metrics.record(result));
    }, this.request_id, ordinal, dimensions, signal);
    this.active.add(attempt);
    if (signal?.aborted) attempt.stop(inferenceFailure(undefined, signal, "cancelled"));
    try {
      const response = await complete();
      attempt.headers(response);
      return response;
    } catch (error) {
      attempt.providerFailure(error);
      throw error;
    }
  }

  finish(http_status: number, outcome: InferenceRequest["outcome"]) {
    if (this.finished) return;
    this.finished = true;
    for (const attempt of this.active) attempt.stop(outcome === "cancelled" ? outcome : "processing_error");
    safely(() => this.metrics.recordRequest?.({
      request_id: this.request_id, started_at: this.started_at, protocol: this.protocol,
      requested_model_id: this.requested_model_id, stream_requested: this.stream_requested,
      stream_effective: this.streamEffective, workload: this.workload,
      model_id: this.model_id, final_ordinal: this.ordinal || null, attempts_started: this.ordinal, rounds: this.rounds,
      tools_executed: this.toolsExecuted, tool_output: this.toolOutput, outcome, http_status,
      duration_ms: Math.round(performance.now() - this.start), billing_usage_source: this.billingSource,
    }));
  }
}

class Attempt {
  private readonly start = performance.now();
  private readonly startedAt = new Date().toISOString();
  private finished = false;
  private response?: Response;
  private status: number | null = null;
  private readonly abort = () => this.stop(inferenceFailure(undefined, this.signal, "cancelled"));
  private headersMs: number | null = null;
  private transport: Transport = "no_headers";
  private inspection: Inspection = "not_applicable";
  private mode: StreamMode = "none";
  private useful = false;
  private firstOutput: number | null = null;
  private firstText: number | null = null;
  private lastOutput: number | null = null;
  private sawFinish = false;
  private partialFrame = false;
  private tools = false;
  private prompt: number | null = null;
  private completion: number | null = null;
  private cache: number | null = null;
  private startDispatched = false;

  constructor(
    private readonly record: (result: InferenceAttempt) => void,
    private readonly requestId: string,
    private readonly ordinal: number,
    private readonly dimensions: Dimensions,
    private readonly signal?: AbortSignal,
  ) {
    signal?.addEventListener("abort", this.abort, { once: true });
  }

  private elapsed(at = performance.now()) {
    return Math.max(0, Math.round(at - this.start));
  }

  headers(response: Response) {
    const meta = metadata.get(response);
    if (this.finished) return;
    this.response = response;
    this.status = response.status;
    this.headersMs = this.elapsed(meta?.replayHeadersAt);
    this.transport = "headers_only";
    this.startDispatched = meta?.startDispatched ?? false;
    this.mode = meta?.replayHeadersAt !== undefined ? "emulated"
      : response.headers.get("content-type")?.includes("text/event-stream") ? "native" : "none";
    responseAttempts.set(response, this);
    if (response.body) attempts.set(response.body, this);
    if (!response.ok) this.finish(meta?.warming ? "gpu_warming" : "provider_error");
    else if (this.signal?.aborted) this.abort();
  }

  finish(outcome: Outcome, gateway: InferenceAttempt["gateway_outcome"] =
    outcome === "ok" ? "accepted" : outcome === "invalid_response" ? "rejected" : outcome === "cancelled" ? "cancelled" : "failed") {
    if (this.finished) return;
    this.finished = true;
    this.signal?.removeEventListener("abort", this.abort);
    if (outcome === "invalid_response" && this.inspection !== "valid") this.inspection = "invalid";
    if (outcome === "interrupted" || ((outcome === "cancelled" || outcome === "timeout") && this.status !== null)) {
      this.inspection = "incomplete";
    }
    this.record({
      ...this.dimensions, request_id: this.requestId, ordinal: this.ordinal, started_at: this.startedAt,
      outcome, gateway_outcome: gateway, transport: this.transport, inspection: this.inspection, stream_mode: this.mode,
      http_status: this.status, headers_ms: this.headersMs,
      first_output_ms: this.firstOutput, first_text_ms: this.firstText, last_output_ms: this.lastOutput, duration_ms: this.elapsed(),
      prompt_tokens: this.prompt, completion_tokens: this.completion, cached_input_tokens: this.cache,
      tool_output: this.tools, gpu_start_dispatched: this.startDispatched,
    });
  }

  stop(outcome: Outcome) {
    if (this.finished) return;
    if (outcome === "cancelled" || outcome === "timeout") this.transport = "aborted";
    this.finish(outcome);
    // Only the explicit format rejection cancels an unread body. Request abort
    // already propagates through the provider signal and the original reader.
  }

  usage(usage: Usage | undefined) {
    if (!usage) return;
    this.prompt = token(usage.prompt_tokens);
    this.completion = token(usage.completion_tokens);
    const details = usage.prompt_tokens_details;
    const cached = token(details && typeof details === "object" && "cached_tokens" in details ? details.cached_tokens : null);
    this.cache = cached !== null && this.prompt !== null && cached <= this.prompt ? cached : null;
    this.useful = true;
  }

  json(value: { choices?: unknown; usage?: Usage } | undefined, outcome: Outcome) {
    this.transport = "eof";
    this.usage(value?.usage);
    this.inspectChoices(value?.choices, "message");
    this.inspection = value && Array.isArray(value.choices) ? "valid" : "invalid";
    this.finish(outcome);
  }

  private inspectChoices(choices: unknown, field: "message" | "delta") {
    if (!Array.isArray(choices)) return;
    for (const choice of choices) {
      const output = choice?.[field];
      const visible = typeof output?.content === "string" && output.content.length > 0;
      const tool = Array.isArray(output?.tool_calls) && output.tool_calls.length > 0;
      this.tools ||= tool;
      const useful = visible || tool || (typeof output?.reasoning_content === "string" && output.reasoning_content.length > 0)
        || (typeof output?.refusal === "string" && output.refusal.length > 0);
      this.useful ||= useful;
      if (this.mode === "native") {
        if (useful) {
          this.lastOutput = this.elapsed();
          this.firstOutput ??= this.lastOutput;
        }
        if (visible) this.firstText ??= this.elapsed();
      }
      this.sawFinish ||= typeof choice?.finish_reason === "string" && !!choice.finish_reason;
    }
  }

  onRead() {
    this.transport = "body_started";
  }

  onEof(partialFrame: boolean) {
    this.transport = "eof";
    this.partialFrame = partialFrame;
  }

  onReadError(error: unknown) {
    this.bodyError(error);
  }

  onFrameLimit() {
    this.inspection = "uninspected_limit";
    this.finish("uninspected", "rejected");
  }

  frame(size: number, chunk: { choices?: unknown; usage?: Usage }) {
    this.usage(chunk.usage);
    if (size > inspectionLimit) {
      this.inspection = "uninspected_limit";
      return;
    }
    this.inspectChoices(chunk.choices, "delta");
  }

  end(terminal: boolean, accepted: boolean) {
    this.transport = terminal ? "terminal_frame" : "eof";
    const gateway = accepted ? "accepted" : "failed";
    if (!terminal && (!this.sawFinish || this.partialFrame)) return this.finish("interrupted", gateway);
    if (!this.useful && this.inspection !== "uninspected_limit") return this.finish("invalid_response", gateway);
    if (this.inspection !== "uninspected_limit") this.inspection = "valid";
    this.finish(accepted ? this.inspection === "valid" ? "ok" : "uninspected" : "interrupted", gateway);
  }

  providerFailure(error: unknown) {
    const meta = error && typeof error === "object" ? failures.get(error) : undefined;
    this.startDispatched = meta?.startDispatched ?? false;
    if (meta?.headersAt !== undefined) {
      this.headersMs = this.elapsed(meta.headersAt);
      this.status = meta.status ?? null;
      this.transport = error instanceof SyntaxError ? "eof" : "body_error";
      this.finish(inferenceFailure(error, this.signal, error instanceof SyntaxError ? "invalid_response" : "processing_error"));
      return;
    }
    const network = error instanceof Error && (error.name === "NetworkError" ||
      /ECONNRESET|ECONNREFUSED|EPIPE|fetch failed|socket hang up/i.test(error.message));
    this.finish(inferenceFailure(error, this.signal, network ? "network_error" : "processing_error"));
  }

  bodyError(error: unknown) {
    this.transport = "body_error";
    this.finish(inferenceFailure(error, this.signal, "interrupted"));
  }
}

export function inferenceAttempt(response: Response) {
  return responseAttempts.get(response);
}

export function rejectInferenceFormat(response: Response) {
  const attempt = inferenceAttempt(response);
  if (attempt) {
    attempt.finish("invalid_response");
    void response.body?.cancel().catch(() => undefined);
  }
}

export function inferenceFrames(body: ReadableStream<Uint8Array>) {
  return readSse(body, attempts.get(body));
}

export function streamAttempt(body: ReadableStream<Uint8Array>) {
  return attempts.get(body);
}

import { randomUUID } from "node:crypto";
import { readSse, usageSchema } from "@refillmx/shared";
import type { Charge, Usage } from "@refillmx/shared";
import { z } from "zod";
import { modelOutputLimit, outputBudget } from "../domain/chat.js";
import { money, quote, webToolUnitMxn } from "../domain/money.js";
import {
  buildResponseObject, newResponseId,
  type ResponseFunctionCallItem, type ResponseMessageItem, type ResponseOutputItem,
} from "../domain/responses.js";
import {
  nativeSearchBlocks, newMessageId, newServerToolId, searchResultsText, stopReason, toolInput, type NativeSearchBlock,
} from "../domain/messages.js";
import type { catalog } from "../domain/catalog.js";
import { withRuntimeContext, type RuntimeContext } from "../domain/identity.js";
import { signalsKnowledgeGap } from "../domain/knowledge-gap.js";
import {
  WEB_TOOL_LIMIT_NOTICE, executeServerToolDetailed, isFreeServerToolName, isServerToolName, isWebToolName,
  serverToolCallKey, type ServerToolExecution, type ServerToolSource,
} from "../domain/web-tools.js";
import { redactSecrets } from "../domain/secrets.js";
import type { ChatRequest, LlmProvider, UsageLedger, WebSearchProvider } from "../ports/services.js";

type Model = ReturnType<typeof catalog>[number];

export function apiError(status: number, code: string, message: string, extras: object = {}) {
  const type = status >= 500 ? "server_error" : status === 402 ? "insufficient_quota" :
    status === 429 ? "rate_limit_error" : "invalid_request_error";
  return Response.json({ error: { message, type, code, param: null, ...extras } }, { status });
}

function timeout(error: unknown) {
  return error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
}

const providerReply = z.object({ usage: usageSchema, choices: z.array(z.unknown()) }).passthrough();
const providerChoice = z.object({
  message: z.object({
    content: z.string().nullish(),
    tool_calls: z.array(z.object({
      id: z.string(),
      function: z.object({ name: z.string(), arguments: z.string() }),
    })).nullish(),
  }).passthrough(),
}).passthrough();
// Lenient on purpose: OpenAI-compatible services differ (Bedrock bedrock-mantle, vLLM). A chunk with no
// choices, a null model or a usage block in another shape is still read; a usage that does not parse is
// ignored here and the settlement falls back to the delivered-characters estimate.
const streamChunk = z.object({
  model: z.string().nullish(),
  usage: z.unknown().optional(),
  choices: z.array(z.unknown()).nullish(),
}).passthrough().transform((chunk) => {
  const usage = usageSchema.safeParse(chunk.usage);
  return { ...chunk, choices: chunk.choices ?? [], usage: usage.success ? usage.data : undefined };
});
const streamChoice = z.object({
  delta: z.object({
    content: z.string().nullish(),
    reasoning_content: z.string().nullish(),
    refusal: z.string().nullish(),
    tool_calls: z.array(z.object({
      index: z.number().int().nonnegative().optional(),
      id: z.string().optional(),
      function: z.object({
        name: z.string().nullish(),
        arguments: z.string().nullish(),
      }).nullish(),
    })).nullish(),
  }),
});

export type HarnessOptions = {
  /** Max web tool executions per request across all rounds (default 5). */
  webSearchMaxPerRequest?: number;
  /** Resumable-stream memory caps (F4): records kept and bytes stored per response. */
  resumableMaxRecords?: number;
  resumableMaxBytes?: number;
  /** Price per executed web call in USD micros (default 0.008 USD = 8000). */
  webToolPriceUsdMicros?: bigint;
  /** Injectable delay for upstream retries (tests pass an instant sleep). */
  sleep?: (ms: number) => Promise<void>;
};

export type ToolStartEvent = {
  /** Per-request sequence that pairs this start with its tool_end. */
  id: number;
  name: string;
  query?: string;
  url?: string;
  domain?: string;
  /** calculate only: the expression being evaluated. */
  expression?: string;
};

/** Outcome of one real execution, for the chat's activity timeline. No tool output is sent. */
export type ToolEndEvent = {
  id: number;
  name: string;
  ok: boolean;
  /** Sources this execution contributed (search results or the fetched page). */
  results: number;
  /** False when the answer came from the search cache instead of the provider. */
  live: boolean;
  ms: number;
};

/** Per-request state accumulated by the server tool loop: billing counts, sources, native executions. */
export type LoopState = {
  /** Executions that actually hit Tavily (cache hits / duplicates excluded). Billed in T4. */
  webChargedCalls: number;
  /** Web tool executions attempted against the provider (counts toward the per-request cap). */
  webExecutedCalls: number;
  /** Characters produced by completed tool rounds (tool args + results): G1 cancel estimate. */
  producedChars: number;
  sources: ServerToolSource[];
  executions: Array<ServerToolExecution & { name: string }>;
  dedup: Map<string, ServerToolExecution>;
  /** Effective cap for this request (min of harness max and Anthropic max_uses when present). */
  webMaxPerRequest: number;
  /** Live-progress hook (X-Clabe402-Events): fired before each real execution. */
  onToolStart?: (event: ToolStartEvent) => void;
  /** Fired after each real execution, with the same id as its tool_start. */
  onToolEnd?: (event: ToolEndEvent) => void;
  /** Ids handed to tool_start/tool_end within this request. */
  toolSeq: number;
};

/**
 * Resumable live streams (T8), in memory only: one instance (Lightsail today) holds the
 * frames of each chat response (5 min TTL, at most 200 responses, 2 MB each) so a chat that
 * disconnects can resume by frame id instead of losing the answer. The upstream is never
 * aborted just because the reader went away.
 */
export type StreamFrame = { id: number; text: string };
export type StreamRecord = {
  id: string;
  account: string;
  frames: StreamFrame[];
  bytes: number;
  seq: number;
  done: boolean;
  createdAt: number;
  /** Last frame time; the TTL counts from here, not from creation (F4). */
  lastAt: number;
  /** True once stored frames stopped at the byte cap: resuming would skip text (F4). */
  truncated?: boolean;
  subscribers: Set<ReadableStreamDefaultController<Uint8Array>>;
  /** Upstream abort for explicit user cancellation (F2): only the owner may trigger it. */
  abort?: AbortController;
  /** The user pressed Detener: producer must not settle the full usage nor be resumable. */
  cancelled?: boolean;
  /** Settle/release already decided: guarantees exactly one final billing decision. */
  finalized?: boolean;
};

export class ResumableStreams {
  private readonly map = new Map<string, StreamRecord>();
  constructor(
    private readonly ttlMs = 5 * 60_000,
    private readonly maxRecords = 50,
    private readonly maxBytes = 512 * 1024,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private prune() {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, record] of this.map) {
      if (record.lastAt < cutoff) this.map.delete(id);
    }
    while (this.map.size > this.maxRecords) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }

  create(account: string): StreamRecord {
    this.prune();
    const record: StreamRecord = {
      id: randomUUID(), account, frames: [], bytes: 0, seq: 0, done: false,
      createdAt: this.now(), lastAt: this.now(), subscribers: new Set(),
    };
    this.map.set(record.id, record);
    this.prune();
    return record;
  }

  get(id: string): StreamRecord | undefined {
    this.prune();
    return this.map.get(id);
  }

  /** Stores (until the 2 MB cap) and fan-outs one framed chunk to every live subscriber. */
  append(record: StreamRecord, chunk: string, encoder: TextEncoder): void {
    if (record.done) return;
    record.lastAt = this.now();
    const frame: StreamFrame = { id: ++record.seq, text: `id: ${record.seq}\n${chunk}` };
    const size = encoder.encode(frame.text).byteLength;
    if (record.bytes + size <= this.maxBytes) {
      record.frames.push(frame);
      record.bytes += size;
    } else {
      record.truncated = true;
    }
    for (const controller of [...record.subscribers]) {
      try {
        controller.enqueue(encoder.encode(frame.text));
      } catch {
        record.subscribers.delete(controller);
      }
    }
  }

  finish(record: StreamRecord): void {
    record.done = true;
    for (const controller of [...record.subscribers]) {
      try {
        controller.close();
      } catch { /* already closed */ }
    }
    record.subscribers.clear();
  }
}

export function newLoopState(webMaxPerRequest: number, onToolStart?: LoopState["onToolStart"]): LoopState {
  return {
    webChargedCalls: 0, webExecutedCalls: 0, producedChars: 0, sources: [], executions: [], dedup: new Map(),
    webMaxPerRequest, onToolStart, toolSeq: 0,
  };
}

type ChatOptions = {
  sessionId?: string;
  fallbackModel?: Model;
  /** True only when the request carried `X-Clabe402-Events: 1` (our chat). Enables live SSE events. */
  clabe402Events?: boolean;
  /** Chat "Buscar en la web" toggle for prefetch models (T7): stripped before the upstream. */
  clabe402Web?: boolean;
  /** Anthropic native web_search max_uses for this request, when the client declared it. */
  nativeMaxUses?: number;
  /** True when this request arrived via /v1/messages with the native web_search tool. */
  messagesNative?: boolean;
  /** Live SSE events (T5) only apply to plain chat completions; responses/messages keep their formats. */
  liveEligible?: boolean;
  /** Claude Code native-search short-circuit query (T6): search without calling the model. */
  shortcutQuery?: string;
  /** Model id offered in the 503 gpu_warming_up error, so a client can choose to answer with it now. */
  alternativeModelId?: string;
  signal?: AbortSignal;
  maxCompletionTokens?: number;
};

type ResponsesOptions = ChatOptions & {
  suggestCharge?: (account: string) => Promise<Charge | null>;
};

type ExecuteContext = {
  response: Response;
  model: Model;
  promptBudget: number;
  upstreamAbort: AbortController;
  settle: (usage: Usage) => Promise<void>;
  release: () => Promise<void>;
  loop: LoopState;
};

const sseHeaders = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

/** Last `usage` object in a synthesized SSE body (the tool loop's final usage frame). */
export function usageFromSse(text: string): Usage | undefined {
  let usage: Usage | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
    try {
      const parsed = JSON.parse(line.slice(5).trim()) as { usage?: Usage };
      if (parsed.usage && typeof parsed.usage.prompt_tokens === "number") usage = parsed.usage;
    } catch { /* keep scanning */ }
  }
  return usage;
}

/**
 * Privacy/length guard for the prefetch query (F5): code fences removed, secrets redacted,
 * whitespace collapsed and truncated to 300 chars at a word boundary. Empty means: don't search.
 */
export function prefetchQuery(text: string): string {
  const withoutCode = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/```[\s\S]*$/g, " ");
  const redacted = redactSecrets(withoutCode).replace(/\s+/g, " ").trim();
  if (redacted.length <= 300) return redacted;
  const cut = redacted.slice(0, 300);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 0 ? cut.slice(0, lastSpace) : cut).trim();
}

function mergeSearchResultsIntoContext(contextual: ChatRequest, results: string): ChatRequest {
  const note = "Resultados de búsqueda web obtenidos por el gateway antes de responder:\n" + results +
    "\nSi usas estos datos, cita las URLs de las fuentes.";
  const isSystem = (m: ChatRequest["messages"][number]) => m.role === "system" || m.role === "developer";
  const systemTexts: string[] = [];
  const rest: ChatRequest["messages"] = [];
  for (const message of contextual.messages) {
    if (!isSystem(message)) { rest.push(message); continue; }
    if (typeof message.content === "string") { if (message.content) systemTexts.push(message.content); }
    else if (Array.isArray(message.content)) {
      for (const part of message.content) if ("text" in part && part.text) systemTexts.push(part.text);
    }
  }
  const first: ChatRequest["messages"][number] = { role: "system", content: [...systemTexts, note].join("\n\n") };
  return { ...contextual, messages: [first, ...rest] };
}

/** Text of the last user message (string content or text parts), for gateway prefetch. */
export function lastUserText(input: ChatRequest): string {
  const message = [...input.messages].reverse().find((m) => m.role === "user");
  if (!message) return "";
  if (typeof message.content === "string") return message.content.trim();
  if (Array.isArray(message.content)) {
    return message.content.map((p) => ("text" in p ? p.text : "")).filter(Boolean).join("\n").trim();
  }
  return "";
}

export function safeDomain(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

function countDeltaChars(delta: z.infer<typeof streamChoice>["delta"]) {
  let chars = (delta.content?.length ?? 0) + (delta.reasoning_content?.length ?? 0);
  for (const call of delta.tool_calls ?? []) chars += call.function?.arguments?.length ?? 0;
  return chars;
}

async function settleStreamUsage(params: {
  usage?: Usage;
  deliveredOutput: boolean;
  done: boolean;
  promptBudget: number;
  streamedChars: number;
  settle: (usage: Usage) => Promise<void>;
  release: () => Promise<void>;
}) {
  let usage = params.usage;
  let settled = true;
  try {
    if (!usage && params.deliveredOutput) {
      const prompt_tokens = Math.max(1, Math.ceil(params.promptBudget / 2));
      const completion_tokens = Math.max(1, Math.ceil(params.streamedChars / 3));
      usage = { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens };
    }
    if (usage && (params.done || params.deliveredOutput)) await params.settle(usage);
    else await params.release();
  } catch {
    settled = false;
    console.error("No se pudo finalizar la reserva de streaming");
  }
  return { usage, settled };
}

/** One log line with why an upstream stream broke (a provider error frame, bad JSON, a reset). No request content. */
function logStreamInterruption(model: string, error: unknown) {
  const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error("Stream del proveedor interrumpido", redactSecrets(JSON.stringify({ model, reason: reason.slice(0, 300) })));
}

/** A provider error sent inside a 200 stream ({"error": {...}}) becomes an interruption with its own code and message. */
function upstreamStreamError(data: unknown): Error | undefined {
  if (!data || typeof data !== "object" || !("error" in data)) return undefined;
  const error = (data as { error: unknown }).error;
  const detail = error && typeof error === "object" ? error as Record<string, unknown> : { message: String(error) };
  return new Error(`El proveedor mandó un error en el stream: ${String(detail.code ?? detail.type ?? "")} ${String(detail.message ?? "")}`.trim());
}

function parseStreamChunk(data: string) {
  const parsed: unknown = JSON.parse(data);
  const failure = upstreamStreamError(parsed);
  if (failure) throw failure;
  return streamChunk.parse(parsed);
}

export class ChatGateway {
  /** In-memory resumable streams (T8/F4); single-instance only, see README. */
  readonly streams: ResumableStreams;

  constructor(
    private readonly ledger: UsageLedger,
    private readonly provider: LlmProvider,
    private readonly suggestCharge: (account: string) => Promise<Charge | null>,
    private readonly exchange: bigint,
    private readonly markup: bigint,
    private readonly minReservation = 100_000n,
    private readonly runtime: RuntimeContext = {},
    private readonly webSearch?: WebSearchProvider,
    private readonly harness: HarnessOptions = {},
  ) {
    this.streams = new ResumableStreams(
      5 * 60_000,
      harness.resumableMaxRecords ?? 50,
      harness.resumableMaxBytes ?? 512 * 1024,
    );
  }

  async run(account: string, model: Model, input: ChatRequest, options: ChatOptions = {}) {
    return this.execute(account, model, input, options, {}, async ({
      response, model: resolved, promptBudget, upstreamAbort, settle, release,
    }) => {
      if (input.stream && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        return this.stream(response.body, resolved.public.id, promptBudget, upstreamAbort, settle, release);
      }
      if (input.stream) {
        upstreamAbort.abort();
        throw new Error("Expected an upstream stream");
      }
      const body = providerReply.parse(await response.json());
      await settle(body.usage);
      return Response.json({ ...body, model: resolved.public.id });
    });
  }

  async runResponses(account: string, model: Model, input: ChatRequest, options: ResponsesOptions = {}) {
    return this.execute(account, model, input, options, {
      suggestCharge: options.suggestCharge,
      format402: (balance, required, charge) => {
        const summary = `Saldo insuficiente en Clabe402 (disponible: $${money(balance)} MXN, requerido: $${money(required)} MXN).`;
        return charge?.payment_url
          ? `${summary} Recarga con CoDi en: ${charge.payment_url}`
          : `${summary} Recarga saldo en MXN vía CoDi y vuelve a enviar la solicitud.`;
      },
    }, async ({ response, model: resolved, promptBudget, upstreamAbort, settle, release }) => {
      if (input.stream && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        return this.streamResponses(response.body, resolved.public.id, promptBudget, upstreamAbort, settle, release);
      }
      if (input.stream) {
        upstreamAbort.abort();
        throw new Error("Expected an upstream stream");
      }
      const body = providerReply.parse(await response.json());
      await settle(body.usage);
      const parsed = providerChoice.safeParse(body.choices[0]);
      const message = parsed.success ? parsed.data.message : undefined;
      const toolCalls = message?.tool_calls ?? [];
      const output: ResponseOutputItem[] = [];
      if (message?.content || toolCalls.length === 0) {
        output.push({
          id: newResponseId("msg"),
          type: "message",
          status: "completed",
          role: "assistant",
          content: [{ type: "output_text", text: message?.content ?? "", annotations: [] }],
        });
      }
      for (const tc of toolCalls) {
        output.push({
          id: newResponseId("fc"),
          type: "function_call",
          status: "completed",
          call_id: tc.id,
          name: tc.function.name,
          arguments: tc.function.arguments,
        });
      }
      return Response.json(buildResponseObject({
        id: newResponseId("resp"),
        model: resolved.public.id,
        createdAt: Math.floor(Date.now() / 1000),
        status: "completed",
        output,
        usage: body.usage,
      }));
    });
  }

  /**
   * Gateway-executed tools run only when the client declared them (or the hosted Responses
   * equivalent). Web tools additionally need Tavily configured; free tools (current_time,
   * calculate) run locally either way.
   */
  private wantsServerTools(input: ChatRequest, model?: Model): boolean {
    const names = (input.tools ?? []).map((tool) => tool.function.name).filter(isServerToolName);
    if (!names.length || input.tool_choice === "none") return false;
    if (input.tool_choice && typeof input.tool_choice === "object"
      && input.tool_choice.type === "function" && !isServerToolName(input.tool_choice.function.name)) return false;
    // Free tools always loop (they run locally); web tools loop when Tavily is configured.
    // With both declared and no Tavily, the model still gets calculated answers and an honest
    // "web unavailable" tool result for searches instead of promises it cannot keep.
    // Models with server_tools "off" never loop for web tools (free tools still run).
    if (model?.serverTools === "off") return names.some(isFreeServerToolName);
    return names.some(isFreeServerToolName) || this.wantsWebTools(input, model);
  }

  private wantsWebTools(input: ChatRequest, model?: Model): boolean {
    if (model?.serverTools === "off") return false;
    if (!this.webSearch || this.webSearch.enabled === false || this.runtime.searchEnabled === false) return false;
    const names = (input.tools ?? []).map((tool) => tool.function.name).filter(isWebToolName);
    if (!names.length || input.tool_choice === "none") return false;
    if (input.tool_choice && typeof input.tool_choice === "object"
      && input.tool_choice.type === "function" && !isServerToolName(input.tool_choice.function.name)) return false;
    return true;
  }

  /**
   * One upstream call with the runtime block injected. With server web tools, this runs the
   * tool loop (model → gateway executes web_search/web_fetch → model) non-streaming against
   * vLLM and re-emits the final answer in the shape the caller asked for (JSON or a synthesized
   * SSE stream): usage is aggregated across rounds so the existing settle bills every token once.
   * Calls to client tools are never executed here — they pass through untouched.
   */
  private effectiveWebMax(options: ChatOptions): number {
    const harnessMax = this.harness.webSearchMaxPerRequest ?? 5;
    return options.nativeMaxUses !== undefined ? Math.min(harnessMax, options.nativeMaxUses) : harnessMax;
  }

  /**
   * Executes one server tool call under the per-request rules: identical repeats return the
   * previous result without executing or charging (T3), and once the cap is reached new calls
   * get the LiteLLM-style notice instead of running. Only real executions count toward the cap
   * and are recorded for billing (T4), live events (T5) and native Messages blocks (T6).
   */
  private async executeOneTool(loop: LoopState, name: string, rawArguments: string): Promise<string> {
    const free = isFreeServerToolName(name);
    const key = serverToolCallKey(name, rawArguments);
    const previous = loop.dedup.get(key);
    if (previous) return previous.text;
    if (!free && loop.webExecutedCalls >= loop.webMaxPerRequest) return WEB_TOOL_LIMIT_NOTICE;
    if (!free) loop.webExecutedCalls++;
    let query: string | undefined;
    let url: string | undefined;
    let expression: string | undefined;
    try {
      const parsed = JSON.parse(rawArguments || "{}") as Record<string, unknown>;
      query = typeof parsed.query === "string" ? parsed.query : undefined;
      url = typeof parsed.url === "string" ? parsed.url : undefined;
      expression = typeof parsed.expression === "string" ? parsed.expression.slice(0, 200) : undefined;
    } catch { /* the executor reports malformed arguments */ }
    const id = ++loop.toolSeq;
    const startedAt = Date.now();
    loop.onToolStart?.({ id, name, query, url, domain: url ? safeDomain(url) : undefined, expression });
    const execution = await executeServerToolDetailed(this.webSearch, name, rawArguments);
    loop.onToolEnd?.({
      id, name, ok: !execution.failed, results: execution.sources.length,
      live: execution.charged, ms: Date.now() - startedAt,
    });
    loop.producedChars += execution.text.length + rawArguments.length;
    if (execution.charged) loop.webChargedCalls++;
    loop.dedup.set(key, execution);
    loop.executions.push({ ...execution, name });
    for (const source of execution.sources) {
      if (!loop.sources.some((s) => s.url === source.url)) loop.sources.push(source);
    }
    return execution.text;
  }

  /**
   * Upstream retries (T13): at most 2 retries (500 ms, then 1 s) on 502/503/504 or a
   * connection failures (reset/refused/fetch failed — never timeouts, F6) — only before the
   * first byte of the response. 4xx are never
   * retried, nor a stream that already started. The GPU-booting state is distinct: the
   * WakingProvider answers 503 with an empty body, and those are left to the warmup path.
   * The reservation is taken once in execute(), so a retry never double-books.
   */
  private async completeWithRetry(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal): Promise<Response> {
    const sleep = this.harness.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const delays = [500, 1_000];
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await this.provider.complete(request, upstreamModel, maxTokens, signal);
        const retryable = [502, 503, 504].includes(response.status) && response.body !== null;
        if (!retryable || attempt >= delays.length) return response;
        await response.body?.cancel().catch(() => undefined);
      } catch (error) {
        if (signal?.aborted) throw error;
        // F6: only connection failures retry. TimeoutError/AbortError never do — a request that
        // already waited out UPSTREAM_TIMEOUT_MS must fail fast into the usual warmingUp error.
        const retryable = error instanceof Error
          && /ECONNRESET|ECONNREFUSED|EPIPE|fetch failed|socket hang up/i.test(error.message);
        if (!retryable || attempt >= delays.length) throw error;
      }
      await sleep(delays[attempt]!);
    }
  }

  /**
   * Gateway prefetch (T7): one search before the first upstream call, prefetch models only
   * (chat toggle). Loop models rely on model tool calls or reasoning-gated implicit search.
   */
  private prefetchActive(model: Model, input: ChatRequest, options: ChatOptions): boolean {
    if (model.serverTools !== "prefetch") return false;
    if (!this.webSearch || this.webSearch.enabled === false || this.runtime.searchEnabled === false) return false;
    return (options.clabe402Web ?? input.clabe402_web) === true;
  }

  /** Runs gateway prefetch (T7/F5) for prefetch-mode models only. */
  private async applyPrefetch(contextual: ChatRequest, state: LoopState, model: Model, input: ChatRequest, options: ChatOptions): Promise<ChatRequest> {
    if (!this.prefetchActive(model, input, options)) return contextual;
    const query = prefetchQuery(lastUserText(contextual));
    if (!query) return contextual;
    const results = await this.executeOneTool(state, "web_search", JSON.stringify({ query }));
    return mergeSearchResultsIntoContext(contextual, results);
  }

  /**
   * Loop mode: after round 0, if the model stopped without web_search but its reasoning or text
   * signals a knowledge gap, run one implicit search and inject results into the system block.
   */
  private async runImplicitLoopSearchIfNeeded(
    model: Model, input: ChatRequest, options: ChatOptions,
    current: ChatRequest, state: LoopState, round: number,
    assistant: { content?: string | null; reasoning_content?: string | null },
    calls: Array<{ function: { name: string } }>,
  ): Promise<ChatRequest | null> {
    if (round !== 0) return null;
    if (model.serverTools !== "loop" || !this.wantsWebTools(input, model)) return null;
    if (calls.some((c) => isWebToolName(c.function.name))) return null;
    const text = [assistant.reasoning_content, assistant.content].filter(Boolean).join("\n");
    if (!signalsKnowledgeGap(text)) return null;
    const query = prefetchQuery(lastUserText(current));
    if (!query) return null;
    const results = await this.executeOneTool(state, "web_search", JSON.stringify({ query }));
    return mergeSearchResultsIntoContext(current, results);
  }

  /**
   * Streaming tool loop (F3/G2): every round is requested with `stream: true`. Content streams
   * live (including a preamble before tool calls), while tool-call deltas are deferred until
   * the round ends: a round asking only for server tools is executed here and its deltas never
   * reach the client; a final or mixed round replays them untouched. Usage is aggregated across
   * rounds and emitted as one final usage frame, so settlement stays exactly-once. The first
   * response is awaited before the stream opens: a failure there still surfaces as the plain
   * HTTP error (warmingUp/402/…) or, in live mode, the shared F1 error frame.
   */
  private async callUpstreamStreaming(
    model: Model, contextual: ChatRequest, input: ChatRequest, maxTokens: number, signal: AbortSignal | undefined,
    state: LoopState, options: ChatOptions,
  ): Promise<Response> {
    const encoder = new TextEncoder();
    const chunkId = "chatcmpl-clabe402-tools";
    let usageAgg: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const addUsage = (usage: Usage) => {
      const prompt_tokens = usageAgg.prompt_tokens + usage.prompt_tokens;
      const completion_tokens = usageAgg.completion_tokens + usage.completion_tokens;
      usageAgg = { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens };
    };
    let current: ChatRequest = { ...contextual, stream: true, stream_options: { include_usage: true } };
    const first = await this.completeWithRetry(current, model.upstream, maxTokens, signal);
    if (!first.ok) return first;

    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const send = (data: string) => {
          try {
            controller.enqueue(encoder.encode(data + "\n\n"));
            return true;
          } catch {
            return false;
          }
        };
        const sendFrame = (data: string) => send("data: " + data);
        const sendUsageAndDone = () => {
          sendFrame(JSON.stringify({ id: chunkId, object: "chat.completion.chunk", created: 0, model: model.upstream, choices: [], usage: usageAgg }));
          sendFrame("[DONE]");
        };
        const process = async (response: Response, round: number): Promise<void> => {
          const contentType = response.headers.get("content-type") ?? "";
          if (!contentType.includes("text/event-stream")) {
            const raw = await response.json() as Record<string, unknown>;
            const body = providerReply.parse(raw);
            addUsage(body.usage);
            const parsed = providerChoice.safeParse(body.choices[0]);
            const message = parsed.success ? parsed.data.message : undefined;
            const calls = message?.tool_calls ?? [];
            const serverCalls = calls.filter((c) => isServerToolName(c.function.name));
            const executable = model.serverTools === "off"
              ? serverCalls.filter((c) => isFreeServerToolName(c.function.name)) : serverCalls;
            if (serverCalls.length && executable.length === serverCalls.length
              && serverCalls.length === calls.length && round < 3) {
              state.producedChars += message?.content?.length ?? 0;
              const results: ChatRequest["messages"] = [];
              for (const call of executable) {
                results.push({ role: "tool", tool_call_id: call.id, content: await this.executeOneTool(state, call.function.name, call.function.arguments) });
              }
              current = {
                ...current,
                messages: [
                  ...current.messages,
                  { role: "assistant", content: message?.content ?? null, tool_calls: calls.map((c) => ({ ...c, type: "function" as const })) },
                  ...results,
                ],
              };
              const next = await this.completeWithRetry(current, model.upstream, maxTokens, signal);
              if (!next.ok) {
                await next.body?.cancel().catch(() => undefined);
                send(this.failureFrame(this.failureForStatus(model, next.status, options)));
                return;
              }
              await process(next, round + 1);
              return;
            }
            const implicitCtx = await this.runImplicitLoopSearchIfNeeded(
              model, input, options, current, state, round,
              {
                content: message?.content,
                reasoning_content: (message as { reasoning_content?: string | null } | undefined)?.reasoning_content,
              },
              calls,
            );
            if (implicitCtx) {
              current = implicitCtx;
              const next = await this.completeWithRetry(current, model.upstream, maxTokens, signal);
              if (!next.ok) {
                await next.body?.cancel().catch(() => undefined);
                send(this.failureFrame(this.failureForStatus(model, next.status, options)));
                return;
              }
              await process(next, round + 1);
              return;
            }
            const delta = message?.tool_calls?.length ? { tool_calls: message.tool_calls } : { content: message?.content ?? "" };
            const finish = (body.choices[0] as { finish_reason?: string | null } | undefined)?.finish_reason ?? null;
            sendFrame(JSON.stringify({
              id: typeof raw.id === "string" ? raw.id : chunkId, object: "chat.completion.chunk", created: 0, model: model.upstream,
              choices: [{ index: 0, delta, finish_reason: finish }],
            }));
            sendUsageAndDone();
            return;
          }

          // G2 option (a): preamble text streams live, but tool-call deltas are deferred until
          // the round ends. A round asking only for server tools is then executed here and its
          // tool deltas never reach the client; a final/mixed round replays them untouched.
          let content = "";
          let reasoning = "";
          const toolMap = new Map<number, { id: string; name: string; arguments: string }>();
          let preBuffer: string[] = [];
          let toolFrames: string[] = [];
          let contentSent = false;
          const sendPreBuffer = () => {
            for (const data of preBuffer) sendFrame(data);
            preBuffer = [];
          };
          for await (const frame of readSse(response.body!)) {
            signal?.throwIfAborted();
            if (frame.data === "[DONE]") break;
            const chunk = parseStreamChunk(frame.data);
            let forwardData = frame.data;
            if (chunk.usage) {
              addUsage(chunk.usage);
              const { usage: _held, ...rest } = chunk as Record<string, unknown>;
              forwardData = JSON.stringify(rest);
            }
            let hasContent = false;
            let hasToolDelta = false;
            // A round's closing frames (finish_reason, usage-only) are deferred with the tool
            // deltas: dropped if the gateway executes the round, replayed if it is the final one,
            // so the client sees exactly one finish_reason.
            const closing = chunk.choices.length === 0
              || chunk.choices.some((choice) => Boolean((choice as { finish_reason?: string | null }).finish_reason));
            for (const choice of chunk.choices) {
              const parsed = streamChoice.safeParse(choice);
              if (!parsed.success) continue;
              const { delta } = parsed.data;
              if (delta.content) { content += delta.content; hasContent = true; }
              if (delta.reasoning_content) reasoning += delta.reasoning_content;
              for (const tc of delta.tool_calls ?? []) {
                hasToolDelta = true;
                const index = tc.index ?? 0;
                let entry = toolMap.get(index);
                if (!entry) {
                  entry = { id: tc.id ?? "", name: "", arguments: "" };
                  toolMap.set(index, entry);
                }
                if (tc.function?.name) entry.name += tc.function.name;
                if (tc.function?.arguments) entry.arguments += tc.function.arguments;
              }
            }
            if (hasContent && hasToolDelta) {
              const raw = JSON.parse(forwardData) as { choices?: Array<Record<string, unknown>> };
              const contentVariant = { ...raw, choices: (raw.choices ?? []).map((c) => {
                const d = (c.delta ?? {}) as Record<string, unknown>;
                return { ...c, delta: { ...(d.role ? { role: d.role } : {}), ...(d.content ? { content: d.content } : {}) } };
              }) };
              const toolVariant = { ...raw, choices: (raw.choices ?? []).map((c) => {
                const d = (c.delta ?? {}) as Record<string, unknown>;
                return { ...c, delta: { tool_calls: d.tool_calls } };
              }) };
              if (!contentSent) { sendPreBuffer(); contentSent = true; }
              sendFrame(JSON.stringify(contentVariant));
              toolFrames.push(JSON.stringify(toolVariant));
            } else if (hasContent) {
              if (!contentSent) { sendPreBuffer(); contentSent = true; }
              sendFrame(forwardData);
            } else if (hasToolDelta || closing) {
              toolFrames.push(forwardData);
            } else if (contentSent) {
              sendFrame(forwardData);
            } else {
              preBuffer.push(forwardData);
            }
          }
          const calls = [...toolMap.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => ({
            id: v.id, type: "function" as const, function: { name: v.name, arguments: v.arguments },
          }));
          const serverCalls = calls.filter((c) => isServerToolName(c.function.name));
          const executable = model.serverTools === "off"
            ? serverCalls.filter((c) => isFreeServerToolName(c.function.name)) : serverCalls;
          if (serverCalls.length && executable.length === serverCalls.length
            && serverCalls.length === calls.length && round < 3) {
            const results: ChatRequest["messages"] = [];
            for (const call of executable) {
              results.push({ role: "tool", tool_call_id: call.id, content: await this.executeOneTool(state, call.function.name, call.function.arguments) });
            }
            current = {
              ...current,
              messages: [
                ...current.messages,
                { role: "assistant", content: content || null, tool_calls: calls },
                ...results,
              ],
            };
            const next = await this.completeWithRetry(current, model.upstream, maxTokens, signal);
            if (!next.ok) {
              await next.body?.cancel().catch(() => undefined);
              send(this.failureFrame(this.failureForStatus(model, next.status, options)));
              return;
            }
            await process(next, round + 1);
            return;
          }
          const implicitCtx = await this.runImplicitLoopSearchIfNeeded(
            model, input, options, current, state, round,
            { content: content || null, reasoning_content: reasoning || null },
            calls,
          );
          if (implicitCtx) {
            preBuffer = [];
            toolFrames = [];
            contentSent = false;
            current = implicitCtx;
            const next = await this.completeWithRetry(current, model.upstream, maxTokens, signal);
            if (!next.ok) {
              await next.body?.cancel().catch(() => undefined);
              send(this.failureFrame(this.failureForStatus(model, next.status, options)));
              return;
            }
            await process(next, round + 1);
            return;
          }
          // Final or passthrough round (client tools / mixed / max round): replay the deferred
          // frames untouched, preserving the non-streaming route's behaviour for client calls.
          if (!contentSent) sendPreBuffer();
          for (const data of toolFrames) sendFrame(data);
          sendUsageAndDone();
        };
        void (async () => {
          try {
            await process(first, 0);
          } catch (error) {
            if (!signal?.aborted) send(this.failureFrame(this.failureForError(model, options, error)));
          } finally {
            try {
              controller.close();
            } catch { /* already closed */ }
          }
        })();
      },
      cancel: () => { /* the combined signal aborts the upstream fetch (render owns it) */ },
    });
    return new Response(stream, { headers: sseHeaders });
  }

  private async callUpstream(model: Model, input: ChatRequest, maxTokens: number, signal?: AbortSignal,
    loop?: LoopState, options: ChatOptions = {}): Promise<Response> {
    // clabe402_web is our chat's toggle: consumed here, stripped before the upstream.
    const { clabe402_web: _webFlag, ...withoutFlag } = input;
    const searchEnabled = this.webSearch && this.webSearch.enabled !== false && model.serverTools !== "off"
      ? this.runtime.searchEnabled ?? true : false;
    let contextual = withRuntimeContext(withoutFlag, model, { ...this.runtime, ...model.runtime, searchEnabled });
    if (model.serverTools === "off" && contextual.tools?.some((t) => isWebToolName(t.function.name))) {
      const tools = contextual.tools.filter((t) => !isWebToolName(t.function.name));
      contextual = { ...contextual, ...(tools.length ? { tools } : { tools: undefined }) };
    }
    const prefetch = this.prefetchActive(model, input, options);
    if (!this.wantsServerTools(contextual, model) && !prefetch) {
      return this.completeWithRetry(contextual, model.upstream, maxTokens, signal);
    }
    const state = loop ?? newLoopState(this.effectiveWebMax(options));
    contextual = await this.applyPrefetch(contextual, state, model, input, options);
    if (input.stream) {
      return this.callUpstreamStreaming(model, contextual, input, maxTokens, signal, state, options);
    }
    const maxToolRounds = 3;
    let current: ChatRequest = { ...contextual, stream: false, stream_options: undefined };
    let usage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let final: Record<string, unknown> = {};
    for (let round = 0; round <= maxToolRounds; round++) {
      signal?.throwIfAborted();
      const response = await this.completeWithRetry(current, model.upstream, maxTokens, signal);
      if (!response.ok) return response;
      const raw = await response.json() as Record<string, unknown>;
      const body = providerReply.parse(raw);
      usage = {
        prompt_tokens: usage.prompt_tokens + body.usage.prompt_tokens,
        completion_tokens: usage.completion_tokens + body.usage.completion_tokens,
        total_tokens: usage.prompt_tokens + body.usage.prompt_tokens
          + usage.completion_tokens + body.usage.completion_tokens,
      };
      final = { ...raw, usage };
      const parsed = providerChoice.safeParse(body.choices[0]);
      const message = parsed.success ? parsed.data.message : undefined;
      const calls = message?.tool_calls ?? [];
      const serverCalls = calls.filter((call) => isServerToolName(call.function.name));
      // server_tools "off": web calls are not executed here — they pass through untouched.
      const executableCalls = model.serverTools === "off"
        ? serverCalls.filter((call) => isFreeServerToolName(call.function.name))
        : serverCalls;
      if (!serverCalls.length || executableCalls.length !== serverCalls.length || serverCalls.length !== calls.length || round === maxToolRounds) {
        const implicitCtx = await this.runImplicitLoopSearchIfNeeded(
          model, input, options, current, state, round,
          {
            content: message?.content,
            reasoning_content: (message as { reasoning_content?: string | null } | undefined)?.reasoning_content,
          },
          calls,
        );
        if (implicitCtx) {
          current = implicitCtx;
          continue;
        }
        break;
      }
      state.producedChars += message?.content?.length ?? 0;
      const results: ChatRequest["messages"] = [];
      for (const call of executableCalls) {
        results.push({
          role: "tool", tool_call_id: call.id,
          content: await this.executeOneTool(state, call.function.name, call.function.arguments),
        });
      }
      current = {
        ...current,
        messages: [
          ...current.messages,
          { role: "assistant", content: message?.content ?? null, tool_calls: calls.map((call) => ({ ...call, type: "function" as const })) },
          ...results,
        ],
      };
    }
    if (!input.stream) return Response.json(final);
    const choice = (Array.isArray(final.choices) ? final.choices[0] : undefined) as
      { message?: { content?: string | null; tool_calls?: unknown }, finish_reason?: string | null } | undefined;
    const base = {
      id: typeof final.id === "string" ? final.id : "chatcmpl-clabe402-tools",
      object: "chat.completion.chunk", created: 0, model: model.upstream,
    };
    const delta = choice?.message?.tool_calls
      ? { tool_calls: choice.message.tool_calls }
      : { content: choice?.message?.content ?? "" };
    const frames = [
      { ...base, choices: [{ index: 0, delta, finish_reason: choice?.finish_reason ?? null }] },
      { ...base, choices: [], usage },
    ];
    return new Response(
      frames.map((frame) => "data: " + JSON.stringify(frame) + "\n\n").join("") + "data: [DONE]\n\n",
      { status: 200, headers: sseHeaders },
    );
  }

  private async callWithFallbacks(
    model: Model, input: ChatRequest, maxTokens: number, signal: AbortSignal,
    loop: LoopState, options: ChatOptions, imageParts: number,
  ): Promise<{ response: Response; model: Model }> {
    let response = await this.callUpstream(model, input, maxTokens, signal, loop, options);
    if (options.fallbackModel && [403, 404, 429].includes(response.status)) {
      await response.body?.cancel().catch(() => undefined);
      signal.throwIfAborted();
      model = options.fallbackModel;
      response = await this.callUpstream(model, input, Math.min(maxTokens, modelOutputLimit(model.maxContext)), signal, loop, options);
    }
    return { response, model };
  }

  /**
   * SSE that opens immediately and narrates the tool loop (T5), then replays the final frames.
   * Every frame is stored with an incremental id (T8): if this reader disconnects, the producer
   * keeps running (the upstream is NOT aborted) and the chat resumes from /v1/chat/streams/:id.
   */
  private liveStream(
    account: string,
    model: Model, input: ChatRequest, maxTokens: number, upstreamAbort: AbortController,
    loop: LoopState, options: ChatOptions,
    settle: (usage: Usage, model?: Model) => Promise<void>, release: () => Promise<void>,
    imageParts: number, promptBudget: number,
  ): Response {
    const signal = upstreamAbort.signal;
    const encoder = new TextEncoder();
    const record = this.streams.create(account);
    record.abort = upstreamAbort;
    const send = (text: string) => this.streams.append(record, text, encoder);
    const cancelledFrame = () =>
      "data: " + JSON.stringify({ error: { message: "Respuesta detenida por el usuario.", type: "invalid_request_error", code: "cancelled", param: null } }) + "\n\n" +
      "data: [DONE]\n\n";
    // Exactly one billing decision (F2/G1): the flag flips synchronously before any await, so a
    // cancel racing the normal settlement can never double-charge or strand the reservation.
    // A cancel charges what was already produced — the provider usage if it arrived before the
    // cancel was processed, otherwise the same streamed-chars estimate the plain route uses on
    // abort (settleStreamUsage) — and only releases when nothing was produced at all.
    let streamedChars = 0;
    let usageBeforeCancel = false;
    const finalizeOnce = async (usage?: Usage, settleModel?: Model, done = true) => {
      if (record.finalized) return;
      record.finalized = true;
      const producedChars = streamedChars + loop.producedChars;
      const delivered = !!usage || producedChars > 0 || loop.webExecutedCalls > 0;
      const effectiveUsage = usage && (!record.cancelled || usageBeforeCancel) ? usage : undefined;
      await settleStreamUsage({
        usage: effectiveUsage,
        deliveredOutput: delivered,
        done,
        promptBudget,
        streamedChars: producedChars,
        settle: (u) => settle(u, settleModel),
        release,
      });
    };
    let started = false;
    let ping: ReturnType<typeof setInterval> | undefined;
    let activeController: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        activeController = controller;
        record.subscribers.add(controller);
        if (started) return;
        started = true;
        loop.onToolStart = (event) => {
          const payload = event.name === "web_fetch"
            ? { object: "clabe402.event", type: "tool_start", name: event.name, url: event.url ?? "", domain: event.domain ?? "", id: event.id }
            : event.name === "calculate"
              ? { object: "clabe402.event", type: "tool_start", name: event.name, expression: event.expression ?? "", id: event.id }
              : { object: "clabe402.event", type: "tool_start", name: event.name, query: event.query ?? "", id: event.id };
          send("data: " + JSON.stringify(payload) + "\n\n");
        };
        loop.onToolEnd = (event) => {
          send("data: " + JSON.stringify({ object: "clabe402.event", type: "tool_end", ...event }) + "\n\n");
        };
        ping = setInterval(() => send(": ping\n\n"), 10_000);
        ping.unref?.();
        void (async () => {
          try {
            const resolved = await this.callWithFallbacks(model, input, maxTokens, signal, loop, options, imageParts);
            const { response } = resolved;
            if (!response.ok) {
              await response.body?.cancel().catch(() => undefined);
              await finalizeOnce();
              send(record.cancelled
                ? cancelledFrame()
                : this.failureFrame(this.failureForStatus(resolved.model, response.status, options)));
              return;
            }
            // Forward final-round frames as they arrive (F3 live text); hold the usage frame
            // until after settlement, then sources, usage and [DONE].
            let usage: Usage | undefined;
            let usageFrame: string | undefined;
            let sawError = false;
            for await (const frame of readSse(response.body!)) {
              if (frame.data === "[DONE]") break;
              let parsed: Record<string, unknown> | undefined;
              try { parsed = JSON.parse(frame.data) as Record<string, unknown>; } catch { /* forward as-is */ }
              if (parsed && typeof parsed === "object" && "error" in parsed) {
                sawError = true;
                send("data: " + frame.data + "\n\n");
                break;
              }
              if (parsed) {
                const parsedUsage = usageSchema.safeParse(parsed.usage);
                if (parsedUsage.success) {
                  usage = parsedUsage.data;
                  if (!record.cancelled) usageBeforeCancel = true;
                  if (Array.isArray(parsed.choices) && parsed.choices.length === 0) {
                    usageFrame = frame.data; // held until settlement commits
                    continue;
                  }
                  const { usage: _held, ...rest } = parsed;
                  send("data: " + JSON.stringify(rest) + "\n\n");
                  continue;
                }
              }
              if (parsed) {
                const choices = Array.isArray(parsed.choices) ? parsed.choices as Array<{ delta?: { content?: string } }> : [];
                for (const choice of choices) streamedChars += choice.delta?.content?.length ?? 0;
              }
              send("data: " + frame.data + "\n\n");
            }
            // G1: a cancel here still charges what was produced (real usage only if it arrived
            // before the cancel was processed; otherwise the shared streamed-chars estimate).
            await finalizeOnce(usage, resolved.model);
            if (record.cancelled) { send(cancelledFrame()); return; }
            if (sawError) return; // the error frame already went out with its F1 code
            send("data: " + JSON.stringify({
              object: "clabe402.event", type: "sources", items: loop.sources,
            }) + "\n\n");
            if (usageFrame) send("data: " + usageFrame + "\n\n");
            send("data: [DONE]\n\n");
          } catch (error) {
            await finalizeOnce(undefined, undefined, false).catch(() => undefined);
            send(record.cancelled
              ? cancelledFrame()
              : this.failureFrame(this.failureForError(model, options, error)));
          } finally {
            if (ping) clearInterval(ping);
            this.streams.finish(record);
          }
        })();
      },
      cancel: () => {
        // The reader went away: unsubscribe only. The producer keeps running (T8) so the
        // chat can resume; billing still settles exactly once when the answer completes.
        if (activeController) record.subscribers.delete(activeController);
      },
    });
    return new Response(stream, { headers: { ...sseHeaders, "X-Clabe402-Stream-Id": record.id } });
  }

  /**
   * Explicit user cancellation (F2: the chat's Detener button). Owner only. Aborts the upstream
   * and marks the record so the producer releases instead of settling the full usage; if the
   * normal settlement already won the race, this is a no-op. Returns false for unknown/other-owner.
   */
  cancelStream(id: string, account: string): boolean {
    const record = this.streams.get(id);
    if (!record || record.account !== account) return false;
    if (record.finalized || record.cancelled || record.done) return true;
    record.cancelled = true;
    record.abort?.abort();
    return true;
  }

  /** Replays the frames after `after` and follows live ones. Owner only: other accounts get null. */
  resumeStream(id: string, account: string, after: number): Response | null {
    const record = this.streams.get(id);
    if (!record || record.account !== account || record.cancelled) return null;
    if (record.truncated && after < record.seq) {
      // Frames past the byte cap were never stored: resuming would silently skip text (F4).
      return Response.json({
        error: { message: "Esta respuesta superó el límite de memoria y no se puede reanudar.", type: "server_error", code: "stream_not_resumable", param: null },
      }, { status: 410 });
    }
    const encoder = new TextEncoder();
    let self: ReadableStreamDefaultController<Uint8Array> | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        self = controller;
        record.subscribers.add(controller);
        for (const frame of record.frames) {
          if (frame.id <= after) continue;
          try {
            controller.enqueue(encoder.encode(frame.text));
          } catch {
            record.subscribers.delete(controller);
            return;
          }
        }
        if (record.done) {
          record.subscribers.delete(controller);
          try {
            controller.close();
          } catch { /* already closed */ }
        }
      },
      cancel: () => {
        if (self) record.subscribers.delete(self);
      },
    });
    return new Response(stream, { headers: { ...sseHeaders, "X-Clabe402-Stream-Id": record.id } });
  }

  private async execute(
    account: string,
    model: Model,
    input: ChatRequest,
    options: ChatOptions,
    billing: {
      suggestCharge?: (account: string) => Promise<Charge | null>;
      format402?: (balance: bigint, required: bigint, charge: Charge | null) => string;
    },
    render: (context: ExecuteContext) => Promise<Response>,
  ) {
    const id = randomUUID();
    const maxTokens = outputBudget(input, modelOutputLimit(model.maxContext, options.maxCompletionTokens));
    // Image data URLs are megabytes of base64 but only ~1k prompt tokens each: size the reservation
    // on everything else and add a flat per-image allowance (settlement still bills the real usage).
    const imageParts = input.messages.reduce((n, m) =>
      n + (Array.isArray(m.content) ? m.content.filter((p) => p.type === "image_url").length : 0), 0);
    if (model.textOnly && imageParts > 0) {
      return apiError(400, "model_text_only",
        `${model.public.label} solo lee texto. Quita la imagen o usa un modelo con visión.`, { model: model.public.id });
    }
    const sized = JSON.stringify(input).replace(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]*/g, "data:,");
    const promptBudget = Buffer.byteLength(sized) * 2 + 512 + imageParts * 1024;
    const predicted = quote(model.price, promptBudget, maxTokens, this.exchange, this.markup).mxn;
    const webUnitMxn = webToolUnitMxn(this.harness.webToolPriceUsdMicros ?? 8_000n, this.exchange, this.markup);
    // Worst case for web tools: every allowed execution actually hits Tavily. Cache hits and
    // duplicates are not charged at settle, but the reservation must cover the cap up front.
    const webReserve = this.wantsWebTools(input, model) || this.prefetchActive(model, input, options)
      ? BigInt(this.effectiveWebMax(options)) * webUnitMxn : 0n;
    const required = (predicted > this.minReservation ? predicted : this.minReservation) + webReserve;
    const balance = await this.ledger.reserve(id, account, required, model.public.id);
    if (balance !== null) {
      const charge = await (billing.suggestCharge ?? this.suggestCharge)(account).catch(() => null);
      await this.ledger.emit(account, { type: "PAYMENT_REQUIRED_402", balance_mxn: money(balance), charge });
      const message = billing.format402?.(balance, required, charge)
        ?? "Recarga saldo en MXN y vuelve a enviar la solicitud.";
      return apiError(402, "payment_required", message, {
        balance_mxn: money(balance), required_mxn: money(required), charge,
      });
    }

    const upstreamAbort = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, upstreamAbort.signal]) : upstreamAbort.signal;
    const loop = newLoopState(this.effectiveWebMax(options));
    const settle = (usage: Usage, settleModel: Model = model) => {
      const price = quote(settleModel.price, usage.prompt_tokens, usage.completion_tokens, this.exchange, this.markup);
      const webPriceUsd = this.harness.webToolPriceUsdMicros ?? 8_000n;
      const webToolCostMxn = BigInt(loop.webChargedCalls) * webUnitMxn;
      return this.ledger.settle(id, account, settleModel.public.id, usage,
        price.mxn + webToolCostMxn, price.usdMicros + BigInt(loop.webChargedCalls) * webPriceUsd,
        options.sessionId,
        loop.webChargedCalls > 0
          ? { webToolCalls: loop.webChargedCalls, webToolCostMxn, webToolCostUsdMicros: BigInt(loop.webChargedCalls) * webPriceUsd }
          : undefined);
    };
    const release = () => this.ledger.release(id, account);
    // Live progress (T5): only our chat asks for it (X-Clabe402-Events: 1) on plain chat
    // completions with the server tool loop. The SSE opens now; tool_start frames, pings and
    // the sources frame are emitted while the loop runs, then the normal frames follow.
    if (options.clabe402Events && options.liveEligible && input.stream
      && (this.wantsServerTools(input, model) || this.prefetchActive(model, input, options))) {
      // Deliberately not the client signal: a disconnect must not abort the upstream (T8).
      return this.liveStream(account, model, input, maxTokens, upstreamAbort, loop, options, settle, release, imageParts, promptBudget);
    }
    // Native web_search short-circuit (T6): Claude Code asks for a search directly, no model call.
    // A synthetic zero-usage reply reaches the Messages renderer, which builds the native blocks
    // from the loop executions and settles (tokens 0 + the search itself, billed by T4 rules).
    if (options.shortcutQuery && this.webSearch && this.webSearch.enabled !== false
      && this.runtime.searchEnabled !== false) {
      try {
        await this.executeOneTool(loop, "web_search", JSON.stringify({ query: options.shortcutQuery }));
        const failed = loop.executions.some((e) => e.name === "web_search" && e.failed)
          || !loop.executions.some((e) => e.name === "web_search");
        const shortcutText = failed ? "No se pudo completar la búsqueda web." : searchResultsText(loop.executions);
        const zeroUsage: Usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
        const synthetic = input.stream
          ? new Response(
            "data: " + JSON.stringify({
              id: "chatcmpl-shortcut", object: "chat.completion.chunk", created: 0, model: model.upstream,
              choices: [{ index: 0, delta: { role: "assistant", content: shortcutText }, finish_reason: "stop" }],
            }) + "\n\n" +
            "data: " + JSON.stringify({
              id: "chatcmpl-shortcut", object: "chat.completion.chunk", created: 0, model: model.upstream,
              choices: [], usage: zeroUsage,
            }) + "\n\ndata: [DONE]\n\n",
            { status: 200, headers: sseHeaders })
          : Response.json({
            id: "chatcmpl-shortcut", object: "chat.completion", created: 0, model: model.upstream,
            choices: [{
              index: 0, finish_reason: "stop",
              message: { role: "assistant", content: shortcutText },
            }],
            usage: zeroUsage,
          });
        return await render({ response: synthetic, model, promptBudget, upstreamAbort, settle, release, loop });
      } catch (error) {
        await release();
        return this.failureResponse(this.failureForError(model, options, error));
      }
    }
    try {
      const resolved = await this.callWithFallbacks(model, input, maxTokens, signal, loop, options, imageParts);
      model = resolved.model;
      const response = resolved.response;
      if (!response.ok) {
        await response.body?.cancel();
        await release();
        return this.failureResponse(this.failureForStatus(model, response.status, options));
      }
      return await render({ response, model, promptBudget, upstreamAbort, settle, release, loop });
    } catch (error) {
      await release();
      return this.failureResponse(this.failureForError(model, options, error));
    }
  }

  /**
   * The one decision "upstream failed → which API error" (F1), shared by the plain route
   * (JSON response) and the live route (error frame): identical code and message either way.
   */
  private failureForStatus(model: Model, status: number, options: ChatOptions) {
    if ([502, 503, 504, 408].includes(status)) {
      if (model.runtime?.hosting === "managed") {
        return { status: 503, code: "upstream_unavailable", message: `${model.public.label} no respondió. Reintenta en un momento.`, extras: {} as Record<string, unknown> };
      }
      const alternative = options.alternativeModelId && options.alternativeModelId !== model.public.id
        ? options.alternativeModelId : undefined;
      return {
        status: 503, code: "gpu_warming_up",
        message: alternative
          ? `La GPU dedicada está arrancando. Reintenta en 1-3 minutos o usa el modelo ${alternative}, que responde ya.`
          : "La GPU dedicada está arrancando. Reintenta en 1-3 minutos.",
        extras: alternative ? { alternative_model: alternative } as Record<string, unknown> : {} as Record<string, unknown>,
      };
    }
    return { status: 502, code: "upstream_error", message: "El proveedor no pudo completar la solicitud.", extras: {} as Record<string, unknown> };
  }

  private failureForError(model: Model, options: ChatOptions, error: unknown) {
    return timeout(error)
      ? this.failureForStatus(model, 503, options)
      : { status: 502, code: "upstream_error", message: "El proveedor no pudo completar la solicitud.", extras: {} as Record<string, unknown> };
  }

  private failureResponse(info: ReturnType<ChatGateway["failureForStatus"]>): Response {
    return apiError(info.status, info.code, info.message, info.extras);
  }

  /** Error frame for the live SSE (F1): same code/message as the JSON route, plus [DONE]. */
  private failureFrame(info: ReturnType<ChatGateway["failureForStatus"]>): string {
    const type = info.status >= 500 ? "server_error" : info.status === 402 ? "insufficient_quota"
      : info.status === 429 ? "rate_limit_error" : "invalid_request_error";
    return "data: " + JSON.stringify({ error: { message: info.message, type, code: info.code, param: null, ...info.extras } }) + "\n\n" +
      "data: [DONE]\n\n";
  }

  /** 503 for a cold GPU. When another catalog model can answer now, the error names it. */
  private warmingUp(model: Model, alternativeModelId?: string) {
    return this.failureResponse(this.failureForStatus(model, 503, { alternativeModelId }));
  }

  private stream(body: ReadableStream<Uint8Array>, model: string, promptBudget: number, upstreamAbort: AbortController,
    settle: (usage: Usage) => Promise<void>, release: () => Promise<void>) {
    const encoder = new TextEncoder();
    let disconnected = false;
    const disconnect = () => {
      disconnected = true;
      upstreamAbort.abort();
    };
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: string) => {
          if (disconnected) return false;
          try {
            controller.enqueue(encoder.encode("data: " + payload + "\n\n"));
            return true;
          } catch {
            disconnect();
            return false;
          }
        };
        let usage: Usage | undefined;
        let usageFrame: z.infer<typeof streamChunk> | undefined;
        let lastChunk: z.infer<typeof streamChunk> | undefined;
        let streamedChars = 0;
        let deliveredOutput = false;
        let done = false;
        let finished = false;
        let interruption: unknown;
        try {
          for await (const frame of readSse(body)) {
            if (disconnected) break;
            if (frame.data === "[DONE]") {
              done = true;
              break;
            }
            const chunk = parseStreamChunk(frame.data);
            if (chunk.usage) {
              usage = chunk.usage;
              // The provider's final usage is forwarded only after the debit commits.
              if (chunk.choices.length === 0) {
                usageFrame = chunk;
                continue;
              }
            }
            if (!send(JSON.stringify({ ...chunk, usage: chunk.usage ? null : chunk.usage, model }))) break;
            lastChunk = chunk;
            for (const choice of chunk.choices) {
              if ((choice as { finish_reason?: string | null }).finish_reason) finished = true;
              const parsed = streamChoice.safeParse(choice);
              if (!parsed.success) continue;
              const { delta } = parsed.data;
              streamedChars += countDeltaChars(delta);
              if (streamedChars > 0 || delta.refusal || delta.tool_calls?.length) deliveredOutput = true;
            }
          }
          if (!done && !disconnected && finished && usage) done = true;
        } catch (error) {
          interruption = error;
          logStreamInterruption(model, error);
        }

        const settlement = await settleStreamUsage({
          usage, deliveredOutput, done, promptBudget, streamedChars, settle, release,
        });
        usage = settlement.usage;

        try {
          if (done && settlement.settled) {
            if (usage) send(JSON.stringify({
              object: "chat.completion.chunk", ...(usageFrame ?? lastChunk), model, choices: [], usage,
            }));
          } else {
            send(JSON.stringify({ error: {
              message: "No se pudo completar la respuesta.",
              type: "server_error", code: timeout(interruption) ? "upstream_timeout" : "upstream_stream_error",
            } }));
          }
          send("[DONE]");
        } finally {
          if (!disconnected) {
            try {
              controller.close();
            } catch {
              disconnect();
            }
          }
        }
      },
      cancel: disconnect,
    });
    return new Response(stream, { headers: sseHeaders });
  }

  private streamResponses(body: ReadableStream<Uint8Array>, model: string, promptBudget: number,
    upstreamAbort: AbortController, settle: (usage: Usage) => Promise<void>, release: () => Promise<void>) {
    const encoder = new TextEncoder();
    const responseId = newResponseId("resp");
    const createdAt = Math.floor(Date.now() / 1000);
    let disconnected = false;
    const disconnect = () => {
      disconnected = true;
      upstreamAbort.abort();
    };
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let seq = 0;
        const emit = (type: string, payload: Record<string, unknown>) => {
          if (disconnected) return false;
          const frame = `event: ${type}\ndata: ${JSON.stringify({ type, sequence_number: seq++, ...payload })}\n\n`;
          try {
            controller.enqueue(encoder.encode(frame));
            return true;
          } catch {
            disconnect();
            return false;
          }
        };

        const completedOutput: ResponseOutputItem[] = [];
        let nextOutputIndex = 0;
        let textItem: { id: string; outputIndex: number; text: string } | undefined;
        const toolItems = new Map<number, {
          id: string; callId: string; outputIndex: number; name: string; arguments: string;
        }>();

        const openTextItem = () => {
          if (textItem) return true;
          const id = newResponseId("msg");
          const outputIndex = nextOutputIndex++;
          textItem = { id, outputIndex, text: "" };
          return emit("response.output_item.added", {
            output_index: outputIndex,
            item: { id, type: "message", status: "in_progress", role: "assistant", content: [] },
          }) && emit("response.content_part.added", {
            item_id: id,
            output_index: outputIndex,
            content_index: 0,
            part: { type: "output_text", text: "", annotations: [] },
          });
        };

        const closeTextItem = () => {
          if (!textItem) return true;
          const current = textItem;
          textItem = undefined;
          const doneItem: ResponseMessageItem = {
            id: current.id,
            type: "message",
            status: "completed",
            role: "assistant",
            content: [{ type: "output_text", text: current.text, annotations: [] }],
          };
          completedOutput[current.outputIndex] = doneItem;
          return emit("response.output_text.done", {
            item_id: current.id, output_index: current.outputIndex, content_index: 0, text: current.text, logprobs: [],
          }) && emit("response.content_part.done", {
            item_id: current.id,
            output_index: current.outputIndex,
            content_index: 0,
            part: { type: "output_text", text: current.text, annotations: [] },
          }) && emit("response.output_item.done", {
            output_index: current.outputIndex, item: doneItem,
          });
        };

        const shell = (status: "in_progress" | "completed" | "failed",
          extra: { output?: ResponseOutputItem[]; usage?: Usage; error?: { code: string; message: string } } = {}) =>
          buildResponseObject({
            id: responseId, model, createdAt, status, output: extra.output ?? [], usage: extra.usage, error: extra.error,
          });

        let usage: Usage | undefined;
        let streamedChars = 0;
        let deliveredOutput = false;
        let done = false;
        let finished = false;
        let interruption: unknown;

        if (emit("response.created", { response: shell("in_progress") }) &&
          emit("response.in_progress", { response: shell("in_progress") })) {
          try {
            for await (const frame of readSse(body)) {
              if (disconnected) break;
              if (frame.data === "[DONE]") {
                done = true;
                break;
              }
              const chunk = parseStreamChunk(frame.data);
              if (chunk.usage) {
                usage = chunk.usage;
                if (chunk.choices.length === 0) continue;
              }
              for (const choice of chunk.choices) {
                if ((choice as { finish_reason?: string | null }).finish_reason) finished = true;
                const parsed = streamChoice.safeParse(choice);
                if (!parsed.success) continue;
                const { delta } = parsed.data;
                streamedChars += countDeltaChars(delta);
                if (streamedChars > 0 || delta.refusal || delta.tool_calls?.length) deliveredOutput = true;

                const textDelta = delta.content && delta.content.length > 0 ? delta.content
                  : (delta.refusal && delta.refusal.length > 0 ? delta.refusal : undefined);
                if (textDelta) {
                  if (!openTextItem()) break;
                  textItem!.text += textDelta;
                  if (!emit("response.output_text.delta", {
                    item_id: textItem!.id,
                    output_index: textItem!.outputIndex,
                    content_index: 0,
                    delta: textDelta,
                    logprobs: [],
                  })) break;
                }

                for (const tc of delta.tool_calls ?? []) {
                  if (!closeTextItem()) break;
                  const tcIndex = tc.index ?? 0;
                  let state = toolItems.get(tcIndex);
                  if (!state) {
                    const itemId = newResponseId("fc");
                    const callId = tc.id && tc.id.length > 0 ? tc.id : newResponseId("call");
                    const outputIndex = nextOutputIndex++;
                    const name = tc.function?.name ?? "";
                    state = { id: itemId, callId, outputIndex, name, arguments: "" };
                    toolItems.set(tcIndex, state);
                    if (!emit("response.output_item.added", {
                      output_index: outputIndex,
                      item: {
                        id: itemId, type: "function_call", status: "in_progress",
                        call_id: callId, name, arguments: "",
                      },
                    })) break;
                  } else if (tc.function?.name) {
                    state.name += tc.function.name;
                  }
                  if (tc.function?.arguments && tc.function.arguments.length > 0) {
                    state.arguments += tc.function.arguments;
                    if (!emit("response.function_call_arguments.delta", {
                      item_id: state.id, output_index: state.outputIndex, delta: tc.function.arguments,
                    })) break;
                  }
                }
              }
            }
            if (!done && !disconnected && finished && usage) done = true;
            if (done && !disconnected) {
              if (!textItem && toolItems.size === 0) openTextItem();
              closeTextItem();
              for (const state of [...toolItems.values()].sort((a, b) => a.outputIndex - b.outputIndex)) {
                if (!emit("response.function_call_arguments.done", {
                  item_id: state.id, name: state.name, output_index: state.outputIndex, arguments: state.arguments,
                })) break;
                const doneItem: ResponseFunctionCallItem = {
                  id: state.id,
                  type: "function_call",
                  status: "completed",
                  call_id: state.callId,
                  name: state.name,
                  arguments: state.arguments,
                };
                completedOutput[state.outputIndex] = doneItem;
                if (!emit("response.output_item.done", { output_index: state.outputIndex, item: doneItem })) break;
              }
            }
          } catch (error) {
            interruption = error;
            logStreamInterruption(model, error);
          }
        }

        const settlement = await settleStreamUsage({
          usage, deliveredOutput, done, promptBudget, streamedChars, settle, release,
        });

        try {
          if (done && settlement.settled) {
            emit("response.completed", {
              response: shell("completed", { output: completedOutput, usage: settlement.usage }),
            });
          } else {
            const code = timeout(interruption) ? "upstream_timeout" : "upstream_stream_error";
            emit("response.failed", {
              response: shell("failed", {
                output: completedOutput,
                error: { code, message: "No se pudo completar la respuesta." },
              }),
            });
          }
        } finally {
          if (!disconnected) {
            try {
              controller.close();
            } catch {
              disconnect();
            }
          }
        }
      },
      cancel: disconnect,
    });
    return new Response(stream, { headers: sseHeaders });
  }

  /** Anthropic Messages (Claude Code). Same reservation and billing as /responses; see domain/messages.ts. */
  async runMessages(account: string, model: Model, input: ChatRequest, options: ResponsesOptions = {}) {
    return this.execute(account, model, input, options, {
      suggestCharge: options.suggestCharge,
      format402: (balance, required, charge) => {
        const summary = `Saldo insuficiente en Clabe402 (disponible: $${money(balance)} MXN, requerido: $${money(required)} MXN).`;
        return `${summary} Recarga con: !clabe402 recargar` + (charge?.payment_url ? ` (o en ${charge.payment_url})` : "");
      },
    }, async ({ response, model: resolved, promptBudget, upstreamAbort, settle, release, loop }) => {
      // Native web_search pairs (server_tool_use + web_search_tool_result) for Anthropic clients.
      const nativeBlocks: NativeSearchBlock[] = options.messagesNative ? nativeSearchBlocks(loop.executions) : [];
      if (options.shortcutQuery && nativeBlocks.length === 0) {
        const id = newServerToolId();
        nativeBlocks.push(
          { type: "server_tool_use", id, name: "web_search", input: { query: options.shortcutQuery } },
          { type: "web_search_tool_result", tool_use_id: id, content: {
            type: "web_search_tool_result_error",
            error_code: loop.webMaxPerRequest <= 0 ? "max_uses_exceeded" : "unavailable",
          } },
        );
      }
      if (input.stream && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        return this.streamMessages(response.body, resolved.public.id, promptBudget, upstreamAbort, settle, release, nativeBlocks);
      }
      if (input.stream) {
        upstreamAbort.abort();
        throw new Error("Expected an upstream stream");
      }
      const body = providerReply.parse(await response.json());
      await settle(body.usage);
      const raw = body.choices[0] as { finish_reason?: string } | undefined;
      const parsed = providerChoice.safeParse(raw);
      const message = parsed.success ? parsed.data.message : undefined;
      const calls = message?.tool_calls ?? [];
      const content = [
        ...nativeBlocks,
        ...(message?.content || calls.length === 0 ? [{ type: "text", text: message?.content ?? "" }] : []),
        ...calls.map((call) => ({ type: "tool_use", id: call.id, name: call.function.name, input: toolInput(call.function.arguments) })),
      ];
      return Response.json({
        id: newMessageId(), type: "message", role: "assistant", model: resolved.public.id, content,
        stop_reason: stopReason(raw?.finish_reason, calls.length > 0), stop_sequence: null,
        usage: { input_tokens: body.usage.prompt_tokens, output_tokens: body.usage.completion_tokens },
      });
    });
  }

  private streamMessages(body: ReadableStream<Uint8Array>, model: string, promptBudget: number,
    upstreamAbort: AbortController, settle: (usage: Usage) => Promise<void>, release: () => Promise<void>,
    nativeBlocks: NativeSearchBlock[] = []) {
    const encoder = new TextEncoder();
    let disconnected = false;
    const disconnect = () => {
      disconnected = true;
      upstreamAbort.abort();
    };
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const emit = (type: string, payload: Record<string, unknown>) => {
          if (disconnected) return false;
          try {
            controller.enqueue(encoder.encode(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`));
            return true;
          } catch {
            disconnect();
            return false;
          }
        };
        let nextIndex = 0;
        let textIndex: number | undefined;
        // Tool arguments are buffered and sent whole at the end: a model can emit invalid JSON, and Claude Code
        // rejects a tool_use whose input does not parse.
        const tools = new Map<number, { index: number; id: string; name: string; arguments: string }>();
        const closeText = () => {
          if (textIndex === undefined) return true;
          const index = textIndex;
          textIndex = undefined;
          return emit("content_block_stop", { index });
        };
        let usage: Usage | undefined;
        let finish: string | undefined;
        let streamedChars = 0;
        let deliveredOutput = false;
        let done = false;
        let interruption: unknown;

        if (emit("message_start", { message: {
          id: newMessageId(), type: "message", role: "assistant", model, content: [],
          stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 },
        } })) {
          // Native search pairs go first, before any text/tool block from the model.
          for (const block of nativeBlocks) {
            const index = nextIndex++;
            if (block.type === "server_tool_use") {
              if (!emit("content_block_start", { index, content_block: { type: "server_tool_use", id: block.id, name: block.name, input: {} } })) break;
              if (!emit("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } })) break;
              if (!emit("content_block_stop", { index })) break;
            } else {
              if (!emit("content_block_start", { index, content_block: block })) break;
              if (!emit("content_block_stop", { index })) break;
            }
          }
          try {
            for await (const frame of readSse(body)) {
              if (disconnected) break;
              if (frame.data === "[DONE]") {
                done = true;
                break;
              }
              const chunk = parseStreamChunk(frame.data);
              if (chunk.usage) usage = chunk.usage;
              for (const choice of chunk.choices) {
                const reason = (choice as { finish_reason?: string | null }).finish_reason;
                if (reason) finish = reason;
                const parsed = streamChoice.safeParse(choice);
                if (!parsed.success) continue;
                const { delta } = parsed.data;
                streamedChars += countDeltaChars(delta);
                if (streamedChars > 0 || delta.tool_calls?.length) deliveredOutput = true;
                const text = delta.content || delta.refusal;
                if (text) {
                  if (textIndex === undefined) {
                    textIndex = nextIndex++;
                    if (!emit("content_block_start", { index: textIndex, content_block: { type: "text", text: "" } })) break;
                  }
                  if (!emit("content_block_delta", { index: textIndex, delta: { type: "text_delta", text } })) break;
                }
                for (const call of delta.tool_calls ?? []) {
                  if (!closeText()) break;
                  const key = call.index ?? 0;
                  let state = tools.get(key);
                  if (!state) {
                    state = { index: nextIndex++, id: call.id || "toolu_" + randomUUID().replaceAll("-", ""), name: "", arguments: "" };
                    tools.set(key, state);
                  }
                  if (call.function?.name) state.name += call.function.name;
                  if (call.function?.arguments) state.arguments += call.function.arguments;
                }
              }
            }
            // Bedrock Mantle cierra el stream sin "[DONE]": un cierre limpio tras finish_reason y usage cuenta como terminado.
            if (!done && !disconnected && finish && usage) done = true;
            if (done && !disconnected) {
              if (textIndex === undefined && tools.size === 0) {
                textIndex = nextIndex++;
                emit("content_block_start", { index: textIndex, content_block: { type: "text", text: "" } });
              }
              closeText();
              for (const state of [...tools.values()].sort((a, b) => a.index - b.index)) {
                if (!emit("content_block_start", { index: state.index,
                  content_block: { type: "tool_use", id: state.id, name: state.name, input: {} } })) break;
                if (!emit("content_block_delta", { index: state.index,
                  delta: { type: "input_json_delta", partial_json: JSON.stringify(toolInput(state.arguments)) } })) break;
                if (!emit("content_block_stop", { index: state.index })) break;
              }
            }
          } catch (error) {
            interruption = error;
            logStreamInterruption(model, error);
          }
        }

        const settlement = await settleStreamUsage({
          usage, deliveredOutput, done, promptBudget, streamedChars, settle, release,
        });
        try {
          if (done && settlement.settled) {
            emit("message_delta", {
              delta: { stop_reason: stopReason(finish, tools.size > 0), stop_sequence: null },
              usage: { input_tokens: settlement.usage?.prompt_tokens ?? 0, output_tokens: settlement.usage?.completion_tokens ?? 0 },
            });
            emit("message_stop", {});
          } else {
            emit("error", { error: { type: timeout(interruption) ? "overloaded_error" : "api_error",
              message: "No se pudo completar la respuesta." } });
          }
        } finally {
          if (!disconnected) {
            try {
              controller.close();
            } catch {
              disconnect();
            }
          }
        }
      },
      cancel: disconnect,
    });
    return new Response(stream, { headers: sseHeaders });
  }
}

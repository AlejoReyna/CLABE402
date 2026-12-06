import { randomUUID } from "node:crypto";
import { readSse, usageSchema } from "@refillmx/shared";
import type { Charge, Usage } from "@refillmx/shared";
import { z } from "zod";
import { money, quote } from "../domain/money.js";
import type { catalog } from "../domain/catalog.js";
import type { ChatRequest, LlmProvider, UsageLedger } from "../ports/services.js";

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
const streamChunk = z.object({
  model: z.string().optional(),
  usage: usageSchema.nullish(),
  choices: z.array(z.unknown()),
}).passthrough();
const streamChoice = z.object({
  delta: z.object({
    content: z.string().nullish(),
    reasoning_content: z.string().nullish(),
    refusal: z.string().nullish(),
    tool_calls: z.array(z.object({
      function: z.object({ arguments: z.string().nullish() }).nullish(),
    })).nullish(),
  }),
});

type ChatOptions = {
  sessionId?: string;
  fallbackModel?: Model;
  signal?: AbortSignal;
  maxCompletionTokens?: number;
};

export class ChatGateway {
  constructor(
    private readonly ledger: UsageLedger,
    private readonly provider: LlmProvider,
    private readonly suggestCharge: (account: string) => Promise<Charge | null>,
    private readonly exchange: bigint,
    private readonly markup: bigint,
    private readonly minReservation = 100_000n,
  ) {}

  async run(account: string, model: Model, input: ChatRequest, options: ChatOptions = {}) {
    const id = randomUUID();
    const maxTokens = input.max_completion_tokens ?? input.max_tokens ?? Math.min(1024, options.maxCompletionTokens ?? 1024);
    const promptBudget = Buffer.byteLength(JSON.stringify(input)) * 2 + 512;
    const predicted = quote(model.price, promptBudget, maxTokens, this.exchange, this.markup).mxn;
    const required = predicted > this.minReservation ? predicted : this.minReservation;
    const balance = await this.ledger.reserve(id, account, required, model.public.id);
    if (balance !== null) {
      const charge = await this.suggestCharge(account).catch(() => null);
      await this.ledger.emit(account, { type: "PAYMENT_REQUIRED_402", balance_mxn: money(balance), charge });
      return apiError(402, "payment_required", "Recarga saldo en MXN y vuelve a enviar la solicitud.", {
        balance_mxn: money(balance), required_mxn: money(required), charge,
      });
    }

    const upstreamAbort = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, upstreamAbort.signal]) : upstreamAbort.signal;
    const settle = (usage: Usage) => {
      const price = quote(model.price, usage.prompt_tokens, usage.completion_tokens, this.exchange, this.markup);
      return this.ledger.settle(id, account, model.public.id, usage, price.mxn, price.usdMicros, options.sessionId);
    };
    const release = () => this.ledger.release(id, account);
    try {
      let response = await this.provider.complete(input, model.upstream, maxTokens, signal);
      if (options.fallbackModel && [403, 404, 429].includes(response.status)) {
        await response.body?.cancel().catch(() => undefined);
        signal.throwIfAborted();
        model = options.fallbackModel;
        response = await this.provider.complete(input, model.upstream, maxTokens, signal);
      }
      if (!response.ok) {
        await response.body?.cancel();
        await release();
        return [502, 503, 504, 408].includes(response.status)
          ? apiError(503, "gpu_warming_up", "La GPU dedicada está arrancando. Reintenta en ~30-60 segundos.")
          : apiError(502, "upstream_error", "El proveedor no pudo completar la solicitud.");
      }
      if (input.stream && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        return this.stream(response.body, model.public.id, promptBudget, upstreamAbort, settle, release);
      }
      if (input.stream) {
        upstreamAbort.abort();
        throw new Error("Expected an upstream stream");
      }
      const body = providerReply.parse(await response.json());
      await settle(body.usage);
      return Response.json({ ...body, model: model.public.id });
    } catch (error) {
      await release();
      return timeout(error)
        ? apiError(503, "gpu_warming_up", "La GPU dedicada está arrancando. Reintenta en ~30-60 segundos.")
        : apiError(502, "upstream_error", "El proveedor no pudo completar la solicitud.");
    }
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
        let interruption: unknown;
        try {
          for await (const frame of readSse(body)) {
            if (disconnected) break;
            if (frame.data === "[DONE]") {
              done = true;
              break;
            }
            const chunk = streamChunk.parse(JSON.parse(frame.data));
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
              const parsed = streamChoice.safeParse(choice);
              if (!parsed.success) continue;
              const { content, reasoning_content, refusal, tool_calls } = parsed.data.delta;
              streamedChars += (content?.length ?? 0) + (reasoning_content?.length ?? 0);
              for (const call of tool_calls ?? []) streamedChars += call.function?.arguments?.length ?? 0;
              if (streamedChars > 0 || refusal || tool_calls?.length) deliveredOutput = true;
            }
          }
        } catch (error) {
          interruption = error;
        }

        let settled = true;
        try {
          if (!usage && deliveredOutput) {
            const prompt_tokens = Math.max(1, Math.ceil(promptBudget / 2));
            const completion_tokens = Math.max(1, Math.ceil(streamedChars / 3));
            usage = { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens };
          }
          if (usage && (done || deliveredOutput)) await settle(usage);
          else await release();
        } catch {
          settled = false;
          console.error("No se pudo finalizar la reserva de streaming");
        }

        try {
          if (done && settled) {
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
    return new Response(stream, { headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
    } });
  }
}

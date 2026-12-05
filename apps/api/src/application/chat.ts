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

export class ChatGateway {
  constructor(
    private readonly ledger: UsageLedger,
    private readonly provider: LlmProvider,
    private readonly suggestCharge: (account: string) => Promise<Charge | null>,
    private readonly exchange: bigint,
    private readonly markup: bigint,
  ) {}

  async run(account: string, model: Model, input: ChatRequest, sessionId?: string) {
    const id = randomUUID();
    const maxTokens = input.max_completion_tokens ?? input.max_tokens ?? 1024;
    const promptBudget = Buffer.byteLength(JSON.stringify(input)) * 2 + 512;
    const predicted = quote(model.price, promptBudget, maxTokens, this.exchange, this.markup).mxn;
    const required = predicted > 100_000n ? predicted : 100_000n;
    const balance = await this.ledger.reserve(id, account, required);
    if (balance !== null) {
      const charge = await this.suggestCharge(account).catch(() => null);
      await this.ledger.emit(account, { type: "PAYMENT_REQUIRED_402", balance_mxn: money(balance), charge });
      return apiError(402, "payment_required", "Recarga saldo en MXN y vuelve a enviar la solicitud.", {
        balance_mxn: money(balance), required_mxn: money(required), charge,
      });
    }

    const settle = (usage: Usage) => {
      const price = quote(model.price, usage.prompt_tokens, usage.completion_tokens, this.exchange, this.markup);
      return this.ledger.settle(id, account, model.public.id, usage, price.mxn, price.usdMicros, sessionId);
    };
    const release = () => this.ledger.release(id, account);
    try {
      const response = await this.provider.complete(input, model.upstream, maxTokens);
      if (!response.ok) {
        await response.body?.cancel();
        await release();
        return response.status === 504 || response.status === 408
          ? apiError(504, "upstream_timeout", "El proveedor no respondió a tiempo.")
          : apiError(502, "upstream_error", "El proveedor no pudo completar la solicitud.");
      }
      if (input.stream && response.body && response.headers.get("content-type")?.includes("text/event-stream")) {
        return this.stream(response.body, model.public.id, settle, release);
      }
      if (input.stream) throw new Error("Expected an upstream stream");
      const body = providerReply.parse(await response.json());
      await settle(body.usage);
      return Response.json({ ...body, model: model.public.id });
    } catch (error) {
      await release();
      return timeout(error)
        ? apiError(504, "upstream_timeout", "El proveedor no respondió a tiempo.")
        : apiError(502, "upstream_error", "El proveedor no pudo completar la solicitud.");
    }
  }

  private stream(body: ReadableStream<Uint8Array>, model: string,
    settle: (usage: Usage) => Promise<void>, release: () => Promise<void>) {
    const encoder = new TextEncoder();
    let disconnected = false;
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const send = (payload: string) => {
          if (!disconnected) controller.enqueue(encoder.encode("data: " + payload + "\n\n"));
        };
        let usage: Usage | undefined;
        let usageFrame: z.infer<typeof streamChunk> | undefined;
        let done = false;
        try {
          for await (const frame of readSse(body)) {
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
            send(JSON.stringify({ ...chunk, usage: chunk.usage ? null : chunk.usage, model }));
          }
          if (!done || !usage) throw new Error("Missing terminal provider usage");
          await settle(usage);
          send(JSON.stringify({ object: "chat.completion.chunk", ...usageFrame, model, choices: [], usage }));
          send("[DONE]");
        } catch (error) {
          await release().catch(() => console.error("No se pudo liberar la reserva"));
          send(JSON.stringify({ error: {
            message: "La respuesta se interrumpió antes de registrar el consumo.",
            type: "server_error", code: timeout(error) ? "upstream_timeout" : "upstream_stream_error",
          } }));
          send("[DONE]");
        } finally {
          if (!disconnected) controller.close();
        }
      },
      cancel() { disconnected = true; },
    });
    return new Response(stream, { headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no",
    } });
  }
}

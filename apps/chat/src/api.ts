/* Gateway client. The page only talks to the gateway (VITE_GATEWAY_URL, or same origin in dev). */
import { accountSchema, chargeSchema, usageTodaySchema } from "@refillmx/shared";
import type { Account, Charge, UsageToday } from "@refillmx/shared";
import { parseServerAccess } from "./access";
import type { ServerAccess } from "./access";
import type { StoredThread } from "./threads";

export const GATEWAY = String(import.meta.env.VITE_GATEWAY_URL ?? "").replace(/\/+$/, "");
const KEY_STORE = "rfl.k";
const VOUCHER_STORE = "rfl.voucher";

/** normal = the gateway's own AWS GPU (live status); pro = an always-on managed model (Bedrock); extra = another
 *  own GPU that starts on demand (Google Cloud Run, e.g. Gemma 4). */
export type Model = {
  id: string; tier: "normal" | "pro" | "extra"; name: string; input: number; output: number; maxOutput: number;
  /** Short spec under the name, e.g. "26B · A4B". */
  detail?: string;
  /** false = the gateway lists it for the chat but cannot serve it now: shown honestly, never sent. */
  available: boolean;
  /** The gateway's default for the chat (CHAT_DEFAULT_MODEL). */
  isDefault?: boolean;
  servedOn?: string; textOnly?: boolean;
  /** /v1/models context_length when the model exposes it (drives the context meter). */
  contextLength?: number;
  /** /v1/models server_tools: how this model reaches the web (default loop). */
  serverTools?: "loop" | "prefetch" | "off";
};
export type ApiError = Error & { status: number; code?: string };

export const account = {
  get key() { return localStorage.getItem(KEY_STORE) ?? ""; },
  set(key: string, fromVoucher = false) {
    localStorage.setItem(KEY_STORE, key);
    if (fromVoucher) localStorage.setItem(VOUCHER_STORE, key.slice(-12));
    else localStorage.removeItem(VOUCHER_STORE);
  },
  forget() {
    localStorage.removeItem(KEY_STORE);
    localStorage.removeItem(VOUCHER_STORE);
  },
};

export const endpoint = (path: string) => GATEWAY + path;

export function authHeaders(json = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (account.key) headers.Authorization = "Bearer " + account.key;
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

export async function reply(response: Response): Promise<unknown> {
  const data = await response.json().catch(() => null);
  if (!response.ok) throw apiError(response.status, data);
  return data;
}

export function apiError(status: number, data: any): ApiError {
  const error = new Error(friendly(status, data?.error?.code, data?.error?.message)) as ApiError;
  error.status = status;
  error.code = data?.error?.code;
  return error;
}

/** HTTP status equivalent for an error code that arrives inside the live SSE (F1). */
export function statusForStreamCode(code?: string): number {
  if (code === "gpu_warming_up" || code === "upstream_unavailable" || code === "upstream_timeout") return 503;
  if (code === "gpu_busy" || code === "gpu_full") return 429;
  if (code === "payment_required") return 402;
  return 502;
}

function friendly(status: number, code?: string, message?: string) {
  if (code === "gpu_busy") return "La GPU está atendiendo a mucha gente en este momento. Reintenta en un momento.";
  // The gateway's own words: they say how many people are on and when a seat should open.
  if (code === "gpu_full") return message || "Clabe402 está lleno en este momento. Intenta de nuevo en unos minutos.";
  if (status === 429) return "Vas muy rápido. Espera un momento y vuelve a intentar.";
  if (status === 401) return "No reconocimos tu cuenta en este navegador.";
  if (status >= 500 && !message) return "El servicio no respondió. Intenta en un momento.";
  if (code === "invalid_request") return "No pudimos enviar ese mensaje. Intenta con uno más corto.";
  return message || "Algo salió mal. Intenta de nuevo.";
}

async function call(path: string, init: RequestInit = {}) {
  const response = await fetch(endpoint("/v1" + path), {
    credentials: "omit",
    ...init, headers: { ...authHeaders(Boolean(init.body)), ...(init.headers as Record<string, string> | undefined) },
    referrerPolicy: "no-referrer",
  });
  return reply(response);
}

/** A public route: no key is sent, so a visitor and an old key are treated alike. */
async function publicCall(path: string) {
  const response = await fetch(endpoint("/v1" + path), { referrerPolicy: "no-referrer", credentials: "omit" });
  return reply(response);
}

/* No anonymous accounts: the chat never calls /v1/demo/session. A key comes only from a voucher, a won $0.01 CoDi
 * access on the home page, or a key the person already had. */

/** Redeems a voucher through the gateway. Sends the saved key when present so the balance can credit the same
 *  account; otherwise the gateway opens a funded account. Device cookie and promo limits are enforced server-side. */
export async function redeemVoucher(code: string) {
  const body = await call("/vouchers/redeem", {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify({ code: code.trim() }),
    credentials: "same-origin",
  }) as { api_key: string; balance_mxn: string };
  const sameKey = Boolean(account.key) && body.api_key === account.key;
  account.set(body.api_key, !sameKey);
  return body;
}

/** Sign up or sign in with an email: the gateway mails a 6-digit code (POST /v1/auth/email/request-code). */
export async function requestEmailCode(email: string) {
  return await call("/auth/email/request-code", {
    method: "POST", body: JSON.stringify({ email: email.trim() }), credentials: "same-origin",
  }) as { sent: boolean; email_masked: string; expires_in_minutes: number };
}

/** Trades the emailed code for this account's platform key (zero balance when new). It never opens the admin panel. */
export async function verifyEmailCode(email: string, code: string) {
  const body = await call("/auth/email/verify-code", {
    method: "POST", body: JSON.stringify({ email: email.trim(), code: code.trim() }), credentials: "same-origin",
  }) as { api_key: string; handle: string; balance_mxn: string; created: boolean };
  account.set(body.api_key, false);
  return body;
}

/** What the saved key may do now. Throws an ApiError with status 401 when there is no valid key (revoked or paused). */
export async function accessState(): Promise<ServerAccess> {
  const parsed = parseServerAccess(await call("/account/access"));
  if (!parsed) throw apiError(502, { error: { message: "Respuesta inesperada del servicio." } });
  return parsed;
}

/** Early-access cards still open this round (voucher, QR, push). Public; sent without a key or cookies. */
export async function earlyAccessRound() {
  return await publicCall("/early-access/status") as { codi_open: boolean; slots_taken?: Record<"voucher" | "qr" | "push", boolean> };
}

export const balance = async (): Promise<Account> => accountSchema.parse(await call("/account/balance"));
export const usageToday = async (): Promise<UsageToday> => usageTodaySchema.parse(await call("/account/usage/today"));
export const config = async () => (await publicCall("/public/config")) as { allow_test_cent: boolean; cli_npx?: boolean; email_login?: boolean };

/** A CoDi charge: QR to scan, or (with a 10-digit phone) a push request straight to the bank app. */
export async function createCharge(amount: number, phoneMx?: string): Promise<Charge> {
  const body = phoneMx ? { method: "push", amount_mxn: amount, phone_mx: phoneMx } : { method: "qr", amount_mxn: amount };
  return chargeSchema.parse(await call("/charges/codi", { method: "POST", body: JSON.stringify(body) }));
}

/** The phone for CoDi push stays in this browser only, like the CLI keeps it on the computer. */
const PHONE_STORE = "rfl.phone";
export const phone = {
  get: () => localStorage.getItem(PHONE_STORE) ?? "",
  set: (digits: string) => localStorage.setItem(PHONE_STORE, digits),
};

export type Warmup = { status: "warming" | "ready"; model: string; checked_at?: string | null; needs_balance?: boolean };
/** Probes the GPU (and turns it on when it's off). `checked_at` says how fresh `status` is. */
export const warmup = async () => await call("/warmup", { method: "POST" }) as Warmup;

export type GpuState = "off" | "starting" | "loading" | "ready" | "stuck" | "stopping" | "unknown";
export type GpuStatus = {
  state: GpuState;
  since: string | null;
  normal_seconds: number;
  reason?: "aws_capacity" | "aws_permission" | "aws_error" | "machine_not_starting" | "machine_slow" | "model_slow";
  checked_at: string;
};
/** Public GPU state (off, starting, loading the model, ready, stuck). Never turns the GPU on and needs no account. */
export async function gpuStatus(): Promise<GpuStatus> {
  const response = await fetch(endpoint("/v1/gpu/status"), { referrerPolicy: "no-referrer", credentials: "omit" });
  return await reply(response) as GpuStatus;
}

/** Gap for "guarda tu saldo con tu correo": the gateway answers 501 until magic links exist. */
export async function saveWithEmail(email: string) {
  return call("/account/email", { method: "POST", body: JSON.stringify({ email }) });
}

let modelCache: Promise<Model[]> | undefined;
/** The chat's models (GET /v1/public/chat-models): public, read from the gateway's own catalog, so loading it never
 *  asks a model server and never starts a GPU. The operator picks which ones (CHAT_VISIBLE_MODELS). */
export function models(): Promise<Model[]> {
  modelCache ??= (async () => {
    const body = await publicCall("/public/chat-models") as { data: any[] };
    return body.data.slice(0, 6).map((m): Model => m.available === false ? {
      id: String(m.id), tier: "extra", name: modelName(String(m.id)), available: false, isDefault: m.default === true,
      input: 0, output: 0, maxOutput: 0,
    } : ({
      id: m.id,
      tier: m.tier === "primary" ? "normal" : m.tier === "managed" ? "pro" : "extra",
      name: typeof m.name === "string" && m.name ? m.name : modelName(m.id),
      ...(typeof m.detail === "string" && m.detail ? { detail: m.detail } : {}),
      available: true,
      ...(m.default === true ? { isDefault: true } : {}),
      ...(m.served_on ? { servedOn: String(m.served_on) } : {}),
      ...(m.vision === false ? { textOnly: true } : {}),
      input: Number(m.pricing_mxn_per_million?.input ?? 0),
      output: Number(m.pricing_mxn_per_million?.output ?? 0),
      maxOutput: Number(m.max_output_tokens ?? 2048),
      ...(typeof m.context_length === "number" && m.context_length > 0 ? { contextLength: m.context_length } : {}),
      ...(m.server_tools === "prefetch" || m.server_tools === "off" ? { serverTools: m.server_tools } : {}),
    } satisfies Model));
  })().catch((error) => {
    modelCache = undefined;
    throw error;
  });
  return modelCache;
}

export function modelName(id: string) {
  const gemma = /gemma[-_ ]?(\d+(?:\.\d+)?)/i.exec(id)?.[1];
  if (gemma) return "Gemma " + gemma;
  const version = /qwen[-_ ]?(\d+(?:\.\d+)?)/i.exec(id)?.[1];
  if (!version) return id;
  return "Qwen" + version + (/[-_ ]next\b/i.test(id) ? " Next" : "");
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };
export type ChatMessage = { role: "system" | "user" | "assistant"; content: string | ContentPart[] };
export type StreamResult =
  | { kind: "done"; text: string; usage?: { prompt_tokens: number; completion_tokens: number }; sources: Source[] }
  | { kind: "payment"; charge: Charge | null; balance?: string };

/** A web source the gateway found while answering (T5 live events). */
export type Source = { title: string; url: string };

/** Live gateway events (only with X-Clabe402-Events: 1, which only this chat sends). */
export type Clabe402Event =
  | { object: "clabe402.event"; type: "tool_start"; id?: number; name: string; query?: string; url?: string; domain?: string; expression?: string }
  | { object: "clabe402.event"; type: "tool_end"; id: number; name: string; ok: boolean; results: number; live: boolean; ms: number }
  | { object: "clabe402.event"; type: "sources"; items: Source[] };

/** Streams a reply. A 402 is not an error here: it comes back as { kind: "payment" } with its CoDi charge.
 *  `maxTokens` is the composer's depth selector, capped at the model's real server-side maximum. */
/** Tools the gateway executes server-side (web search/fetch); the model never runs them itself. */
export const SERVER_TOOLS = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Busca en internet información actual o externa.",
      parameters: {
        type: "object",
        properties: { query: { type: "string" }, count: { type: "number" } },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "web_fetch",
      description: "Lee una URL pública HTTPS como texto plano.",
      parameters: {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "current_time",
      description: "Hora actual según el servidor (zona IANA opcional, por defecto America/Mexico_City).",
      parameters: {
        type: "object",
        properties: { timezone: { type: "string" } },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "calculate",
      description: "Calculadora aritmética segura (+ - * / % ^, paréntesis y funciones sqrt/abs/round/floor/ceil/min/max/log/ln/exp).",
      parameters: {
        type: "object",
        properties: { expression: { type: "string" } },
        required: ["expression"],
      },
    },
  },
];

/**
 * Asks the same model for a short thread title (T9). Plain non-streaming request: no tools
 * and deliberately no X-Clabe402-Events header. Billed like any other completion; callers
 * fall back silently when it fails (e.g. no balance).
 */
export async function threadTitle(model: Model, firstPrompt: string): Promise<string> {
  const response = await fetch(endpoint("/v1/chat/completions"), {
    method: "POST",
    headers: authHeaders(true),
    body: JSON.stringify({
      model: model.id,
      messages: [
        { role: "system", content: "Responde solo con un título breve en español (máximo 8 palabras) para esta conversación, sin comillas ni punto final." },
        { role: "user", content: firstPrompt.slice(0, 500) },
      ],
      stream: false,
      max_tokens: Math.min(24, model.maxOutput),
    }),
    referrerPolicy: "no-referrer", credentials: "omit",
  });
  const data = await reply(response) as { choices?: Array<{ message?: { content?: string | null } }> };
  return data.choices?.[0]?.message?.content ?? "";
}

/** Tells the gateway the user pressed Detener (F2): abort the upstream for that stream. */
/* ─── Threads saved on the account (GET/PUT/DELETE /v1/chat/threads) ──────────── */
export async function savedThreads(): Promise<StoredThread[]> {
  const data = await call("/chat/threads") as { data?: unknown };
  return Array.isArray(data?.data) ? data.data as StoredThread[] : [];
}

export async function saveThread(thread: StoredThread): Promise<void> {
  const { id, ...body } = thread;
  await call("/chat/threads/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify(body) });
}

export async function deleteSavedThread(id: string): Promise<void> {
  await call("/chat/threads/" + encodeURIComponent(id), { method: "DELETE" });
}

export async function deleteSavedThreads(): Promise<void> {
  await call("/chat/threads", { method: "DELETE" });
}

export async function cancelStream(streamId: string): Promise<void> {
  const response = await fetch(endpoint(`/v1/chat/streams/${streamId}/cancel`), {
    method: "POST",
    headers: authHeaders(),
    referrerPolicy: "no-referrer", credentials: "omit",
  });
  if (!response.ok) throw apiError(response.status, await response.json().catch(() => null));
}

export async function streamChat(model: Model, messages: ChatMessage[], onText: (text: string) => void,
  signal: AbortSignal, maxTokens = 4096, onEvent?: (event: Clabe402Event) => void,
  options: { webOn?: boolean; onStreamId?: (id: string) => void; onReasoning?: (text: string) => void } = {}): Promise<StreamResult> {
  const mode = model.serverTools ?? "loop";
  const webOn = options.webOn ?? true;
  const isWebTool = (name: string) => name === "web_search" || name === "web_fetch";
  const response = await fetch(endpoint("/v1/chat/completions"), {
    method: "POST",
    headers: { ...authHeaders(true), "X-Clabe402-Events": "1" },
    body: JSON.stringify({
      model: model.id, messages, stream: true, stream_options: { include_usage: true },
      // loop: toggle on declares the web tools. prefetch: toggle on sends clabe402_web instead.
      // off (or toggle off): only the free local tools are declared.
      tools: SERVER_TOOLS.filter((tool) => !isWebTool(tool.function.name) || (webOn && mode === "loop")),
      tool_choice: "auto",
      ...(webOn && mode === "prefetch" ? { clabe402_web: true } : {}),
      max_tokens: Math.min(maxTokens, model.maxOutput),
    }),
    signal, referrerPolicy: "no-referrer", credentials: "omit",
  });
  if (response.status === 402) {
    const body = await response.json().catch(() => ({})) as { error?: { charge?: unknown; balance_mxn?: string } };
    const parsed = chargeSchema.safeParse(body.error?.charge);
    return { kind: "payment", charge: parsed.success ? parsed.data : null, balance: body.error?.balance_mxn };
  }
  if (!response.ok || !response.body) throw apiError(response.status, await response.json().catch(() => null));
  let text = "";
  let reasoning = "";
  let usage: { prompt_tokens: number; completion_tokens: number } | undefined;
  let sources: Source[] = [];
  let sawDone = false;
  let lastId = 0;
  const streamId = response.headers.get("X-Clabe402-Stream-Id");
  if (streamId) options.onStreamId?.(streamId);
  const handleData = (data: string) => {
    if (!data) return;
    if (data === "[DONE]") { sawDone = true; return; }
    const chunk = JSON.parse(data);
    if (chunk.object === "clabe402.event") {
      if (chunk.type === "sources" && Array.isArray(chunk.items)) sources = chunk.items;
      onEvent?.(chunk as Clabe402Event);
      return;
    }
    if (chunk.error) throw apiError(statusForStreamCode(chunk.error.code), chunk);
    if (chunk.usage) usage = chunk.usage;
    // The model's own reasoning, when it sends any (reasoning_content). Never invented here.
    const thought = chunk.choices?.[0]?.delta?.reasoning_content;
    if (typeof thought === "string" && thought) {
      reasoning += thought;
      options.onReasoning?.(reasoning);
    }
    const delta = chunk.choices?.[0]?.delta?.content;
    if (delta) {
      text += delta;
      onText(text);
    }
  };
  const pump = async (body: ReadableStream<Uint8Array>) => {
    const reader = body.pipeThrough(new TextDecoderStream() as unknown as TransformStream<Uint8Array, string>).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (value) buffer += value;
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        for (const raw of frame.split("\n")) {
          if (raw.startsWith("id:")) {
            const id = Number(raw.slice(3).trim());
            if (Number.isFinite(id)) lastId = Math.max(lastId, id);
            continue;
          }
          if (!raw.startsWith("data:")) continue;
          handleData(raw.slice(5).trim());
        }
      }
      if (done) break;
    }
    // Any trailing partial frame at close (no final blank line) still counts.
    for (const raw of buffer.split("\n")) {
      if (raw.startsWith("data:")) handleData(raw.slice(5).trim());
    }
  };
  // An explicit ApiError from the gateway (e.g. gpu_warming_up, F1) is terminal: it must reach
  // the caller as-is, never be swallowed by the resume loop below. Only transport failures resume.
  const isTerminalApiError = (error: unknown) => error instanceof Error && "status" in error;
  try {
    await pump(response.body);
  } catch (error) {
    if (signal.aborted || isTerminalApiError(error)) throw error;
    // A dropped connection falls through to the resumable reconnect below (T8).
  }
  // Resumable streams (T8): if the connection dropped before [DONE], reconnect with growing
  // backoff and continue the same message from the last frame id instead of starting over.
  if (!sawDone && streamId) {
    const sleepAbortable = (ms: number) => new Promise<void>((resolve, reject) => {
      if (signal.aborted) return reject(signal.reason ?? new Error("Aborted"));
      const timer = setTimeout(() => { signal.removeEventListener("abort", onAbort); resolve(); }, ms);
      const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new Error("Aborted")); };
      signal.addEventListener("abort", onAbort, { once: true });
    });
    for (let attempt = 1; attempt <= 10 && !sawDone; attempt++) {
      await sleepAbortable(Math.min(500 * 2 ** (attempt - 1), 5_000));
      let resumed: Response;
      try {
        resumed = await fetch(endpoint(`/v1/chat/streams/${streamId}?after=${lastId}`), {
          headers: authHeaders(), signal, referrerPolicy: "no-referrer", credentials: "omit",
        });
      } catch (error) {
        if (signal.aborted) throw error;
        continue;
      }
      if (resumed.status === 404 || resumed.status === 410) break; // 410: superó el límite guardado (F4)
      if (!resumed.ok || !resumed.body) continue;
      try {
        await pump(resumed.body);
      } catch (error) {
        if (signal.aborted || isTerminalApiError(error)) throw error;
      }
    }
    if (!sawDone) throw apiError(502, { error: { message: "Se cortó la conexión y no se pudo reanudar la respuesta." } });
  }
  return { kind: "done", text, usage, sources };
}

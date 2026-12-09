import QRCode from "qrcode";
import { clients, copyText, DEFAULT_CONTEXT_TOKENS, DEFAULT_MAX_OUTPUT_TOKENS } from "../../ui/src/connect-config";
import type { ClientId } from "../../ui/src/connect-config";

/* ─── Gateway ────────────────────────────────────────────────────────────────
 * Built with VITE_GATEWAY_URL (e.g. https://gateway.example). Empty = same origin,
 * which is how `pnpm dev` works through the Vite proxy. Nothing else is called. */
const GATEWAY = String(import.meta.env.VITE_GATEWAY_URL ?? "").replace(/\/+$/, "");
const API = GATEWAY + "/v1";
const PUBLIC_BASE = (GATEWAY || location.origin) + "/v1";
const KEY_STORE = "rfl.k";
const CHAT_MAX_TOKENS = 700;
const SYSTEM_PROMPT = "Respondes en el idioma del usuario, en texto plano sin Markdown pesado, breve y preciso. " +
  "Estás detrás de una terminal web; el usuario prueba créditos gratis de un gateway de IA pagado con CoDi.";

const log = document.getElementById("log")!;
const form = document.getElementById("prompt") as HTMLFormElement;
const input = document.getElementById("input") as HTMLInputElement;
const screen = document.getElementById("screen")!;

let key = localStorage.getItem(KEY_STORE) ?? "";
let modelCache: { id: string; maxOutput: number } | undefined;
let history: { role: "user" | "assistant"; content: string }[] = [];
let busy: AbortController | undefined;
const typed: string[] = [];
let typedIndex = 0;

/* ─── Output helpers (text only: nothing from the network is parsed as HTML) ── */
type Tone = "dim" | "hot" | "warn" | "err" | "gold" | "answer" | "";

function line(text = "", tone: Tone = ""): HTMLDivElement {
  const div = document.createElement("div");
  div.className = "line" + (tone ? " " + tone : "");
  div.textContent = text;
  log.append(div);
  scroll();
  return div;
}

function block(text: string, copyable = false) {
  const pre = document.createElement("div");
  pre.className = "block";
  pre.textContent = text;
  log.append(pre);
  if (copyable) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "copy";
    button.textContent = "copiar";
    button.addEventListener("click", async () => {
      await navigator.clipboard.writeText(text).catch(() => undefined);
      button.textContent = "copiado";
      setTimeout(() => (button.textContent = "copiar"), 1500);
      input.focus();
    });
    log.append(button);
  }
  scroll();
}

function scroll() {
  window.scrollTo({ top: document.body.scrollHeight });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
let skipTyping = false;

async function typeLine(text: string, tone: Tone = "", speed = 18) {
  const div = line("", tone);
  if (reducedMotion || skipTyping) {
    div.textContent = text;
    return;
  }
  div.classList.add("cursor");
  for (const char of text) {
    if (skipTyping) break;
    div.textContent += char;
    await sleep(speed);
  }
  div.textContent = text;
  div.classList.remove("cursor");
}

const peso = (value: string) => "$" + Number(value).toFixed(2) + " MXN";
const mask = (value: string) => value.slice(0, 13) + "…" + value.slice(-4);

/* ─── Gateway calls ───────────────────────────────────────────────────────── */
type ApiError = { error?: { code?: string; message?: string; charge?: Charge | null } };
type Charge = { id: string; amount_mxn: string; status: string; qr_payload: string | null; payment_url: string | null };

async function call(path: string, init: RequestInit = {}, auth = true): Promise<{ status: number; body: any }> {
  const headers = new Headers(init.headers);
  if (auth && key) headers.set("Authorization", "Bearer " + key);
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await fetch(API + path, { ...init, headers, referrerPolicy: "no-referrer", credentials: "omit" });
  const body = await response.json().catch(() => ({}));
  return { status: response.status, body };
}

function explain(body: ApiError, fallback: string) {
  return body?.error?.message || fallback;
}

async function model() {
  if (modelCache) return modelCache;
  const { body } = await call("/models", {}, false);
  const first = body?.data?.[0];
  modelCache = { id: first?.id ?? "qwen3.6-35b-a3b", maxOutput: first?.max_output_tokens ?? DEFAULT_MAX_OUTPUT_TOKENS };
  return modelCache;
}

function needKey(): boolean {
  if (key) return true;
  line("sin llave. primero: redeem TU-CÓDIGO", "warn");
  return false;
}

/* ─── Commands ────────────────────────────────────────────────────────────── */
const HELP: [string, string][] = [
  ["redeem CÓDIGO", "canjea tu voucher. recibes saldo y una llave sk-refill"],
  ["balance", "saldo restante"],
  ['ask "pregunta"', "pregunta al modelo. o escribe sin comando y ya"],
  ["connect APP", "configuración para " + clients.filter((c) => c.id !== "env").map((c) => c.id).join(" | ")],
  ["key", "muestra tu llave (cuídala)"],
  ["reset", "olvida la conversación"],
  ["logout", "borra la llave de este navegador"],
  ["clear", "limpia la pantalla"],
  ["privacy", "qué se guarda y qué no"],
];

const commands: Record<string, (arg: string) => Promise<void> | void> = {
  help() {
    for (const [name, text] of HELP) line(name.padEnd(16) + text);
    line("hay un comando más. no está en esta lista.", "dim");
  },
  async redeem(arg) {
    const code = arg.trim();
    if (!code) return void line("uso: redeem RFL-XXXX-XXXX-XXXX", "warn");
    if (key) line("ya tienes una llave aquí. el nuevo código abre otra cuenta; la anterior queda en `key` hasta que la reemplace.", "dim");
    const wait = line("verificando…", "dim");
    const { status, body } = await call("/vouchers/redeem", { method: "POST", body: JSON.stringify({ code }) }, false);
    wait.remove();
    if (status !== 201) return void line("✗ " + explain(body, "no se pudo canjear (" + status + ")"), "err");
    key = body.api_key;
    localStorage.setItem(KEY_STORE, key);
    history = [];
    await typeLine("acceso concedido.", "hot", 30);
    line("saldo      " + peso(body.balance_mxn), "gold");
    line("usuario    " + body.handle);
    line("llave      (guárdala; es tu cuenta. no se vuelve a pedir el código)", "dim");
    block(key, true);
    line('ahora: ask "algo"  ·  connect kimi  ·  balance', "dim");
  },
  async balance() {
    if (!needKey()) return;
    const { status, body } = await call("/account/balance");
    if (status !== 200) return void line("✗ " + explain(body, "no se pudo leer el saldo"), "err");
    line("saldo  " + peso(body.balance_mxn), "gold");
    const last = body.usage_stats?.last;
    if (last) line(`última  ${last.prompt_tokens}+${last.completion_tokens} tokens · ${peso(last.cost_mxn)}`, "dim");
  },
  async ask(arg) {
    const question = arg.trim().replace(/^["“'](.*)["”']$/s, "$1");
    if (!question) return void line('uso: ask "¿qué es CoDi?"', "warn");
    await chat(question);
  },
  async connect(arg) {
    const id = arg.trim().toLowerCase();
    const alias: Record<string, ClientId> = { kimi: "kimi-code", "kimi-code": "kimi-code", opencode: "opencode",
      continue: "continue", cursor: "cursor", cline: "cline", zed: "zed", env: "env", otra: "env" };
    const client = alias[id];
    if (!client) return void line("uso: connect kimi | opencode | continue | cursor | cline | zed | env", "warn");
    if (!needKey()) return;
    const m = await model();
    const info = clients.find((c) => c.id === client)!;
    line(info.label + " → " + info.where, "hot");
    block(copyText(client, {
      baseUrl: PUBLIC_BASE, apiKey: key, model: m.id, modelLabel: m.id,
      maxOutput: m.maxOutput, context: DEFAULT_CONTEXT_TOKENS,
    }), true);
    line("contiene tu llave completa. no la pegues en público.", "dim");
  },
  key() {
    if (!needKey()) return;
    block(key, true);
  },
  reset() {
    history = [];
    line("conversación olvidada.", "dim");
  },
  logout() {
    key = "";
    history = [];
    localStorage.removeItem(KEY_STORE);
    line("llave borrada de este navegador. si no la guardaste, el saldo se queda huérfano.", "dim");
  },
  clear() {
    log.replaceChildren();
  },
  privacy() {
    line("en corto: no guardamos lo que escribes ni lo que responde el modelo. sí pasa por el proveedor del modelo.");
    const a = document.createElement("a");
    a.href = "./privacidad.html";
    a.textContent = "→ privacidad completa";
    const div = line();
    div.append(a);
  },
  async "402"(arg) {
    await payment(arg.trim() === "--real");
  },
  whoami() {
    line(key ? "alguien con " + mask(key) : "anon. por ahora.", "dim");
  },
  sudo() {
    line("no hay root aquí. solo saldo.", "dim");
  },
  exit() {
    line("no hay salida. solo saldo.", "dim");
  },
};

/* ─── Chat (streamed) ─────────────────────────────────────────────────────── */
async function chat(question: string) {
  if (!needKey()) return;
  const m = await model();
  const messages = [{ role: "system", content: SYSTEM_PROMPT }, ...history.slice(-8), { role: "user", content: question }];
  const controller = new AbortController();
  busy = controller;
  const out = line("", "answer");
  out.classList.add("cursor");
  let text = "";
  let usage: { prompt_tokens: number; completion_tokens: number } | undefined;
  try {
    const response = await fetch(API + "/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: m.id, messages, stream: true, stream_options: { include_usage: true },
        max_tokens: Math.min(CHAT_MAX_TOKENS, m.maxOutput),
      }),
      signal: controller.signal,
      referrerPolicy: "no-referrer",
      credentials: "omit",
    });
    if (response.status === 402) {
      out.remove();
      const body = await response.json().catch(() => ({})) as ApiError & { error?: { balance_mxn?: string } };
      await typeLine("HTTP/1.1 402 Payment Required", "err", 12);
      line("se acabó el saldo. así se ve un 402 de verdad: el gateway te da un cobro CoDi.", "dim");
      if (body.error?.charge) await showCharge(body.error.charge);
      return;
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => ({})) as ApiError;
      out.remove();
      return void line("✗ " + explain(body, "el modelo no respondió (" + response.status + ")"), "err");
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += value;
      let cut: number;
      while ((cut = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        for (const raw of frame.split("\n")) {
          if (!raw.startsWith("data:")) continue;
          const data = raw.slice(5).trim();
          if (data === "[DONE]") continue;
          const chunk = JSON.parse(data);
          if (chunk.error) throw new Error(chunk.error.message ?? "stream");
          if (chunk.usage) usage = chunk.usage;
          const delta = chunk.choices?.[0]?.delta?.content;
          if (delta) {
            text += delta;
            out.textContent = text;
            scroll();
          }
        }
      }
    }
    history.push({ role: "user", content: question }, { role: "assistant", content: text });
    if (usage) line(`· ${usage.prompt_tokens}+${usage.completion_tokens} tokens`, "dim");
  } catch (error) {
    if (controller.signal.aborted) line("^C", "dim");
    else line("✗ se cortó la respuesta. reintenta en un momento.", "err");
  } finally {
    out.classList.remove("cursor");
    if (!text) out.remove();
    busy = undefined;
  }
}

/* ─── The hidden command: how a 402 turns into a CoDi payment ────────────── */
async function payment(real: boolean) {
  await typeLine("HTTP/1.1 402 Payment Required", "err", 14);
  await typeLine("content-type: application/json", "dim", 6);
  block(JSON.stringify({
    error: {
      type: "insufficient_quota", code: "payment_required",
      message: "Recarga saldo en MXN y vuelve a enviar la solicitud.",
      balance_mxn: "0.000000",
      charge: { method: "qr", amount_mxn: "20.000000", status: "PENDING", qr_payload: "…" },
    },
  }, null, 2));
  line("1. tu agente se queda sin saldo → el gateway responde 402 con un cobro CoDi adjunto.");
  line("2. escaneas el QR con la app de tu banco. sin tarjeta, sin registro.");
  line("3. el banco confirma → webhook → el saldo sube → reintentas. listo.");
  if (!real) {
    line("para generar un cobro real de $10 a tu cuenta: 402 --real", "dim");
    return;
  }
  if (!needKey()) return;
  const wait = line("pidiendo cobro…", "dim");
  const { status, body } = await call("/charges/codi", {
    method: "POST", body: JSON.stringify({ method: "qr", amount_mxn: 10 }),
  });
  wait.remove();
  if (status !== 201 && status !== 202) return void line("✗ " + explain(body, "no se pudo crear el cobro"), "err");
  await showCharge(body as Charge);
}

async function showCharge(charge: Charge) {
  line("cobro " + peso(charge.amount_mxn) + " · " + charge.status.toLowerCase(), "gold");
  if (charge.qr_payload) {
    const img = document.createElement("img");
    img.className = "qr";
    img.alt = "QR CoDi para pagar " + peso(charge.amount_mxn);
    img.src = await QRCode.toDataURL(charge.qr_payload, { width: 236, margin: 1, errorCorrectionLevel: "M" });
    log.append(img);
    line("escanéalo con la app de tu banco (CoDi). te aviso aquí cuando llegue el pago.", "dim");
  } else if (charge.payment_url && /^https:\/\//.test(charge.payment_url)) {
    const a = document.createElement("a");
    a.href = charge.payment_url;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "→ abrir cobro CoDi";
    line().append(a);
  } else {
    return void line("el cobro aún se está creando. intenta `402 --real` en unos segundos.", "dim");
  }
  scroll();
  void watchCharge(charge.id);
}

/** Polls the balance in the background (the prompt stays usable) until the top-up lands or the charge expires. */
async function watchCharge(id: string) {
  const owner = key;
  if (!owner) return;
  const first = await call("/account/balance").catch(() => ({ status: 0, body: {} as any }));
  const before = Number(first.body?.balance_mxn ?? NaN);
  const until = Date.now() + 10 * 60_000;
  while (Date.now() < until && key === owner) {
    await sleep(3000);
    const { status, body } = await call("/account/balance").catch(() => ({ status: 0, body: {} as any }));
    if (status !== 200) continue;
    if (Number(body.balance_mxn) > before) {
      await typeLine("pago recibido. saldo acreditado.", "hot", 20);
      line("saldo  " + peso(body.balance_mxn), "gold");
      return;
    }
    const pending = body.pending_charge;
    if (pending?.id === id && (pending.status === "EXPIRED" || pending.status === "FAILED")) {
      return void line("el cobro venció. nadie pagó nada.", "dim");
    }
  }
}

/* ─── Input loop ──────────────────────────────────────────────────────────── */
function echo(text: string) {
  const div = document.createElement("div");
  div.className = "line echo";
  const ps1 = document.createElement("span");
  ps1.className = "ps1";
  ps1.textContent = (key ? "you" : "anon") + "@402:~$ ";
  div.append(ps1, document.createTextNode(text));
  log.append(div);
}

async function run(raw: string) {
  const text = raw.trim();
  echo(text);
  skipTyping = false;
  if (!text) return;
  typed.push(text);
  typedIndex = typed.length;
  const [name = "", ...rest] = text.split(/\s+/);
  const command = commands[name.toLowerCase()];
  form.hidden = true;
  try {
    if (command) await command(text.slice(name.length));
    else if (key) await chat(text);
    else line(`${name}: no encontrado. prueba help`, "dim");
  } catch {
    line("✗ no hay conexión con el gateway.", "err");
  } finally {
    updatePrompt();
    form.hidden = false;
    input.focus();
    scroll();
  }
}

function updatePrompt() {
  document.querySelector("#prompt .who")!.textContent = key ? "you" : "anon";
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const value = input.value;
  input.value = "";
  void run(value);
});

input.addEventListener("keydown", (event) => {
  if (event.key === "ArrowUp" && typedIndex > 0) {
    input.value = typed[--typedIndex] ?? "";
    event.preventDefault();
  } else if (event.key === "ArrowDown") {
    typedIndex = Math.min(typed.length, typedIndex + 1);
    input.value = typed[typedIndex] ?? "";
    event.preventDefault();
  } else if (event.key === "Tab") {
    event.preventDefault();
    const visible = Object.keys(commands).filter((name) => name !== "402" && name !== "sudo" && name !== "exit");
    const match = visible.filter((name) => name.startsWith(input.value.trim().toLowerCase()));
    if (match.length === 1) input.value = match[0] + " ";
    else if (match.length > 1) line(match.join("  "), "dim");
  } else if (event.key === "l" && event.ctrlKey) {
    event.preventDefault();
    log.replaceChildren();
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "c" && event.ctrlKey && busy && !getSelection()?.toString()) busy.abort();
  skipTyping = true;
});
screen.addEventListener("click", () => {
  if (!getSelection()?.toString()) input.focus();
});

/* ─── Boot ────────────────────────────────────────────────────────────────── */
async function boot() {
  form.hidden = true;
  // A code can arrive in the URL fragment (never sent to any server): …/#RFL-XXXX-XXXX-XXXX
  const fromHash = decodeURIComponent(location.hash.slice(1)).trim();
  if (fromHash) history_replace();

  const title = line("", "err");
  title.classList.add("big");
  if (reducedMotion) title.textContent = "402";
  else for (const char of "402") { title.textContent += char; await sleep(skipTyping ? 0 : 220); }
  await typeLine("Payment Required", "dim", 40);
  await sleep(skipTyping ? 0 : 400);
  line();
  if (key) {
    await typeLine("te reconozco. tu llave sigue aquí.", "hot");
    line("balance · ask · connect · help", "dim");
  } else {
    await typeLine("alguien te dio un código.");
    await typeLine("vale tokens de IA. pagados en pesos. sin tarjeta.", "dim");
    await typeLine("úsalo:  redeem TU-CÓDIGO", "hot");
    line("help si te pierdes.", "dim");
  }
  line();
  updatePrompt();
  form.hidden = false;
  if (fromHash && /^[\w-]{8,40}$/.test(fromHash)) input.value = "redeem " + fromHash;
  input.focus();
}

function history_replace() {
  window.history.replaceState(null, "", location.pathname + location.search);
}

void boot();

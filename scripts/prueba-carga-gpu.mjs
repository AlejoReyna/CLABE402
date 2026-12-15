#!/usr/bin/env node
// Prueba de carga de la GPU: ¿cuántas respuestas a la vez aguanta antes de que la espera o la velocidad se echen a perder?
//
// Habla directo con el vLLM (API compatible con OpenAI), no con el gateway, para medir la GPU y no cobrar saldo.
// Sube por escalones: con N "usuarios virtuales" que piden en streaming sin pausa, mide el tiempo al primer token
// (TTFT), la velocidad de cada respuesta (tok/s) y los errores. Se detiene sola al primer escalón que falla.
//
// IMPORTANTE: contra la GPU de producción la prueba le quita velocidad a quien esté usando el chat y cuesta cómputo.
// Úsala contra una revisión etiquetada sin tráfico público (gpu-gcp.sh contexto mini 65536 carga) o en una hora
// tranquila, y corta. Sin CONFIRMAR=1 solo imprime el plan y no manda nada.
//
//   BASE_URL=https://carga---clabe402-mini-xxxx.us-central1.run.app/v1 \
//   API_KEY="$(gcloud secrets versions access latest --secret clabe402-vllm-api-key)" \
//   MODEL=nvidia/Gemma-4-26B-A4B-NVFP4 PERFIL=chat ESCALONES=1,2,4,8,12,16 SEGUNDOS=45 CONFIRMAR=1 \
//   node scripts/prueba-carga-gpu.mjs
//
// Perfiles (PERFIL):
//   chat    pregunta corta (~300 tokens de entrada) y respuesta de hasta 400 tokens: una persona en el chat.
//   agente  contexto largo (~12 000 tokens) y respuesta de hasta 800: Claude Code, Codex u OpenCode trabajando.
// Variables opcionales: PROMPT_TOKENS, MAX_TOKENS (cambian el perfil), TTFT_MAX_S (10), TOKS_MIN (15),
// ERRORES_MAX (0.05), METRICS_URL (por omisión BASE_URL sin /v1 + /metrics), SALIDA (archivo JSON con el detalle).

const env = process.env;
const perfiles = {
  chat: { promptTokens: 300, maxTokens: 400 },
  agente: { promptTokens: 12_000, maxTokens: 800 },
};
const perfil = perfiles[env.PERFIL ?? "chat"];
if (!perfil) fail(`PERFIL debe ser ${Object.keys(perfiles).join(" o ")}`);
const plan = {
  baseUrl: (env.BASE_URL ?? "").replace(/\/$/, ""),
  model: env.MODEL ?? "nvidia/Gemma-4-26B-A4B-NVFP4",
  perfil: env.PERFIL ?? "chat",
  promptTokens: Number(env.PROMPT_TOKENS ?? perfil.promptTokens),
  maxTokens: Number(env.MAX_TOKENS ?? perfil.maxTokens),
  escalones: (env.ESCALONES ?? "1,2,4,8,12,16").split(",").map(Number).filter((n) => n > 0),
  segundos: Number(env.SEGUNDOS ?? 45),
  ttftMax: Number(env.TTFT_MAX_S ?? 10),
  toksMin: Number(env.TOKS_MIN ?? 15),
  erroresMax: Number(env.ERRORES_MAX ?? 0.05),
};
if (!plan.baseUrl.startsWith("http")) fail("Falta BASE_URL (la URL /v1 del vLLM).");
if (Math.max(...plan.escalones) > 64) fail("Un escalón de más de 64 a la vez no tiene sentido con max-num-seqs=16.");
const metricsUrl = env.METRICS_URL ?? plan.baseUrl.replace(/\/v1$/, "") + "/metrics";
const local = /^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(plan.baseUrl);

const maxRequests = plan.escalones.reduce((sum, n) => sum + n, 0);
console.log(`Plan: ${plan.perfil} (${plan.promptTokens} tokens de entrada, hasta ${plan.maxTokens} de salida) contra ${plan.baseUrl}`);
console.log(`Escalones ${plan.escalones.join(", ")} a la vez, ${plan.segundos} s cada uno: ~${Math.round(plan.escalones.length * plan.segundos / 60 * 10) / 10} min en total, al menos ${maxRequests} respuestas.`);
console.log(`Un escalón pasa si el TTFT p95 ≤ ${plan.ttftMax} s, la velocidad p50 por respuesta ≥ ${plan.toksMin} tok/s y los errores ≤ ${plan.erroresMax * 100} %.`);
if (!local && env.CONFIRMAR !== "1") {
  console.log("\nNo mandé nada. Para correrla de verdad agrega CONFIRMAR=1.");
  process.exit(0);
}

// Texto de relleno con un prefijo distinto por petición, para que la caché de prefijos de vLLM no la abarate.
const relleno = "El Banco de México opera el SPEI y CoDi; una recarga de veinte pesos paga tokens de un modelo abierto en una GPU propia. ";
function prompt(tokens) {
  const id = Math.random().toString(36).slice(2);
  const chars = Math.max(0, tokens * 4 - 200);
  const body = relleno.repeat(Math.ceil(chars / relleno.length)).slice(0, chars);
  return `[${id}] Lee este texto y luego responde la pregunta.\n\n${body}\n\nPregunta: explica en español, con detalle y paso a paso, cómo funcionan los pagos con CoDi.`;
}

async function oneRequest(signal) {
  const started = performance.now();
  let firstToken;
  let chunks = 0;
  let usageTokens;
  try {
    const response = await fetch(plan.baseUrl + "/chat/completions", {
      method: "POST", signal,
      headers: { "Content-Type": "application/json", ...(env.API_KEY ? { Authorization: "Bearer " + env.API_KEY } : {}) },
      body: JSON.stringify({
        model: plan.model, stream: true, stream_options: { include_usage: true }, max_tokens: plan.maxTokens,
        temperature: 0.7, messages: [{ role: "user", content: prompt(plan.promptTokens) }],
      }),
    });
    if (!response.ok || !response.body) {
      await response.text().catch(() => undefined);
      return { ok: false, status: response.status, ms: performance.now() - started };
    }
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const part of response.body) {
      buffer += decoder.decode(part, { stream: true });
      let cut;
      while ((cut = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (!line.startsWith("data:") || line === "data: [DONE]") continue;
        let event;
        try { event = JSON.parse(line.slice(5)); } catch { continue; }
        if (event.usage?.completion_tokens) usageTokens = event.usage.completion_tokens;
        const delta = event.choices?.[0]?.delta;
        if (delta && (delta.content || delta.reasoning_content || delta.reasoning)) {
          chunks++;
          firstToken ??= performance.now();
        }
      }
    }
    const ended = performance.now();
    const tokens = usageTokens ?? chunks;
    const decodeSeconds = firstToken ? (ended - firstToken) / 1000 : 0;
    return {
      ok: Boolean(firstToken), status: 200, ms: ended - started, tokens,
      ttft: firstToken ? (firstToken - started) / 1000 : undefined,
      toks: decodeSeconds > 0 && tokens > 1 ? (tokens - 1) / decodeSeconds : undefined,
    };
  } catch (error) {
    if (signal.aborted) return { ok: false, status: "cortada", ms: performance.now() - started, aborted: true };
    return { ok: false, status: String(error?.cause?.code ?? error?.name ?? "error"), ms: performance.now() - started };
  }
}

async function scrapeMetrics() {
  try {
    const text = await (await fetch(metricsUrl, { signal: AbortSignal.timeout(3_000) })).text();
    const read = (...names) => {
      for (const name of names) {
        const match = new RegExp(`^${name.replace(/[:]/g, "\\:")}(\\{[^}]*\\})?\\s+([0-9.eE+-]+)`, "m").exec(text);
        if (match) return Number(match[2]);
      }
      return undefined;
    };
    return {
      running: read("vllm:num_requests_running"),
      waiting: read("vllm:num_requests_waiting"),
      kv: read("vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc"),
      preempted: read("vllm:num_preemptions_total"),
    };
  } catch {
    return undefined;
  }
}

const pct = (values, p) => {
  if (!values.length) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
};
const round = (value, digits = 1) => value === undefined ? "—" : String(Math.round(value * 10 ** digits) / 10 ** digits);

async function level(users) {
  const until = performance.now() + plan.segundos * 1000;
  const results = [];
  const samples = [];
  const controller = new AbortController();
  // Una respuesta que sigue viva al final del escalón tiene hasta 2 minutos más para terminar.
  const hardStop = setTimeout(() => controller.abort(), (plan.segundos + 120) * 1000);
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      const m = await scrapeMetrics();
      if (m) samples.push(m);
      await new Promise((r) => setTimeout(r, 2_000));
    }
  })();
  const started = performance.now();
  await Promise.all(Array.from({ length: users }, async () => {
    while (performance.now() < until) results.push(await oneRequest(controller.signal));
  }));
  const seconds = (performance.now() - started) / 1000;
  clearTimeout(hardStop);
  sampling = false;
  await sampler;
  const ok = results.filter((r) => r.ok);
  const errors = results.filter((r) => !r.ok && !r.aborted);
  const ttft = ok.map((r) => r.ttft).filter((v) => v !== undefined);
  const toks = ok.map((r) => r.toks).filter((v) => v !== undefined);
  const summary = {
    usuarios: users, respuestas: ok.length, errores: errors.length,
    estados_error: [...new Set(errors.map((r) => r.status))],
    ttft_p50_s: pct(ttft, 0.5), ttft_p95_s: pct(ttft, 0.95),
    toks_p50: pct(toks, 0.5), toks_p10: pct(toks, 0.1),
    toks_total: ok.reduce((sum, r) => sum + (r.tokens ?? 0), 0) / seconds,
    kv_max: samples.length ? Math.max(...samples.map((s) => s.kv ?? 0)) : undefined,
    en_espera_max: samples.length ? Math.max(...samples.map((s) => s.waiting ?? 0)) : undefined,
    preempciones: samples.length > 1 && samples.at(-1).preempted !== undefined && samples[0].preempted !== undefined
      ? samples.at(-1).preempted - samples[0].preempted : undefined,
  };
  const errorRate = results.length ? errors.length / results.length : 1;
  summary.pasa = ok.length > 0 && errorRate <= plan.erroresMax && (summary.ttft_p95_s ?? Infinity) <= plan.ttftMax &&
    (summary.toks_p50 ?? 0) >= plan.toksMin;
  return summary;
}

const resumen = [];
console.log("\nusuarios | resp | err | TTFT p50/p95 s | tok/s p50 (p10) | tok/s total | KV máx | en espera máx | pasa");
for (const users of plan.escalones) {
  const s = await level(users);
  resumen.push(s);
  console.log([
    String(users).padStart(8), String(s.respuestas).padStart(4), String(s.errores).padStart(3),
    `${round(s.ttft_p50_s)}/${round(s.ttft_p95_s)}`.padStart(14),
    `${round(s.toks_p50)} (${round(s.toks_p10)})`.padStart(15), round(s.toks_total, 0).padStart(11),
    (s.kv_max === undefined ? "—" : round(s.kv_max * 100, 0) + " %").padStart(6),
    String(s.en_espera_max ?? "—").padStart(13), s.pasa ? "sí" : "NO" + (s.estados_error.length ? " " + s.estados_error.join(",") : ""),
  ].join(" | "));
  if (!s.pasa) break;
}

const best = [...resumen].reverse().find((s) => s.pasa);
console.log("");
if (best) {
  const streams = best.usuarios;
  console.log(`Aguanta ${streams} respuestas a la vez con buena calidad (perfil ${plan.perfil}).`);
  // Una persona en el chat genera respuesta ~1/4 del tiempo (lee y escribe el resto); un agente casi siempre.
  console.log(`Como tope de personas activas: ~${Math.max(1, Math.floor(streams / 0.25))} si casi todos usan el chat, ` +
    `~${streams} si casi todos son agentes. Para una mezcla, quédate cerca del segundo número.`);
} else {
  console.log("Ni el primer escalón pasó: revisa que la GPU esté encendida y que BASE_URL, API_KEY y MODEL sean correctos.");
}
if (env.SALIDA) {
  const { writeFileSync } = await import("node:fs");
  writeFileSync(env.SALIDA, JSON.stringify({ plan: { ...plan, baseUrl: plan.baseUrl }, resumen }, null, 2));
  console.log("Detalle en " + env.SALIDA);
}

function fail(message) {
  console.error(message);
  process.exit(2);
}

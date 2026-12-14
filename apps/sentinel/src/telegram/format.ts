import { phaseEmoji, phaseLabelEs } from "../domain/state.js";
import type { Alert, MonitorProfile, SystemSnapshot } from "../domain/types.js";
import type { Settings } from "../config.js";

function bar(pct: number | null, width = 10): string {
  if (pct == null) return "N/D";
  const filled = Math.round((pct / 100) * width);
  return "█".repeat(filled) + "░".repeat(width - filled) + ` ${Math.round(pct)}%`;
}

function fmtMxn(n: number): string {
  return `$${n.toFixed(2)} MXN`;
}

export function formatTimeMonterrey(iso: string, tz: string): string {
  try {
    return new Intl.DateTimeFormat("es-MX", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 19);
  }
}

export function formatEstado(snap: SystemSnapshot, s: Settings): string {
  const em = phaseEmoji(snap.phase);
  const title = phaseLabelEs(snap.phase).toUpperCase();
  const gpuOn = snap.layers.instanceActive === true ? "🟢 Encendida"
    : snap.layers.instanceActive === false ? "🔴 Apagada" : "🟣 N/D";
  const modelo = snap.vllm.reachable === true ? "🟢 Disponible"
    : snap.vllm.reachable === false ? "🔴 No responde" : "🟣 N/D";
  const gw = snap.gateway.healthOk === true ? "🟢 Disponible"
    : snap.gateway.healthOk === false ? "🔴 Caído" : "🟣 N/D";
  const stream = snap.gateway.streamingOk === true ? "🟢 Funcional"
    : snap.gateway.streamingOk === false ? "🔴 Falla" : "🟣 N/D";
  const prof = snap.profile.toUpperCase();
  const updated = formatTimeMonterrey(snap.at, s.TZ_DISPLAY);

  const nanoLine = snap.gateway.deploymentMode === "dual"
    ? `Nano (${s.GATEWAY_NANO_MODEL_ID})  ${snap.gateway.nanoListed ? "🟢 En catálogo" : "⚪ No publicado"}`
    : null;
  const deployNote = snap.gateway.deploymentMode === "single"
    ? "Despliegue: Mini (Gemma) · producción"
    : "Despliegue: dual Mini+Nano (media RTX)";

  return [
    "🛡 CLABE402 SENTINEL",
    "━━━━━━━━━━━━━━━━━━━━",
    `${em} ${title}`,
    "",
    `📍 Google Cloud · ${snap.cloudRun.region}`,
    `🔵 Mini · Gemma 4 26B`,
    snap.gateway.deploymentMode === "dual" ? `🟢 Nano · Qwen3 1.7B` : null,
    `⚡ ${snap.gpu.label}`,
    deployNote,
    "",
    `GPU          ${gpuOn}`,
    `Mini         ${modelo}`,
    nanoLine,
    `Gateway      ${gw}`,
    `Streaming    ${stream}`,
    "",
    "📊 RENDIMIENTO",
    "",
    `GPU          ${bar(snap.gpu.utilizationPct.value)}`,
    `VRAM         ${bar(snap.gpu.vramUsedPct.value)}`,
    `RAM          ${bar(snap.ramPct.value)}`,
    "",
    `⚡ Generación       ${snap.vllm.tokensPerSec.value ?? "N/D"} tok/s`,
    `⏱ Primer token     ${snap.vllm.ttftSec.value ?? "N/D"} s`,
    `👥 Solicitudes      ${snap.vllm.running.value ?? "N/D"}`,
    `⏳ En cola          ${snap.vllm.waiting.value ?? "N/D"}`,
    "",
    "💰 CONSUMO ESTIMADO",
    "",
    `Última hora     ${fmtMxn(snap.costs.lastHourMxn)}`,
    `Hoy             ${fmtMxn(snap.costs.todayMxn)}`,
    `Autonomía       ${snap.costs.autonomyHours ?? "N/D"} horas`,
    "",
    `🛡 Modo: ${prof}`,
    `🕐 Actualizado: ${updated}`,
    "━━━━━━━━━━━━━━━━━━━━",
  ].filter((line): line is string => line != null).join("\n");
}

export function inlineEstadoKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: "🔄 Actualizar", callback_data: "cmd:estado" },
        { text: "📊 Métricas", callback_data: "cmd:gpu" },
      ],
      [
        { text: "🧪 Probar", callback_data: "cmd:prueba_hint" },
        { text: "💰 Costos", callback_data: "cmd:costos" },
      ],
    ],
  };
}

export function formatAlert(a: Alert, s: Settings): string {
  const when = formatTimeMonterrey(a.detectedAt, s.TZ_DISPLAY);
  return [
    "🚨 CLABE402 · INCIDENTE",
    a.severity === "critical" ? "🔴 CRÍTICO" : a.severity === "warning" ? "🟠 ADVERTENCIA" : "🔵 INFO",
    "",
    a.title,
    "",
    `Servicio: ${a.service}`,
    `Proveedor: ${a.provider}`,
    `Región: ${a.region}`,
    "",
    ...a.evidence.map((e) => `• ${e}`),
    "",
    `Detectado: ${when}`,
    "",
    "⚠️ Posible impacto:",
    a.possibleCause,
    "",
    "✅ Acción recomendada:",
    a.recommendedAction,
  ].join("\n");
}

export function profileName(p: MonitorProfile): string {
  if (p === "grabacion") return "GRABACIÓN";
  if (p === "jurado") return "JURADO";
  return "NORMAL";
}
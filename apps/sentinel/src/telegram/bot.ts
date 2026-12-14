import { Bot, type Context } from "grammy";
import type { Settings } from "../config.js";
import { tickMs } from "../config.js";
import type { MonitorProfile } from "../domain/types.js";
import type { Logger } from "../log.js";
import type { AlertEngine } from "../monitoring/alerts.js";
import type { Collector } from "../monitoring/collector.js";
import { healthNotes } from "../monitoring/health.js";
import type { SentinelStore } from "../storage/store.js";
import { isAuthorized, rejectUnauthorized } from "./auth.js";
import { formatAlert, formatEstado, inlineEstadoKeyboard, profileName } from "./format.js";

export interface MonitorRuntime {
  profile: MonitorProfile;
  lastSnapshot: import("../domain/types.js").SystemSnapshot | null;
}

export function createBot(
  s: Settings,
  log: Logger,
  store: SentinelStore,
  collector: Collector,
  alerts: AlertEngine,
  runtime: MonitorRuntime,
) {
  if (!s.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN requerido para el bot");
  const bot = new Bot(s.TELEGRAM_BOT_TOKEN);

  bot.use(async (ctx, next) => {
    if (!isAuthorized(s, ctx)) {
      if (ctx.message || ctx.callbackQuery) await ctx.reply(rejectUnauthorized());
      return;
    }
    await next();
  });

  const silenced = () => {
    const until = store.silencedUntil;
    return until != null && Date.parse(until) > Date.now();
  };

  async function snapOrRefresh(): Promise<import("../domain/types.js").SystemSnapshot> {
    if (runtime.lastSnapshot) return runtime.lastSnapshot;
    return refresh();
  }

  async function refresh(): Promise<import("../domain/types.js").SystemSnapshot> {
    runtime.lastSnapshot = await collector.collect(runtime.profile);
    const list = alerts.evaluate(runtime.lastSnapshot, runtime.profile, silenced());
    const targets = [...new Set([...s.TELEGRAM_ALLOW_CHAT_IDS, ...s.TELEGRAM_ALLOW_USER_IDS])];
    for (const a of list) {
      if (a.code === "recovered") {
        for (const chatId of targets) {
          await bot.api.sendMessage(chatId, formatAlert(a, s)).catch((e) => log.warn("telegram_send_failed", { error: String(e) }));
        }
        continue;
      }
      for (const chatId of targets) {
        await bot.api.sendMessage(chatId, formatAlert(a, s)).catch((e) => log.warn("telegram_send_failed", { error: String(e) }));
      }
    }
    return runtime.lastSnapshot;
  }

  bot.command("start", async (ctx) => {
    await ctx.reply(
      "🛡 *Clabe402 Sentinel* monitorea la GPU Mini (GCP) y el gateway.\n\n"
      + "Comandos: /estado /gpu /modelo /rendimiento /salud /costos /uptime /errores /incidentes "
      + "/prueba /grabacion /jurado /normal /silenciar /ayuda",
      { parse_mode: "Markdown" },
    );
  });

  bot.command("estado", async (ctx) => {
    const snap = await snapOrRefresh();
    await ctx.reply(formatEstado(snap, s), { reply_markup: inlineEstadoKeyboard() });
  });

  bot.command("gpu", async (ctx) => {
    const snap = await snapOrRefresh();
    await ctx.reply([
      `GPU: ${snap.gpu.label}`,
      `Utilización: ${snap.gpu.utilizationPct.value ?? "N/D"}% (${snap.gpu.utilizationPct.at ?? "sin fecha"})`,
      `VRAM: ${snap.gpu.vramUsedPct.value ?? "N/D"}%`,
      `Asignada: ${snap.layers.gpuAssigned === true ? "sí" : snap.layers.gpuAssigned === false ? "no" : "N/D"}`,
    ].join("\n"));
  });

  bot.command("modelo", async (ctx) => {
    const snap = await snapOrRefresh();
    const lines = [
      `Modo GCP: ${snap.gateway.deploymentMode}`,
      "",
      `🔵 Clabe402 Mini (${s.GATEWAY_MINI_MODEL_ID})`,
      `  Upstream: ${s.GCP_MINI_MODEL_ID}`,
      `  Catálogo público: ${snap.gateway.miniListed ? "sí" : "no"}`,
      "",
    ];
    if (snap.gateway.deploymentMode === "dual") {
      lines.push(
        `🟢 Clabe402 Nano (${s.GATEWAY_NANO_MODEL_ID})`,
        `  Catálogo público: ${snap.gateway.nanoListed ? "sí" : "no (pendiente activación)"}`,
        "",
      );
    }
    lines.push(
      `Revisión Cloud Run: ${snap.cloudRun.revision ?? "N/D"}`,
      `Motor cargado (sondeo): ${snap.vllm.reachable === true ? "sí" : snap.vllm.reachable === false ? "no" : "N/D"}`,
      `Última inferencia OK (monitor): ${snap.vllm.lastOkInferenceAt ?? "N/D"}`,
    );
    await ctx.reply(lines.join("\n"));
  });

  bot.command("salud", async (ctx) => {
    const snap = await snapOrRefresh();
    const notes = healthNotes(s, snap);
    await ctx.reply([
      `Gateway: ${snap.gateway.healthOk === true ? "OK" : snap.gateway.healthOk === false ? "FALLO" : "N/D"}`,
      `Cloud Run: instancias ${snap.cloudRun.activeInstances ?? "N/D"}`,
      `Motor: ${snap.vllm.reachable === true ? "responde" : snap.vllm.reachable === false ? "no" : "no sondeado"}`,
      ...notes.map((n) => `• ${n}`),
    ].join("\n"));
  });

  bot.command("costos", async (ctx) => {
    const snap = await snapOrRefresh();
    const c = snap.costs;
    await ctx.reply([
      "💰 Costos (estimado, no factura)",
      `Última hora: $${c.lastHourMxn.toFixed(2)} MXN`,
      `Hoy: $${c.todayMxn.toFixed(2)} MXN`,
      `Acumulado observado: $${c.observedTotalMxn.toFixed(2)} MXN`,
      `Proyección 24 h: $${c.projected24hMxn.toFixed(2)} MXN`,
      `Tarifa ref: USD ${s.COST_GCP_MINI_USD_H}/h · TC ${s.USD_TO_MXN}`,
      c.creditsUsd != null ? `Créditos declarados: USD ${c.creditsUsd}` : "Créditos: N/D",
    ].join("\n"));
  });

  bot.command("rendimiento", async (ctx) => {
    const snap = await snapOrRefresh();
    await ctx.reply([
      `Latencia gateway: ${snap.gateway.latencyMs.value ?? "N/D"} ms`,
      `TTFT: ${snap.vllm.ttftSec.value ?? "N/D"} s`,
      `tok/s: ${snap.vllm.tokensPerSec.value ?? "N/D"}`,
      `Cola: ${snap.vllm.waiting.value ?? "N/D"}`,
    ].join("\n"));
  });

  bot.command("uptime", async (ctx) => {
    const samples = store.gpuSamples;
    const coverage = samples.length ? `${samples.length} muestras (30 d máx)` : "sin observaciones";
    await ctx.reply(`Uptime basado en instancias activas.\nCobertura: ${coverage}\n(Detalle 24h/7d/30d: usar métricas GCP en producción)`);
  });

  bot.command("errores", async (ctx) => {
    const snap = await snapOrRefresh();
    const errs = snap.cloudRun.provisioningErrors;
    await ctx.reply(errs.length ? errs.map((e) => `• ${e}`).join("\n") : "Sin errores de aprovisionamiento recientes.");
  });

  bot.command("incidentes", async (ctx) => {
    const list = store.listIncidents(15);
    if (!list.length) {
      await ctx.reply("Sin incidentes registrados.");
      return;
    }
    await ctx.reply(list.map((i) => `${i.severity} · ${i.title} · ${i.detectedAt}`).join("\n"));
  });

  bot.command("prueba", async (ctx) => {
    if (!s.SENTINEL_ALLOW_PROBE || !s.PROBE_API_KEY) {
      await ctx.reply("Prueba activa deshabilitada (SENTINEL_ALLOW_PROBE=0 o sin PROBE_API_KEY).");
      return;
    }
    await ctx.reply(`Confirmar inferencia de pago (presupuesto ~$${s.PROBE_BUDGET_MXN} MXN). Usa /prueba_confirmar`);
  });

  bot.command("prueba_confirmar", async (ctx) => {
    if (!s.SENTINEL_ALLOW_PROBE || !s.PROBE_API_KEY) {
      await ctx.reply("Prueba deshabilitada.");
      return;
    }
    const res = await collector.runProbe(s.PROBE_API_KEY, s.PROBE_MAX_TOKENS);
    store.setLastProbeAt(res.at);
    await store.flush();
    await ctx.reply(res.ok ? `✅ Inferencia OK (${res.detail})` : `❌ Falló: ${res.detail}`);
  });

  const setProfile = async (ctx: Context, p: MonitorProfile) => {
    runtime.profile = p;
    if (p === "grabacion" && s.GRABACION_DURATION_SEC > 0) {
      store.setProfileExpiresAt(new Date(Date.now() + s.GRABACION_DURATION_SEC * 1000).toISOString());
    } else {
      store.setProfileExpiresAt(null);
    }
    await store.flush();
    await ctx.reply(`Modo ${profileName(p)} activado.`);
  };

  bot.command("grabacion", (ctx) => setProfile(ctx, "grabacion"));
  bot.command("jurado", (ctx) => setProfile(ctx, "jurado"));
  bot.command("normal", (ctx) => setProfile(ctx, "normal"));

  bot.command("silenciar", async (ctx) => {
    store.setSilencedUntil(new Date(Date.now() + 3600_000).toISOString());
    await store.flush();
    await ctx.reply("Alertas silenciadas 1 h.");
  });

  bot.command("ayuda", async (ctx) => {
    await ctx.reply("Documentación: apps/sentinel/README.md · Perfiles no modifican recursos cloud.");
  });

  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data ?? "";
    try {
      if (data === "cmd:estado") {
        const snap = await refresh();
        await ctx.editMessageText(formatEstado(snap, s), { reply_markup: inlineEstadoKeyboard() }).catch(() =>
          ctx.reply(formatEstado(snap, s), { reply_markup: inlineEstadoKeyboard() }));
        await ctx.answerCallbackQuery();
      } else if (data === "cmd:gpu") {
        await ctx.answerCallbackQuery({ text: "Abre /gpu" });
      } else if (data === "cmd:costos") {
        await ctx.answerCallbackQuery({ text: "Abre /costos" });
      } else if (data === "cmd:prueba_hint") {
        await ctx.answerCallbackQuery({ text: "Solo admins: /prueba" });
      } else {
        await ctx.answerCallbackQuery();
      }
    } catch {
      await ctx.answerCallbackQuery().catch(() => {});
    }
  });

  return {
    bot,
    async startLoop() {
      const loop = async () => {
        try {
          const exp = store.profileExpiresAt;
          if (exp && Date.parse(exp) <= Date.now() && runtime.profile === "grabacion") {
            runtime.profile = "normal";
            store.setProfileExpiresAt(null);
          }
          await refresh();
        } catch (error) {
          log.error("monitor_tick_failed", { error: String(error) });
        }
        setTimeout(loop, tickMs(runtime.profile, s));
      };
      void loop();
      await bot.start({ onStart: () => log.info("sentinel_telegram_started") });
    },
  };
}
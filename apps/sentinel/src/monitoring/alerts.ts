import type { Settings } from "../config.js";
import { inProtectedWindow } from "../config.js";
import type { Alert, AlertSeverity, MonitorProfile, SystemSnapshot } from "../domain/types.js";
import type { SentinelStore } from "../storage/store.js";

export interface AlertEngineState {
  failStreak: number;
  lastPhase: string | null;
}

export class AlertEngine {
  state: AlertEngineState = { failStreak: 0, lastPhase: null };
  private lastSent = new Map<string, number>();

  constructor(private s: Settings, private store: SentinelStore) {}

  private cooldown(code: string): boolean {
    const last = this.lastSent.get(code) ?? 0;
    if (Date.now() - last < this.s.ALERT_COOLDOWN_SEC * 1000) return true;
    this.lastSent.set(code, Date.now());
    return false;
  }

  evaluate(snap: SystemSnapshot, profile: MonitorProfile, silenced: boolean): Alert[] {
    if (silenced) return [];
    const out: Alert[] = [];
    const now = snap.at;
    const cr = snap.cloudRun;

    if (!snap.gateway.healthOk) {
      this.state.failStreak++;
      if (this.state.failStreak >= this.s.ALERT_FAIL_STREAK && !this.cooldown("gateway_down")) {
        out.push(mk("critical", "gateway_down", "GATEWAY INACCESIBLE", snap, now,
          ["GET /health falló", `Origen: ${this.s.GATEWAY_ORIGIN}`],
          "Caída del gateway o red.",
          "Revisar Lightsail, certificados y logs del contenedor refillmx."));
      }
    } else {
      this.state.failStreak = 0;
    }

    if (
      snap.gateway.deploymentMode === "dual"
      && snap.gateway.miniListed
      && snap.gateway.nanoListed === false
      && !this.cooldown("nano_not_published")
    ) {
      out.push(mk("info", "nano_not_published", "NANO NO EN CATÁLOGO", snap, now,
        [`Esperado id ${this.s.GATEWAY_NANO_MODEL_ID} en modo dual`],
        "Nano probado en GCP pero aún no publicado en gateway.",
        "Añadir a UPSTREAM_EXTRA_MODELS y CHAT_VISIBLE_MODELS antes de campaña."));
    }

    if (profile !== "normal" && cr.activeInstances === 0 && (cr.minInstances ?? 0) >= 1) {
      if (!this.cooldown("gpu_off_unexpected")) {
        out.push(mk("critical", "gpu_off_unexpected", "GPU INESPERADAMENTE APAGADA", snap, now,
          [`Instancias activas: 0`, `Instancias esperadas: ${cr.minInstances}`],
          "Escala a cero o fallo de aprovisionamiento.",
          "Verificar Cloud Run min-instances y cuota GPU; no encender desde Sentinel."));
      }
    }

    if (inProtectedWindow(this.s) && (cr.minInstances ?? 0) < this.s.VENTANA_MIN_INSTANCES) {
      if (!this.cooldown("min_changed")) {
        out.push(mk("warning", "min_changed", "MÍNIMO INESPERADO EN VENTANA PROTEGIDA", snap, now,
          [`mín actual=${cr.minInstances ?? "N/D"}`, `esperado≥${this.s.VENTANA_MIN_INSTANCES}`],
          "Cambio de autoscaling fuera de lo planeado.",
          "Alinear con scripts/guardia y ventana-mini; restaurar mínimo manualmente fuera de Telegram."));
      }
    }

    if (snap.phase === "LOADING" && cr.lastTransitionAt) {
      const mins = (Date.parse(now) - Date.parse(cr.lastTransitionAt)) / 60_000;
      if (mins >= this.s.ALERT_MODEL_LOAD_MINUTES && !this.cooldown("model_slow")) {
        out.push(mk("warning", "model_slow", "MODELO LENTO AL CARGAR", snap, now,
          [`${Math.round(mins)} min sin /v1/models`, `Servicio: ${cr.serviceName}`],
          "vLLM cargando pesos o GPU fría.",
          "Esperar; si persiste revisar logs de Cloud Run sin redeploy desde el bot."));
      }
    }

    if (snap.phase === "OOM") {
      if (!this.cooldown("oom")) {
        out.push(mk("critical", "oom", "OOM GPU", snap, now, snap.oomSignals,
          "Agotamiento de memoria GPU.",
          "Reducir concurrencia o contexto; revisar logs vLLM."));
      }
    }

    if (snap.ramPct.value != null && snap.ramPct.value > this.s.ALERT_RAM_PCT) {
      if (!this.cooldown("ram_high")) {
        out.push(mk("warning", "ram_high", "RAM CONTENEDOR ALTA", snap, now,
          [`RAM ${snap.ramPct.value}%`, `Medido: ${snap.ramPct.at ?? "N/D"}`],
          "Presión de memoria en Cloud Run.",
          "Monitorear; VRAM alta sola no es crítica."));
      }
    }

    if (snap.permissionGaps.length && !this.cooldown("metrics_loss")) {
      out.push(mk("info", "metrics_loss", "PÉRDIDA PARCIAL DE MÉTRICAS", snap, now,
        snap.permissionGaps,
        "IAM insuficiente o API no habilitada.",
        "Verificar roles monitoring.viewer y run.viewer en la cuenta de monitoreo."));
    }

    // Recuperación
    if (this.state.lastPhase && this.state.lastPhase !== snap.phase && snap.phase === "READY") {
      if (!this.cooldown("recovered")) {
        out.push(mk("info", "recovered", "RECUPERACIÓN", snap, now,
          [`Fase anterior: ${this.state.lastPhase}`, `Fase actual: ${snap.phase}`],
          "Servicio estable nuevamente.",
          "Ninguna acción requerida."));
      }
    }
    this.state.lastPhase = snap.phase;

    for (const a of out) {
      if (!a.recovered) {
        const existing = this.store.getOpenAlerts()[a.id];
        if (!existing) this.store.openAlert(a.id, { ...a, closedAt: null });
      }
    }
    return out;
  }
}

function mk(
  severity: AlertSeverity,
  code: string,
  title: string,
  snap: SystemSnapshot,
  detectedAt: string,
  evidence: string[],
  possibleCause: string,
  recommendedAction: string,
): Alert {
  return {
    id: code,
    severity,
    code,
    title,
    service: snap.cloudRun.serviceName,
    provider: "Google Cloud",
    region: snap.cloudRun.region,
    detectedAt,
    evidence,
    possibleCause,
    recommendedAction,
  };
}
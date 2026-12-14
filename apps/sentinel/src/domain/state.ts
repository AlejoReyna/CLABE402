import type { CloudRunSlice, GatewaySlice, LayerTruth, SystemPhase, SystemSnapshot, VllmSlice } from "./types.js";

const MODEL_LOAD_STUCK_MS = 12 * 60 * 1000;

/** Deriva capas observables sin declarar GPU lista solo por revisión Ready. */
export function deriveLayers(
  cr: CloudRunSlice,
  vllm: VllmSlice,
  gw: GatewaySlice,
  oom: string[],
): LayerTruth {
  return {
    serviceDeployed: cr.serviceName ? true : cr.revision === null ? null : true,
    revisionReady: cr.revisionReady,
    instanceActive: cr.activeInstances == null ? null : cr.activeInstances > 0,
    gpuAssigned: cr.activeInstances != null && cr.activeInstances > 0 ? true : cr.activeInstances === 0 ? false : null,
    modelLoaded: vllm.reachable,
    inferenceFunctional: vllm.lastOkInferenceAt != null,
    gatewayFunctional: gw.healthOk,
  };
}

export function derivePhase(
  layers: LayerTruth,
  cr: CloudRunSlice,
  vllm: VllmSlice,
  gw: GatewaySlice,
  oom: string[],
  now: Date,
): SystemPhase {
  if (oom.length > 0) return "OOM";

  const inst = cr.activeInstances ?? 0;
  const min = cr.minInstances ?? 0;

  if (layers.gatewayFunctional === false && layers.instanceActive !== true) return "DOWN";
  if (layers.gatewayFunctional === false && layers.instanceActive === true) return "DEGRADED";

  if (inst === 0 && min === 0) return "SCALED_TO_ZERO";
  if (inst === 0 && min > 0) return "STARTING";

  if (layers.revisionReady === true && layers.instanceActive === true && vllm.reachable === false) {
    const since = cr.lastTransitionAt ? Date.parse(cr.lastTransitionAt) : NaN;
    if (!Number.isNaN(since) && now.getTime() - since > MODEL_LOAD_STUCK_MS) return "DEGRADED";
    return "LOADING";
  }

  if (layers.revisionReady === false && layers.instanceActive === true) return "STARTING";

  if (layers.modelLoaded === true && layers.inferenceFunctional === true) return "READY";

  if (layers.modelLoaded === true && layers.inferenceFunctional !== true) return "IDLE";

  if (
    layers.serviceDeployed == null
    && layers.revisionReady == null
    && layers.instanceActive == null
    && gw.healthOk == null
  ) return "UNKNOWN";

  if (layers.instanceActive === true && layers.modelLoaded === false) return "LOADING";

  return "UNKNOWN";
}

export function buildSnapshot(
  partial: Omit<SystemSnapshot, "phase" | "layers"> & { oomSignals: string[] },
  now = new Date(),
): SystemSnapshot {
  const layers = deriveLayers(partial.cloudRun, partial.vllm, partial.gateway, partial.oomSignals);
  const phase = derivePhase(layers, partial.cloudRun, partial.vllm, partial.gateway, partial.oomSignals, now);
  return { ...partial, layers, phase };
}

export function phaseEmoji(phase: SystemPhase): string {
  switch (phase) {
    case "READY": return "🟢";
    case "STARTING": return "🟡";
    case "LOADING": return "🟠";
    case "IDLE": return "🔵";
    case "SCALED_TO_ZERO": return "⚪";
    case "DEGRADED": return "🟠";
    case "DOWN": return "🔴";
    case "OOM": return "🔴";
    default: return "🟣";
  }
}

export function phaseLabelEs(phase: SystemPhase): string {
  const map: Record<SystemPhase, string> = {
    READY: "Sistema operativo",
    STARTING: "Aprovisionando",
    LOADING: "Cargando modelo",
    IDLE: "Instancia activa sin tráfico reciente",
    SCALED_TO_ZERO: "Escalado a cero",
    DEGRADED: "Degradado",
    DOWN: "No disponible",
    OOM: "Memoria GPU agotada",
    UNKNOWN: "Datos insuficientes",
  };
  return map[phase];
}
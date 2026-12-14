/** Fases públicas del monitor (Telegram / alertas). */
export type SystemPhase =
  | "READY"
  | "STARTING"
  | "LOADING"
  | "IDLE"
  | "SCALED_TO_ZERO"
  | "DEGRADED"
  | "DOWN"
  | "OOM"
  | "UNKNOWN";

export type MonitorProfile = "normal" | "grabacion" | "jurado";

export interface Measurement<T> {
  value: T | null;
  /** ISO; null si nunca se midió. */
  at: string | null;
  /** Origen: gcp | gateway | aws | fixture | N/D */
  source: string;
  note?: string;
}

export interface CloudRunSlice {
  serviceName: string;
  region: string;
  project: string;
  revision: string | null;
  minInstances: number | null;
  maxInstances: number | null;
  activeInstances: number | null;
  /** Revisión lista ≠ GPU lista. */
  revisionReady: boolean | null;
  containerReady: boolean | null;
  lastTransitionAt: string | null;
  provisioningErrors: string[];
}

export interface GpuSlice {
  assigned: boolean | null;
  utilizationPct: Measurement<number>;
  vramUsedPct: Measurement<number>;
  vramUsedMb: Measurement<number>;
  vramTotalMb: Measurement<number>;
  temperatureC: Measurement<number>;
  label: string;
}

export interface VllmSlice {
  reachable: boolean | null;
  tokensPerSec: Measurement<number>;
  running: Measurement<number>;
  waiting: Measurement<number>;
  ttftSec: Measurement<number>;
  lastOkInferenceAt: string | null;
}

export type GcpDeploymentMode = "single" | "dual";

export interface GatewaySlice {
  healthOk: boolean | null;
  healthAt: string | null;
  miniListed: boolean | null;
  nanoListed: boolean | null;
  deploymentMode: GcpDeploymentMode;
  latencyMs: Measurement<number>;
  errorRatePct: Measurement<number>;
  streamingOk: boolean | null;
  gpuStatusState: string | null;
  gpuStatusAt: string | null;
}

export interface CostSlice {
  lastHourMxn: number;
  todayMxn: number;
  observedTotalMxn: number;
  projected24hMxn: number;
  projectedEvalMxn: number | null;
  creditsUsd: number | null;
  autonomyHours: number | null;
  basis: "estimated" | "credits" | "mixed";
}

export interface LayerTruth {
  serviceDeployed: boolean | null;
  revisionReady: boolean | null;
  instanceActive: boolean | null;
  gpuAssigned: boolean | null;
  modelLoaded: boolean | null;
  inferenceFunctional: boolean | null;
  gatewayFunctional: boolean | null;
}

export interface SystemSnapshot {
  at: string;
  profile: MonitorProfile;
  phase: SystemPhase;
  layers: LayerTruth;
  cloudRun: CloudRunSlice;
  gpu: GpuSlice;
  vllm: VllmSlice;
  gateway: GatewaySlice;
  ramPct: Measurement<number>;
  cpuPct: Measurement<number>;
  costs: CostSlice;
  oomSignals: string[];
  permissionGaps: string[];
}

export type AlertSeverity = "info" | "warning" | "critical";

export interface Alert {
  id: string;
  severity: AlertSeverity;
  code: string;
  title: string;
  service: string;
  provider: string;
  region: string;
  detectedAt: string;
  durationSec?: number;
  evidence: string[];
  possibleCause: string;
  recommendedAction: string;
  recovered?: boolean;
  recoveredAt?: string;
}

export interface IncidentRecord extends Alert {
  closedAt: string | null;
}
import type { Settings } from "../config.js";
import { buildSnapshot } from "../domain/state.js";
import type { GpuSlice, MonitorProfile, SystemSnapshot } from "../domain/types.js";
import type { Logger } from "../log.js";
import { AwsProvider } from "../providers/aws.js";
import { fixtureMeasurements, loadFixtureFile, useFixtureMode } from "../providers/fixture.js";
import { GatewayProvider } from "../providers/gateway.js";
import { GcpProvider } from "../providers/gcp.js";
import { computeCosts } from "./costs.js";
import { vllmFromReachability } from "./health.js";
import type { SentinelStore } from "../storage/store.js";

export class Collector {
  private gcp: GcpProvider;
  private gateway: GatewayProvider;
  private aws: AwsProvider;
  private fixtureFile: Awaited<ReturnType<typeof loadFixtureFile>> = null;
  private lastInferenceAt: string | null = null;

  constructor(private s: Settings, private store: SentinelStore, log: Logger) {
    this.gcp = new GcpProvider(s, log);
    this.gateway = new GatewayProvider(s, log);
    this.aws = new AwsProvider(s, log);
  }

  async start() {
    await this.gcp.init();
    this.fixtureFile = await loadFixtureFile(this.s.SENTINEL_FIXTURE_PATH);
  }

  noteInference(at: string) {
    this.lastInferenceAt = at;
  }

  async runProbe(apiKey: string, maxTokens: number) {
    const res = await this.gateway.minimalInference(apiKey, maxTokens);
    if (res.ok) this.noteInference(res.at);
    return res;
  }

  async collect(profile: MonitorProfile): Promise<SystemSnapshot> {
    const [crRes, metrics, gw] = await Promise.all([
      this.gcp.describeCloudRun(),
      this.gcp.metrics(),
      this.gateway.probe(useFixtureMode(this.s), this.fixtureFile),
    ]);
    const permissionGaps = [...crRes.permissionGaps, ...metrics.permissionGaps];
    const fx = useFixtureMode(this.s) ? fixtureMeasurements(this.fixtureFile) : null;
    const vllmReachable = fx
      ? fx.vllmReachable
      : null; // sin sondeo directo a vLLM en producción (evita prender GPU)
    const lastInf = this.lastInferenceAt ?? this.store.lastProbeAt;

    const gpu: GpuSlice = {
      assigned: crRes.cloudRun.activeInstances != null ? crRes.cloudRun.activeInstances > 0 : null,
      utilizationPct: metrics.gpuUtil,
      vramUsedPct: metrics.vramPct,
      vramUsedMb: { value: null, at: null, source: "N/D" },
      vramTotalMb: { value: null, at: null, source: "N/D" },
      temperatureC: { value: null, at: null, source: "N/D", note: "Sin telemetría real" },
      label: this.s.GCP_GPU_LABEL,
    };

    const at = new Date().toISOString();
    this.store.recordGpuSample(at, crRes.cloudRun.activeInstances ?? 0);
    await this.store.flush();

    const partial = {
      at,
      profile,
      cloudRun: crRes.cloudRun,
      gpu,
      vllm: vllmFromReachability(vllmReachable, lastInf),
      gateway: gw,
      ramPct: metrics.ramPct,
      cpuPct: metrics.cpuPct,
      costs: computeCosts(this.s, this.store),
      oomSignals: metrics.oomSignals,
      permissionGaps,
    };
    return buildSnapshot(partial);
  }
}
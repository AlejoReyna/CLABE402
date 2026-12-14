import { GoogleAuth } from "google-auth-library";
import type { Settings } from "../config.js";
import type { CloudRunSlice, Measurement } from "../domain/types.js";
import type { Logger } from "../log.js";
import {
  fixtureCloudRun, fixtureMeasurements, loadFixtureFile, useFixtureMode,
} from "./fixture.js";

const nd = <T>(): Measurement<T> => ({ value: null, at: null, source: "N/D" });

export class GcpProvider {
  private auth: GoogleAuth | null = null;
  private fixtureFile: Awaited<ReturnType<typeof loadFixtureFile>> = null;

  constructor(private s: Settings, private log: Logger) {}

  async init() {
    this.fixtureFile = await loadFixtureFile(this.s.SENTINEL_FIXTURE_PATH);
    if (useFixtureMode(this.s)) return;
    this.auth = new GoogleAuth({
      scopes: [
        "https://www.googleapis.com/auth/cloud-platform.read-only",
        "https://www.googleapis.com/auth/monitoring.read",
      ],
    });
  }

  private async token(): Promise<string | null> {
    if (!this.auth) return null;
    try {
      const client = await this.auth.getClient();
      const t = await client.getAccessToken();
      return t.token ?? null;
    } catch (error) {
      this.log.warn("GCP auth falló", { error: String(error) });
      return null;
    }
  }

  async describeCloudRun(): Promise<{ cloudRun: CloudRunSlice; permissionGaps: string[] }> {
    const gaps: string[] = [];
    if (useFixtureMode(this.s)) {
      return { cloudRun: fixtureCloudRun(this.s, this.fixtureFile), permissionGaps: gaps };
    }
    const project = this.s.GCP_PROJECT!;
    const region = this.s.GCP_REGION;
    const name = `projects/${project}/locations/${region}/services/${this.s.GCP_MINI_SERVICE}`;
    const token = await this.token();
    if (!token) {
      gaps.push("gcp_auth");
      return { cloudRun: { ...fixtureCloudRun(this.s, null), project, region, serviceName: this.s.GCP_MINI_SERVICE }, permissionGaps: gaps };
    }
    try {
      const res = await fetch(`https://run.googleapis.com/v2/${name}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        gaps.push(`cloud_run_${res.status}`);
        return {
          cloudRun: {
            serviceName: this.s.GCP_MINI_SERVICE,
            region,
            project,
            revision: null,
            minInstances: null,
            maxInstances: null,
            activeInstances: null,
            revisionReady: null,
            containerReady: null,
            lastTransitionAt: null,
            provisioningErrors: [`HTTP ${res.status}`],
          },
          permissionGaps: gaps,
        };
      }
      const body = await res.json() as {
        uri?: string;
        latestReadyRevision?: string;
        template?: { scaling?: { minInstanceCount?: number; maxInstanceCount?: number } };
        conditions?: { type?: string; state?: string; lastTransitionTime?: string; message?: string }[];
      };
      const scaling = body.template?.scaling;
      const readyCond = body.conditions?.find((c) => c.type === "Ready");
      const routesReady = body.conditions?.find((c) => c.type === "RoutesReady");
      const instances = await this.instanceCount(token, project, region, gaps);
      const errs = (body.conditions ?? [])
        .filter((c) => c.state === "STATE_FALSE" || c.state === "CONDITION_FAILED")
        .map((c) => `${c.type}: ${c.message ?? c.state}`);
      return {
        cloudRun: {
          serviceName: this.s.GCP_MINI_SERVICE,
          region,
          project,
          revision: body.latestReadyRevision ?? null,
          minInstances: scaling?.minInstanceCount ?? null,
          maxInstances: scaling?.maxInstanceCount ?? null,
          activeInstances: instances,
          revisionReady: readyCond?.state === "CONDITION_SUCCEEDED" ? true : readyCond ? false : null,
          containerReady: routesReady?.state === "CONDITION_SUCCEEDED" ? true : routesReady ? false : null,
          lastTransitionAt: readyCond?.lastTransitionTime ?? null,
          provisioningErrors: errs,
        },
        permissionGaps: gaps,
      };
    } catch (error) {
      gaps.push("cloud_run_fetch");
      this.log.warn("Cloud Run describe error", { error: String(error) });
      return {
        cloudRun: {
          serviceName: this.s.GCP_MINI_SERVICE,
          region,
          project,
          revision: null,
          minInstances: null,
          maxInstances: null,
          activeInstances: null,
          revisionReady: null,
          containerReady: null,
          lastTransitionAt: null,
          provisioningErrors: [],
        },
        permissionGaps: gaps,
      };
    }
  }

  private async instanceCount(token: string, project: string, region: string, gaps: string[]): Promise<number | null> {
    const filter = encodeURIComponent(
      `metric.type="run.googleapis.com/container/instance_count" `
      + `AND resource.labels.service_name="${this.s.GCP_MINI_SERVICE}" `
      + `AND resource.labels.location="${region}"`,
    );
    const url = `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries`
      + `?filter=${filter}&orderBy=end_time desc&pageSize=1`;
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        gaps.push(`monitoring_${res.status}`);
        return null;
      }
      const data = await res.json() as { timeSeries?: { points?: { value?: { int64Value?: string; doubleValue?: number } }[] }[] };
      const point = data.timeSeries?.[0]?.points?.[0]?.value;
      if (!point) return 0;
      const v = point.int64Value != null ? Number(point.int64Value) : point.doubleValue;
      return v == null ? null : v;
    } catch {
      gaps.push("monitoring_fetch");
      return null;
    }
  }

  async metrics(): Promise<{
    ramPct: Measurement<number>;
    cpuPct: Measurement<number>;
    gpuUtil: Measurement<number>;
    vramPct: Measurement<number>;
    oomSignals: string[];
    permissionGaps: string[];
  }> {
    const gaps: string[] = [];
    if (useFixtureMode(this.s)) {
      const fx = fixtureMeasurements(this.fixtureFile, null);
      return {
        ramPct: fx.ramPct,
        cpuPct: fx.cpuPct,
        gpuUtil: fx.gpuUtil,
        vramPct: fx.vramPct,
        oomSignals: fx.oom,
        permissionGaps: gaps,
      };
    }
    const project = this.s.GCP_PROJECT!;
    const token = await this.token();
    if (!token) {
      gaps.push("gcp_auth");
      return { ramPct: nd(), cpuPct: nd(), gpuUtil: nd(), vramPct: nd(), oomSignals: [], permissionGaps: gaps };
    }
    const region = this.s.GCP_REGION;
    const svc = this.s.GCP_MINI_SERVICE;
    const baseFilter = `resource.labels.service_name="${svc}" AND resource.labels.location="${region}"`;
    const [ram, cpu] = await Promise.all([
      this.latestMetric(token, project, `metric.type="run.googleapis.com/container/memory/utilizations" AND ${baseFilter}`, gaps),
      this.latestMetric(token, project, `metric.type="run.googleapis.com/container/cpu/utilizations" AND ${baseFilter}`, gaps),
    ]);
    // GPU accelerator metrics vary by platform; absent → N/D (never zero).
    const gpuUtil = await this.latestMetric(
      token, project,
      `metric.type="run.googleapis.com/accelerator/duty_cycle" AND ${baseFilter}`,
      gaps,
    );
    const vram = await this.latestMetric(
      token, project,
      `metric.type="run.googleapis.com/accelerator/memory/utilization" AND ${baseFilter}`,
      gaps,
    );
    const oomSignals: string[] = [];
    return { ramPct: ram, cpuPct: cpu, gpuUtil, vramPct: vram, oomSignals, permissionGaps: gaps };
  }

  private async latestMetric(
    token: string,
    project: string,
    filter: string,
    gaps: string[],
  ): Promise<Measurement<number>> {
    const url = `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries`
      + `?filter=${encodeURIComponent(filter)}&orderBy=end_time desc&pageSize=1`;
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        gaps.push(`metric_${res.status}`);
        return nd();
      }
      const data = await res.json() as {
        timeSeries?: { points?: { interval?: { endTime?: string }; value?: { doubleValue?: number } }[] }[];
      };
      const series = data.timeSeries?.[0];
      const point = series?.points?.[0];
      if (!point) return nd();
      const val = point.value?.doubleValue;
      if (val == null) return nd();
      return {
        value: Math.round(val * (val <= 1 ? 100 : 1)),
        at: point.interval?.endTime ?? new Date().toISOString(),
        source: "gcp-monitoring",
      };
    } catch {
      gaps.push("metric_fetch");
      return nd();
    }
  }
}
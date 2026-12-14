import { readFile } from "node:fs/promises";
import type { Settings } from "../config.js";
import type { CloudRunSlice, GatewaySlice, Measurement } from "../domain/types.js";

export interface FixtureState {
  cloudRun: Partial<CloudRunSlice>;
  gateway: Partial<GatewaySlice>;
  ramPct?: number;
  cpuPct?: number;
  gpuUtil?: number;
  vramPct?: number;
  vllmReachable?: boolean;
  oom?: string[];
}

const nd = <T>(): Measurement<T> => ({ value: null, at: null, source: "N/D" });

let fixtureOverride: FixtureState | null = null;

export function setFixtureOverride(state: FixtureState | null) {
  fixtureOverride = state;
}

export async function loadFixtureFile(path: string | undefined): Promise<FixtureState | null> {
  if (!path) return null;
  try {
    return JSON.parse(await readFile(path, "utf8")) as FixtureState;
  } catch {
    return null;
  }
}

const baseCr = (s: Settings): CloudRunSlice => ({
  serviceName: s.GCP_MINI_SERVICE,
  region: s.GCP_REGION,
  project: s.GCP_PROJECT ?? "fixture-project",
  revision: "clabe402-mini-00001-fix",
  minInstances: 0,
  maxInstances: 1,
  activeInstances: 0,
  revisionReady: true,
  containerReady: false,
  lastTransitionAt: new Date().toISOString(),
  provisioningErrors: [],
});

export function fixtureCloudRun(s: Settings, file: FixtureState | null): CloudRunSlice {
  const o = fixtureOverride?.cloudRun ?? file?.cloudRun ?? {};
  return { ...baseCr(s), ...o };
}

export function fixtureGateway(s: Settings, file: FixtureState | null): GatewaySlice {
  const now = new Date().toISOString();
  const base: GatewaySlice = {
    healthOk: true,
    healthAt: now,
    miniListed: true,
    nanoListed: false,
    deploymentMode: "single",
    latencyMs: { value: 120, at: now, source: "fixture" },
    errorRatePct: nd(),
    streamingOk: null,
    gpuStatusState: "off",
    gpuStatusAt: now,
  };
  return { ...base, ...(fixtureOverride?.gateway ?? file?.gateway ?? {}) };
}

export function fixtureMeasurements(file: FixtureState | null, override: FixtureState | null = fixtureOverride) {
  const src = override ?? file;
  const now = new Date().toISOString();
  const m = <T>(v: T | undefined): Measurement<T> =>
    v == null ? nd() : { value: v, at: now, source: "fixture" };
  return {
    ramPct: m(src?.ramPct),
    cpuPct: m(src?.cpuPct),
    gpuUtil: m(src?.gpuUtil),
    vramPct: m(src?.vramPct),
    vllmReachable: src?.vllmReachable ?? false,
    oom: src?.oom ?? [],
  };
}

export function useFixtureMode(s: Settings): boolean {
  if (fixtureOverride) return true;
  if (s.SENTINEL_MOCK) return true;
  if (!s.GCP_PROJECT || !s.GOOGLE_APPLICATION_CREDENTIALS) return true;
  return false;
}
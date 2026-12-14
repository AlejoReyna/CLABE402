import assert from "node:assert/strict";
import test from "node:test";
import { buildSnapshot, derivePhase, deriveLayers } from "../src/domain/state.js";
import type { CloudRunSlice, GatewaySlice, VllmSlice } from "../src/domain/types.js";

const cr = (partial: Partial<CloudRunSlice>): CloudRunSlice => ({
  serviceName: "clabe402-mini",
  region: "us-central1",
  project: "p",
  revision: "r1",
  minInstances: 0,
  maxInstances: 1,
  activeInstances: 0,
  revisionReady: true,
  containerReady: true,
  lastTransitionAt: new Date().toISOString(),
  provisioningErrors: [],
  ...partial,
});

const gw = (partial: Partial<GatewaySlice>): GatewaySlice => ({
  healthOk: true,
  healthAt: new Date().toISOString(),
  miniListed: true,
  nanoListed: false,
  deploymentMode: "single",
  latencyMs: { value: 50, at: new Date().toISOString(), source: "test" },
  errorRatePct: { value: null, at: null, source: "N/D" },
  streamingOk: null,
  gpuStatusState: "off",
  gpuStatusAt: new Date().toISOString(),
  ...partial,
});

const vllm = (partial: Partial<VllmSlice>): VllmSlice => ({
  reachable: false,
  tokensPerSec: { value: null, at: null, source: "N/D" },
  running: { value: null, at: null, source: "N/D" },
  waiting: { value: null, at: null, source: "N/D" },
  ttftSec: { value: null, at: null, source: "N/D" },
  lastOkInferenceAt: null,
  ...partial,
});

test("reconoce GPU apagada sin confundir revisión lista", () => {
  const layers = deriveLayers(cr({ activeInstances: 0, revisionReady: true }), vllm({}), gw({}), []);
  assert.equal(layers.revisionReady, true);
  assert.equal(layers.instanceActive, false);
  const phase = derivePhase(layers, cr({ activeInstances: 0 }), vllm({}), gw({}), [], new Date());
  assert.equal(phase, "SCALED_TO_ZERO");
});

test("distingue modelo funcional de instancia encendida", () => {
  const layers = deriveLayers(
    cr({ activeInstances: 1 }),
    vllm({ reachable: true, lastOkInferenceAt: new Date().toISOString() }),
    gw({}),
    [],
  );
  const phase = derivePhase(layers, cr({ activeInstances: 1 }), vllm({ reachable: true, lastOkInferenceAt: "x" }), gw({}), [], new Date());
  assert.equal(phase, "READY");
});

test("gateway caído → DOWN", () => {
  const snap = buildSnapshot({
    at: new Date().toISOString(),
    profile: "normal",
    cloudRun: cr({ activeInstances: 0 }),
    gpu: { assigned: false, utilizationPct: { value: null, at: null, source: "N/D" }, vramUsedPct: { value: null, at: null, source: "N/D" }, vramUsedMb: { value: null, at: null, source: "N/D" }, vramTotalMb: { value: null, at: null, source: "N/D" }, temperatureC: { value: null, at: null, source: "N/D" }, label: "GPU" },
    vllm: vllm({}),
    gateway: gw({ healthOk: false }),
    ramPct: { value: null, at: null, source: "N/D" },
    cpuPct: { value: null, at: null, source: "N/D" },
    costs: { lastHourMxn: 0, todayMxn: 0, observedTotalMxn: 0, projected24hMxn: 0, projectedEvalMxn: null, creditsUsd: null, autonomyHours: null, basis: "estimated" },
    oomSignals: [],
    permissionGaps: [],
  });
  assert.equal(snap.phase, "DOWN");
});
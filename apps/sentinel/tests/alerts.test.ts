import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { buildSnapshot } from "../src/domain/state.js";
import { AlertEngine } from "../src/monitoring/alerts.js";
import { SentinelStore } from "../src/storage/store.js";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";

test("alerta ante gateway caído y deduplicación por cooldown", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sentinel-"));
  const store = new SentinelStore(dir);
  await store.whenReady();
  const s = loadConfig({ SENTINEL_MOCK: "1", ALERT_COOLDOWN_SEC: "600", ALERT_FAIL_STREAK: "2" });
  const engine = new AlertEngine(s, store);
  const snap = buildSnapshot({
    at: new Date().toISOString(),
    profile: "grabacion",
    cloudRun: {
      serviceName: "clabe402-mini", region: "us-central1", project: "p", revision: "r", minInstances: 1, maxInstances: 1,
      activeInstances: 0, revisionReady: true, containerReady: false, lastTransitionAt: new Date().toISOString(), provisioningErrors: [],
    },
    gpu: { assigned: false, utilizationPct: { value: null, at: null, source: "N/D" }, vramUsedPct: { value: null, at: null, source: "N/D" }, vramUsedMb: { value: null, at: null, source: "N/D" }, vramTotalMb: { value: null, at: null, source: "N/D" }, temperatureC: { value: null, at: null, source: "N/D" }, label: "x" },
    vllm: { reachable: false, tokensPerSec: { value: null, at: null, source: "N/D" }, running: { value: null, at: null, source: "N/D" }, waiting: { value: null, at: null, source: "N/D" }, ttftSec: { value: null, at: null, source: "N/D" }, lastOkInferenceAt: null },
    gateway: { healthOk: false, healthAt: new Date().toISOString(), miniListed: true, nanoListed: false, deploymentMode: "single", latencyMs: { value: null, at: null, source: "N/D" }, errorRatePct: { value: null, at: null, source: "N/D" }, streamingOk: null, gpuStatusState: null, gpuStatusAt: null },
    ramPct: { value: null, at: null, source: "N/D" },
    cpuPct: { value: null, at: null, source: "N/D" },
    costs: { lastHourMxn: 0, todayMxn: 0, observedTotalMxn: 0, projected24hMxn: 0, projectedEvalMxn: null, creditsUsd: null, autonomyHours: null, basis: "estimated" },
    oomSignals: [],
    permissionGaps: [],
  });
  const bad = { ...snap, gateway: { ...snap.gateway, healthOk: false } };
  const a1 = engine.evaluate(bad, "grabacion", false);
  assert.equal(a1.some((x) => x.code === "gateway_down"), false);
  const a2 = engine.evaluate(bad, "grabacion", false);
  assert.equal(a2.some((x) => x.code === "gateway_down"), true);
  const a3 = engine.evaluate(bad, "grabacion", false);
  assert.equal(a3.filter((x) => x.code === "gateway_down").length, 0);
  await store.flush();
  await rm(dir, { recursive: true, force: true });
});
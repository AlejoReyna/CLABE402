import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { loadConfig } from "../src/config.js";
import { Collector } from "../src/monitoring/collector.js";
import { SentinelStore } from "../src/storage/store.js";
import { setFixtureOverride } from "../src/providers/fixture.js";
import { createLogger } from "../src/log.js";

test("colección en modo fixture y persistencia tras reinicio", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "sentinel-int-"));
  setFixtureOverride({
    cloudRun: { activeInstances: 1, minInstances: 1 },
    gateway: { healthOk: true },
    vllmReachable: true,
  });
  const s = loadConfig({ SENTINEL_MOCK: "1", SENTINEL_DATA_DIR: dir, GATEWAY_ORIGIN: "https://example.com" });
  const store = new SentinelStore(dir);
  await store.whenReady();
  const log = createLogger(s);
  const collector = new Collector(s, store, log);
  await collector.start();
  collector.noteInference(new Date().toISOString());
  const snap = await collector.collect("normal");
  assert.equal(snap.cloudRun.activeInstances, 1);
  assert.equal(snap.phase, "READY");
  const store2 = new SentinelStore(dir);
  await store2.whenReady();
  assert.ok(store2.gpuSamples.length > 0);
  setFixtureOverride(null);
  await store.flush();
  await rm(dir, { recursive: true, force: true });
});
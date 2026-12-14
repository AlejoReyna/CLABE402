/**
 * Simulación local: fixture con gateway caído → fase DOWN.
 *   pnpm --filter @clabe402/sentinel simulate
 */
import { loadConfig } from "../src/config.js";
import { Collector } from "../src/monitoring/collector.js";
import { SentinelStore } from "../src/storage/store.js";
import { setFixtureOverride } from "../src/providers/fixture.js";
import { createLogger } from "../src/log.js";
import { AlertEngine } from "../src/monitoring/alerts.js";

const s = loadConfig({ ...process.env, SENTINEL_MOCK: "1", SENTINEL_DATA_DIR: "./data-sim" });
setFixtureOverride({ gateway: { healthOk: false }, cloudRun: { activeInstances: 0 } });
const store = new SentinelStore(s.SENTINEL_DATA_DIR);
await store.whenReady();
const collector = new Collector(s, store, createLogger(s));
await collector.start();
const snap = await collector.collect("grabacion");
const alerts = new AlertEngine(s, store);
const fired = alerts.evaluate(snap, "grabacion", false);
console.log(JSON.stringify({ phase: snap.phase, alerts: fired.map((a) => a.code) }, null, 2));
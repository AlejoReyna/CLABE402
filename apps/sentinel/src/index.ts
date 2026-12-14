import { mkdir } from "node:fs/promises";
import { loadConfig } from "./config.js";
import { createLogger } from "./log.js";
import { AlertEngine } from "./monitoring/alerts.js";
import { Collector } from "./monitoring/collector.js";
import { SentinelStore } from "./storage/store.js";
import { createBot, type MonitorRuntime } from "./telegram/bot.js";

const settings = loadConfig(process.env);
const log = createLogger(settings);

async function main() {
  await mkdir(settings.SENTINEL_DATA_DIR, { recursive: true });
  const store = new SentinelStore(settings.SENTINEL_DATA_DIR);
  await store.whenReady();
  const collector = new Collector(settings, store, log);
  await collector.start();
  const alerts = new AlertEngine(settings, store);
  const runtime: MonitorRuntime = {
    profile: settings.SENTINEL_PROFILE,
    lastSnapshot: null,
  };

  if (!settings.TELEGRAM_BOT_TOKEN) {
    log.error("TELEGRAM_BOT_TOKEN ausente; modo solo consola (una muestra)");
    runtime.lastSnapshot = await collector.collect(runtime.profile);
    log.info("snapshot", { phase: runtime.lastSnapshot.phase });
    return;
  }

  const { startLoop } = createBot(settings, log, store, collector, alerts, runtime);
  await startLoop();
}

main().catch((error) => {
  console.error(JSON.stringify({ level: "error", msg: "fatal", error: String(error) }));
  process.exit(1);
});
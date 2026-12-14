#!/usr/bin/env node
/**
 * Guardia read-only compatible con Clabe402 Sentinel.
 * No modifica Cloud Run ni enciende GPUs. Salida JSON por stdout; exit 1 si --strict y hay fallo.
 *
 *   node scripts/guardia.mjs
 *   GUARDIA_PROFILE=jurado node scripts/guardia.mjs --strict
 */
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

const origin = (process.env.GUARDIA_GATEWAY ?? process.env.GATEWAY_ORIGIN ?? "https://www.clabe402.xyz").replace(/\/$/, "");
const profile = process.env.GUARDIA_PROFILE ?? "normal";
const strict = process.argv.includes("--strict");
const ventanaPath = process.env.VENTANA_FILE ?? path.join(process.cwd(), "data", "ventana-mini.json");

async function loadVentana() {
  try {
    return JSON.parse(await readFile(ventanaPath, "utf8"));
  } catch {
    return null;
  }
}

async function probe(pathname, parseJson = false) {
  const t0 = Date.now();
  try {
    const res = await fetch(`${origin}${pathname}`, { signal: AbortSignal.timeout(10_000) });
    const body = parseJson && res.ok ? await res.json() : undefined;
    return { ok: res.ok, status: res.status, ms: Date.now() - t0, body };
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - t0, error: String(error) };
  }
}

const ventana = await loadVentana();
const health = await probe("/health");
const gpu = await probe("/v1/gpu/status", true);

const report = {
  at: new Date().toISOString(),
  profile,
  origin,
  health: { ok: health.ok, status: health.status, ms: health.ms },
  gpu: { ok: gpu.ok, state: gpu.body?.state ?? null, checked_at: gpu.body?.checked_at ?? null },
  ventana,
};

const line = JSON.stringify(report);
console.log(line);
const logDir = path.join(process.cwd(), "data");
await mkdir(logDir, { recursive: true });
await appendFile(path.join(logDir, "guardia.log.jsonl"), line + "\n");

const juradoFail = strict && profile === "jurado" && gpu.body?.state === "off";
process.exit(!health.ok || juradoFail ? 1 : 0);
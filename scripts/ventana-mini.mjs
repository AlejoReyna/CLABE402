#!/usr/bin/env node
/**
 * Define la ventana protegida del modelo Mini (evaluación / jurado).
 * Escribe data/ventana-mini.json y variables para Sentinel (.env.local).
 *
 *   node scripts/ventana-mini.mjs --inicio 2026-12-14T08:00:00-06:00 --fin 2026-12-14T23:59:00-06:00 --min 1
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const inicio = arg("--inicio") ?? process.env.VENTANA_INICIO;
const fin = arg("--fin") ?? process.env.VENTANA_FIN;
const min = Number(arg("--min") ?? process.env.VENTANA_MIN_INSTANCES ?? "1");

if (!inicio || !fin) {
  console.error("Uso: node scripts/ventana-mini.mjs --inicio ISO --fin ISO [--min 1]");
  process.exit(2);
}

const payload = { inicio, fin, minInstances: min, updatedAt: new Date().toISOString() };
const dir = path.join(process.cwd(), "data");
await mkdir(dir, { recursive: true });
const file = path.join(dir, "ventana-mini.json");
await writeFile(file, JSON.stringify(payload, null, 2));
console.log(`Ventana guardada en ${file}`);
console.log(`VENTANA_INICIO=${inicio}`);
console.log(`VENTANA_FIN=${fin}`);
console.log(`VENTANA_MIN_INSTANCES=${min}`);
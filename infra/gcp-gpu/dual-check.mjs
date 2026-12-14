#!/usr/bin/env node
/**
 * Verifica visibilidad de Mini (y opcionalmente Nano) en el gateway sin inferencia de pago.
 *   GATEWAY_ORIGIN=https://www.clabe402.xyz node infra/gcp-gpu/dual-check.mjs
 *   DUAL_CHECK_NANO=1 GATEWAY_NANO_ID=qwen3-1.7b ...
 */
const origin = (process.env.GATEWAY_ORIGIN ?? "https://www.clabe402.xyz").replace(/\/$/, "");
const miniId = process.env.GATEWAY_MINI_ID ?? "gemma-4-26b";
const nanoId = process.env.GATEWAY_NANO_ID ?? "qwen3-1.7b";
const expectNano = process.env.DUAL_CHECK_NANO === "1";

const res = await fetch(`${origin}/v1/public/chat-models`, { signal: AbortSignal.timeout(12_000) });
if (!res.ok) {
  console.error(JSON.stringify({ ok: false, step: "chat-models", status: res.status }));
  process.exit(1);
}
const data = await res.json();
const ids = (data.models ?? []).map((m) => m.id);
const report = {
  ok: true,
  origin,
  miniListed: ids.includes(miniId),
  nanoListed: ids.includes(nanoId),
  ids,
  productionNote: expectNano
    ? "dual esperado en catálogo"
    : "producción dic 2026: solo Mini en tráfico; Nano no requerido en catálogo",
};
if (!report.miniListed) report.ok = false;
if (expectNano && !report.nanoListed) report.ok = false;
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
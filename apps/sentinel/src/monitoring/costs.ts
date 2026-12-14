import type { Settings } from "../config.js";
import type { CostSlice } from "../domain/types.js";
import type { SentinelStore } from "../storage/store.js";

function samplesInWindow(samples: { at: string; instances: number }[], hours: number): number {
  const cutoff = Date.now() - hours * 3600 * 1000;
  let minutesOn = 0;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1]!;
    const cur = samples[i]!;
    const t0 = Date.parse(prev.at);
    const t1 = Date.parse(cur.at);
    if (t1 < cutoff || Number.isNaN(t0) || Number.isNaN(t1)) continue;
    if (prev.instances > 0) minutesOn += (t1 - t0) / 60_000;
  }
  return minutesOn;
}

export function computeCosts(s: Settings, store: SentinelStore): CostSlice {
  const samples = store.gpuSamples;
  const usdH = s.COST_GCP_MINI_USD_H;
  const mxnH = usdH * s.USD_TO_MXN;
  const lastHourMin = samplesInWindow(samples, 1);
  const todayMin = samplesInWindow(samples, 24);
  const lastHourMxn = (lastHourMin / 60) * mxnH;
  const todayMxn = (todayMin / 60) * mxnH;
  const observed = store.spendObservedMxn + todayMxn;
  const projected24hMxn = mxnH * 24;
  const credits = s.GCP_CREDITS_USD_REMAINING ?? null;
  let autonomyHours: number | null = null;
  if (credits != null) {
    autonomyHours = credits / s.COST_GCP_CONSERVATIVE_USD_H;
  }
  return {
    lastHourMxn: Math.round(lastHourMxn * 100) / 100,
    todayMxn: Math.round(todayMxn * 100) / 100,
    observedTotalMxn: Math.round(observed * 100) / 100,
    projected24hMxn: Math.round(projected24hMxn * 100) / 100,
    projectedEvalMxn: null,
    creditsUsd: credits,
    autonomyHours: autonomyHours != null ? Math.round(autonomyHours) : null,
    basis: credits != null ? "mixed" : "estimated",
  };
}
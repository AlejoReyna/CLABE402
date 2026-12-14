import type { Settings } from "../config.js";
import { inProtectedWindow } from "../config.js";
import type { CloudRunSlice, SystemSnapshot } from "../domain/types.js";

export function healthNotes(s: Settings, snap: SystemSnapshot): string[] {
  const notes: string[] = [];
  if (snap.permissionGaps.length) {
    notes.push(`Permisos/datos: ${snap.permissionGaps.join(", ")}`);
  }
  if (inProtectedWindow(s) && (snap.cloudRun.minInstances ?? 0) < s.VENTANA_MIN_INSTANCES) {
    notes.push("Mínimo de instancias por debajo de la ventana protegida.");
  }
  if (snap.cloudRun.revisionReady && !snap.vllm.reachable) {
    notes.push("Revisión lista pero el modelo aún no responde (no confundir con GPU lista).");
  }
  return notes;
}

export function vllmFromReachability(
  reachable: boolean | null,
  lastInferenceAt: string | null,
): import("../domain/types.js").VllmSlice {
  const nd = { value: null, at: null, source: "N/D" as const };
  return {
    reachable,
    tokensPerSec: nd,
    running: nd,
    waiting: nd,
    ttftSec: nd,
    lastOkInferenceAt: lastInferenceAt,
  };
}

export function summarizeCloudRun(cr: CloudRunSlice): string {
  const parts = [
    `activas=${cr.activeInstances ?? "N/D"}`,
    `mín=${cr.minInstances ?? "N/D"}`,
    `rev=${cr.revision ?? "N/D"}`,
  ];
  return parts.join(" · ");
}
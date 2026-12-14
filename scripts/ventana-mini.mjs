// Ejecutar cada 5 min en un runner independiente. Sin --apply solo consulta.
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";
import { windowActive } from "./guardia.mjs";

const { values: { plan, apply, reset } } = parseArgs({ options: {
  plan: { type: "string" }, apply: { type: "boolean" }, reset: { type: "boolean" },
} });
if (reset ? plan : !["full", "day"].includes(plan)) throw Error("Usa --plan full, --plan day o --reset");
const project = process.env.GCP_PROJECT;
if (!project || !/^[a-z][a-z0-9-]{4,60}$/.test(project)) throw Error("Falta GCP_PROJECT válido");
function run(action, ...args) {
  return execFileSync("gcloud", ["run", "services", action, "clabe402-mini",
    "--project=" + project, "--region=us-central1", "--quiet", ...args],
    { encoding: "utf8", timeout: 120000, maxBuffer: 2000000 });
}
function inspect() {
  const s = JSON.parse(run("describe", "--format=json"));
  const t = s.spec.template;
  const limits = t.spec.containers[0].resources.limits;
  const min = Number(s.metadata.annotations["run.googleapis.com/minScale"] ?? 0);
  if (![0, 1].includes(min) || Number(t.metadata.annotations["autoscaling.knative.dev/minScale"] ?? 0) !== 0 ||
    t.metadata.annotations["autoscaling.knative.dev/maxScale"] !== "1" ||
    t.spec.nodeSelector["run.googleapis.com/accelerator"] !== "nvidia-rtx-pro-6000" ||
    limits["nvidia.com/gpu"] !== "0.5" || limits.cpu !== "10" || limits.memory !== "40Gi" ||
    s.status.traffic.length !== 1 || s.status.traffic[0].percent !== 100 ||
    s.status.traffic[0].revisionName !== s.status.latestReadyRevisionName) {
    throw Error("Cambió la configuración de Mini. Revisar antes de ajustar el mínimo.");
  }
  return min;
}
const now = Date.now();
const current = inspect();
const desired = reset ? 0 : windowActive(now, plan) ? 1 : 0;
console.log(JSON.stringify({ current, desired, apply: !!apply, at: new Date(now).toISOString() }));
if (apply && desired !== current) {
  if (!reset && (now < Date.parse("2026-12-15T22:00:00-06:00") || now >= Date.parse("2026-12-20T01:00:00-06:00"))) {
    throw Error("Fuera de operación. Para quitar el mínimo usa --reset --apply.");
  }
  run("update", "--min=" + desired, "--format=none");
  if (inspect() !== desired) throw Error("No se confirmó el mínimo solicitado");
}

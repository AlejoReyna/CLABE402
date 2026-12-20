import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { projectId } from "./policy.mjs";

const basename = s => s?.split("/").at(-1);
function owned(r) {
  return r.labels?.workload === "clabe402-spot" && r.labels.phase === "pilot"
    && /^mini-spot-\d{4}-\d{2}-\d{2}$/.test(r.name) && /^us-east4-[abc]$/.test(basename(r.zone));
}

export function inspectCloud(run, operation, project) {
  projectId(project);
  const projectInfo = run("projects", "describe", project);
  if (projectInfo.projectId !== project || projectInfo.labels?.activation !== "locked" ||
      projectInfo.labels?.workload !== "clabe402-spot") throw new Error("No es el proyecto aislado bloqueado");
  if (!["stop", "status", "verify"].includes(operation)) throw new Error("Operación desconocida");
  const compute = (...args) => run("compute", ...args, "--project=" + project);
  const list = kind => compute(kind, "list");
  if (operation === "stop") {
    for (const vm of list("instances").filter(owned)) {
      const zone = "--zone=" + basename(vm.zone);
      const current = compute("instances", "describe", vm.name, zone);
      if (!vm.id || !owned(current) || current.id !== vm.id || basename(current.machineType) !== "g2-standard-4" ||
          current.scheduling?.provisioningModel !== "SPOT" || current.disks?.length !== 1 ||
          current.disks[0].boot !== true || current.disks[0].autoDelete !== true ||
          basename(current.disks[0].source) !== current.name)
        throw new Error("La instancia no coincide con el piloto");
      const boot = compute("disks", "describe", current.name, zone);
      if (!owned(boot) || basename(boot.type) !== "pd-balanced" || Number(boot.sizeGb) !== 100)
        throw new Error("El disco de arranque no coincide con el piloto");
      compute("instances", "delete", vm.name, zone);
    }
    // No tratar discos como huérfanos mientras queden VM sin identificar
    // o Google todavía esté procesando su eliminación.
    if (list("instances").length) throw new Error("Quedan instancias pendientes de identificar o eliminar");
    for (const disk of list("disks").filter(owned)) {
      const zone = "--zone=" + basename(disk.zone);
      const current = compute("disks", "describe", disk.name, zone);
      if (!disk.id || !owned(current) || current.id !== disk.id || current.users?.length ||
          basename(current.type) !== "pd-balanced" || Number(current.sizeGb) !== 100)
        throw new Error("Se conservó un disco no reconocido");
      compute("disks", "delete", disk.name, zone);
    }
  }
  const counts = Object.fromEntries(["instances", "disks", "addresses"].map(kind => [kind, list(kind).length]));
  console.log("Inventario del proyecto aislado", counts);
  if (operation !== "status" && Object.values(counts).some(n => n !== 0))
    throw new Error("Hay recursos pendientes. No se eliminan recursos sin identificar.");
  if (operation !== "stop") {
    const { quotas } = compute("regions", "describe", "us-east4");
    const relevant = quotas.filter(q => /L4_GPUS|CPUS$|SSD_TOTAL_GB/.test(q.metric));
    const l4 = relevant.find(q => q.metric === "PREEMPTIBLE_NVIDIA_L4_GPUS")
      ?? relevant.find(q => q.metric === "NVIDIA_L4_GPUS");
    console.log("Cuotas regionales", relevant.filter(q => /L4_GPUS|^CPUS$|^SSD_TOTAL_GB/.test(q.metric)));
    if (!l4 || l4.limit - l4.usage < 1)
      console.warn("::warning::Sin cuota L4 comprobada en us-east4. El piloto sigue bloqueado.");
  }
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = (...args) => {
    const output = execFileSync("gcloud", [...args, "--quiet", "--format=json"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: 180000 });
    return output.trim() ? JSON.parse(output) : null;
  };
  inspectCloud(run, process.argv[2], process.env.TF_VAR_project_id);
}

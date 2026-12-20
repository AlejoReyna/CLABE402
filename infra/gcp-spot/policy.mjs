import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const services = ["compute.googleapis.com", "iam.googleapis.com", "billingbudgets.googleapis.com"];
const expected = new Set([
  "google_project.spot", "google_billing_budget.mini", "google_compute_network.private",
  "google_compute_subnetwork.virginia", "google_compute_region_instance_template.pilot",
  "google_project_iam_custom_role.guard", "google_service_account.guard", "google_project_iam_member.guard",
  "google_service_account_iam_member.operations",
  ...services.map(api => 'google_project_service.api["' + api + '"]'),
]);

export function projectId(value) {
  if (!/^clabe402-spot-[a-z0-9]{5,16}$/.test(value)) throw new Error("Proyecto Spot no válido");
  return value;
}

export function inspect(plan, project) {
  projectId(project);
  if (plan.errored || plan.complete !== true || plan.deferred_changes?.length)
    throw new Error("Plan incompleto");
  const remaining = new Set(expected);
  for (const { address, change } of plan.resource_changes) {
    if (!remaining.delete(address)) throw new Error("Recurso fuera de alcance: " + address);
    const { after, before } = change;
    const template = address === "google_compute_region_instance_template.pilot";
    const action = change.actions.join(",");
    if (!["create", "no-op", "update"].includes(action) && !(template && action === "create,delete"))
      throw new Error("Cambio destructivo en " + address);
    if (address === "google_project.spot") {
      if (after.project_id !== project || after.auto_create_network !== false ||
          after.labels?.activation !== "locked" || after.deletion_policy !== "PREVENT" ||
          (before && before.billing_account !== after.billing_account)) throw new Error("Proyecto o facturación no válidos");
    } else if (address === "google_service_account_iam_member.operations") {
      if (after.role !== "roles/iam.workloadIdentityUser" || after.member !== plan.variables.operations_principal.value)
        throw new Error("Federación fuera de política");
    } else if (address === "google_billing_budget.mini") {
      if (after.amount?.[0]?.specified_amount?.[0]?.currency_code !== "MXN" ||
          after.budget_filter?.[0]?.credit_types_treatment !== "EXCLUDE_ALL_CREDITS" ||
          after.threshold_rules?.length !== 3) throw new Error("Presupuesto inválido");
      if (before && JSON.stringify(before.budget_filter[0].custom_period) !==
          JSON.stringify(after.budget_filter[0].custom_period)) throw new Error("No se puede renovar el período");
    } else if (after.project !== project) throw new Error("Destino incorrecto en " + address);
    if (address === "google_project_iam_custom_role.guard" &&
        !after.permissions.every(p => /\.(get|list|delete)$/.test(p))) throw new Error("Permisos no permitidos");
    if (template) {
      const s = after.scheduling?.[0];
      if (after.region !== "us-east4" || after.machine_type !== "g2-standard-4" ||
          after.metadata?.activation !== "locked" || s?.provisioning_model !== "SPOT" ||
          s.instance_termination_action !== "DELETE" || s.automatic_restart !== false ||
          Number(s.max_run_duration?.[0]?.seconds) !== 1800 || after.disk?.length !== 1 ||
          !after.disk[0].auto_delete || after.disk[0].disk_size_gb !== 100 ||
          after.guest_accelerator?.[0]?.type !== "nvidia-l4" || after.guest_accelerator[0].count !== 1 ||
          after.service_account?.length) throw new Error("Plantilla fuera de política");
    }
  }
  if (remaining.size) throw new Error("Faltan protecciones: " + [...remaining].join(", "));
  return expected.size;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(inspect(JSON.parse(readFileSync(0, "utf8")), process.env.TF_VAR_project_id),
    "recursos autorizados. Creación de VM bloqueada.");
}

mock_provider "google" {}

variables {
  operations_principal = "principalSet://iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/example/attribute.repository_id/123456789"
  project_id           = "clabe402-spot-local"
  billing_account      = "000000-000000-000000"
  boot_image           = "projects/deeplearning-platform-release/global/images/test-only"
  start_date           = "2026-12-19"
  mxn_per_usd          = 19.65
}

run "locked" {
  command = plan
  assert {
    condition = (
      google_compute_region_instance_template.pilot.machine_type == "g2-standard-4" &&
      google_compute_region_instance_template.pilot.metadata.activation == "locked" &&
      google_compute_region_instance_template.pilot.scheduling[0].instance_termination_action == "DELETE" &&
      google_compute_region_instance_template.pilot.scheduling[0].max_run_duration[0].seconds == 1800 &&
      google_compute_region_instance_template.pilot.scheduling[0].provisioning_model == "SPOT" &&
      google_compute_region_instance_template.pilot.disk[0].auto_delete &&
      google_compute_region_instance_template.pilot.disk[0].disk_size_gb == 100 &&
      google_compute_region_instance_template.pilot.region == "us-east4" &&
      google_compute_region_instance_template.pilot.guest_accelerator[0].type == "nvidia-l4" &&
      !google_compute_network.private.auto_create_subnetworks
    )
    error_message = "Plantilla insegura"
  }
  assert {
    condition = (
      length(google_billing_budget.mini.threshold_rules) == 3 &&
      google_billing_budget.mini.amount[0].specified_amount[0].currency_code == "MXN" &&
      tonumber(google_billing_budget.mini.amount[0].specified_amount[0].units) == 982 &&
      google_billing_budget.mini.budget_filter[0].credit_types_treatment == "EXCLUDE_ALL_CREDITS" &&
      google_billing_budget.mini.budget_filter[0].custom_period[0].end_date[0].day == 18 &&
      alltrue([for p in google_project_iam_custom_role.guard.permissions : can(regex("\\.(list|get|delete)$", p))])
    )
    error_message = "Cambió el presupuesto bruto o se ampliaron permisos."
  }
}
run "refuse_main_project" {
  command = plan
  variables { project_id = "proyecto-principal" }
  expect_failures = [var.project_id]
}

# El controlador no tiene permisos para iniciar ni crear recursos.
resource "google_service_account" "guard" {
  project      = google_project.spot.project_id
  account_id   = "mini-spot-guard"
  display_name = "Clabe402 Spot - inventario y apagado"
  depends_on   = [google_project_service.api]
}
resource "google_project_iam_custom_role" "guard" {
  role_id = "miniSpotGuard"
  project = google_project.spot.project_id
  title   = "Clabe402 Spot cleanup"
  permissions = [
    "compute.instances.list", "compute.instances.get", "compute.instances.delete",
    "compute.disks.list", "compute.disks.get", "compute.disks.delete",
    "compute.addresses.list", "compute.zoneOperations.get", "compute.regions.get",
    "resourcemanager.projects.get"
  ]
  depends_on = [google_project_service.api]
}
resource "google_project_iam_member" "guard" {
  project = google_project.spot.project_id
  role    = google_project_iam_custom_role.guard.name
  member  = "serviceAccount:${google_service_account.guard.email}"
}

resource "google_service_account_iam_member" "operations" {
  service_account_id = google_service_account.guard.name
  role               = "roles/iam.workloadIdentityUser"
  member             = var.operations_principal
}

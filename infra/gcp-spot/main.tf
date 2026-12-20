# La plantilla nunca crea una instancia. No hay MIG, scheduler ni dirección reservada.
resource "google_project" "spot" {
  project_id          = var.project_id
  name                = "Clabe402 Mini Spot"
  billing_account     = var.billing_account
  folder_id           = var.folder_id
  auto_create_network = false
  deletion_policy     = "PREVENT"
  labels              = { workload = "clabe402-spot", activation = "locked" }
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_project_service" "api" {
  for_each           = toset(["compute.googleapis.com", "iam.googleapis.com", "billingbudgets.googleapis.com"])
  project            = google_project.spot.project_id
  service            = each.key
  disable_on_destroy = false
}

resource "google_compute_network" "private" {
  name                    = "mini-spot"
  project                 = google_project.spot.project_id
  auto_create_subnetworks = false
  depends_on              = [google_project_service.api, google_billing_budget.mini]
}

resource "google_compute_subnetwork" "virginia" {
  name          = "mini-spot-east4"
  project       = google_project.spot.project_id
  region        = "us-east4"
  ip_cidr_range = "10.82.0.0/24"
  network       = google_compute_network.private.id
}

resource "google_compute_region_instance_template" "pilot" {
  project      = google_project.spot.project_id
  region       = "us-east4"
  name_prefix  = "mini-spot-pilot-"
  machine_type = "g2-standard-4"
  labels       = { workload = "clabe402-spot", phase = "pilot" }
  # Sin cuenta de servicio, llaves, reglas de entrada ni endpoints públicos.
  metadata                = { block-project-ssh-keys = "true", activation = "locked" }
  metadata_startup_script = file("${path.module}/startup.sh")
  guest_accelerator {
    type  = "nvidia-l4"
    count = 1
  }
  disk {
    source_image = var.boot_image
    boot         = true
    auto_delete  = true
    disk_type    = "pd-balanced"
    disk_size_gb = 100
    labels       = { workload = "clabe402-spot", phase = "pilot" }
  }
  network_interface {
    subnetwork = google_compute_subnetwork.virginia.self_link
    access_config {}
  }
  scheduling {
    provisioning_model          = "SPOT"
    preemptible                 = true
    automatic_restart           = false
    on_host_maintenance         = "TERMINATE"
    instance_termination_action = "DELETE"
    max_run_duration {
      seconds = 1800
    }
  }
  lifecycle {
    create_before_destroy = true
  }
}

output "pilot_template" {
  value = google_compute_region_instance_template.pilot.name
}

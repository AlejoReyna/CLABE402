locals {
  start = split("-", var.start_date)
  end   = split("-", formatdate("YYYY-MM-DD", timeadd("${var.start_date}T00:00:00Z", "720h")))
}

resource "google_billing_budget" "mini" {
  billing_account = var.billing_account
  display_name    = "Clabe402 L4 Spot - 30 días - ${var.project_id}"
  budget_filter {
    projects               = ["projects/${google_project.spot.number}"]
    credit_types_treatment = "EXCLUDE_ALL_CREDITS"
    custom_period {
      start_date {
        year  = tonumber(local.start[0])
        month = tonumber(local.start[1])
        day   = tonumber(local.start[2])
      }
      end_date {
        year  = tonumber(local.end[0])
        month = tonumber(local.end[1])
        day   = tonumber(local.end[2])
      }
    }
  }
  # Avisos por correo a los destinatarios predeterminados de Cloud Billing.
  amount {
    specified_amount {
      currency_code = "MXN"
      units         = floor(50 * var.mxn_per_usd)
    }
  }
  dynamic "threshold_rules" {
    for_each = [0.6, 0.9, 1.0]
    content {
      threshold_percent = threshold_rules.value
      spend_basis       = "CURRENT_SPEND"
    }
  }
  depends_on = [google_project_service.api]
}

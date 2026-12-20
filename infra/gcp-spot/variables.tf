variable "operations_principal" {
  type = string
  validation {
    condition     = can(regex("^principalSet://iam[.]googleapis[.]com/projects/[0-9]+/locations/global/workloadIdentityPools/[a-z0-9-]+/attribute[.]repository_id/[0-9]+$", var.operations_principal))
    error_message = "La identidad federada debe estar limitada al repositorio."
  }
}

variable "project_id" {
  type = string
  validation {
    condition     = can(regex("^clabe402-spot-[a-z0-9]{5,16}$", var.project_id))
    error_message = "Se requiere un proyecto nuevo y exclusivo clabe402-spot-…"
  }
}

variable "billing_account" {
  type      = string
  sensitive = true
  validation {
    condition     = can(regex("^[A-Z0-9]{6}-[A-Z0-9]{6}-[A-Z0-9]{6}$", var.billing_account))
    error_message = "Identificador de facturación inválido."
  }
}

variable "folder_id" {
  type    = string
  default = null
  validation {
    condition     = var.folder_id == null || can(regex("^[0-9]+$", var.folder_id))
    error_message = "Usa el número de carpeta o déjalo sin definir."
  }
}

variable "start_date" {
  description = "Fecha fija de inicio del presupuesto. Los despliegues posteriores no renuevan el período."
  type        = string
  validation {
    condition     = can(formatdate("YYYY-MM-DD", "${var.start_date}T00:00:00Z"))
    error_message = "Fecha no válida (AAAA-MM-DD)."
  }
}

variable "mxn_per_usd" {
  description = "Tipo de cambio conservador verificado por la titular, solo para avisos en MXN."
  type        = number
  validation {
    condition     = var.mxn_per_usd > 0 && var.mxn_per_usd < 100
    error_message = "Falta la conversión a MXN."
  }
}

variable "boot_image" {
  description = "Imagen DLVM fija con controladores L4, Docker y NVIDIA Container Toolkit."
  type        = string
  validation {
    condition     = can(regex("^projects/deeplearning-platform-release/global/images/[a-z0-9-]+$", var.boot_image))
    error_message = "Especifica una imagen DLVM pública versionada, no una familia."
  }
}

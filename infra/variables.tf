variable "domain_name" {
  description = "Fully qualified domain name of the app"
  type        = string
  default     = "horaire.goojaji.com"
}

variable "zone_name" {
  description = "Name of the existing Route53 hosted zone"
  type        = string
  default     = "goojaji.com"
}

variable "app_name" {
  description = "Application name used to name resources"
  type        = string
  default     = "simplescheduler"
}

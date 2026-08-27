terraform {
  required_version = ">= 1.10"

  backend "s3" {
    bucket       = "goojaji-tf-state"
    key          = "simplescheduler/terraform.tfstate"
    region       = "ca-central-1"
    profile      = "readers-advance"
    use_lockfile = true
  }

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

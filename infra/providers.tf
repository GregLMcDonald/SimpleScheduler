provider "aws" {
  region  = "ca-central-1"
  profile = "readers-advance"

  default_tags {
    tags = {
      Project = "simplescheduler"
    }
  }
}

# CloudFront ACM certificates must live in us-east-1.
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = "readers-advance"

  default_tags {
    tags = {
      Project = "simplescheduler"
    }
  }
}

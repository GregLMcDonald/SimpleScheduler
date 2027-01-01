resource "aws_kms_key" "app" {
  description = "${var.app_name} — PII field encryption (patient names, file numbers, audit detail) and DynamoDB SSE"
  # Off on purpose: each of the first two rotations adds US$1/month for good. Rotation
  # never re-encrypts existing data, and encryption is the same without it.
  enable_key_rotation = false

  # Losing this key = every ciphertext, the table's SSE, and all PITR backups
  # become permanently unrecoverable. No terraform plan may ever destroy it.
  lifecycle {
    prevent_destroy = true
  }
}

resource "aws_kms_alias" "app" {
  name          = "alias/${var.app_name}"
  target_key_id = aws_kms_key.app.key_id
}

resource "aws_dynamodb_table" "main" {
  # The production data store — guard against accidental replacement/destroy.
  lifecycle {
    prevent_destroy = true
  }

  name         = var.app_name
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  range_key    = "sk"

  # AWS refuses any DeleteTable while this is on, including from the console or CLI,
  # which prevent_destroy above does not cover.
  deletion_protection_enabled = true

  attribute {
    name = "pk"
    type = "S"
  }

  attribute {
    name = "sk"
    type = "S"
  }

  attribute {
    name = "gsi1pk"
    type = "S"
  }

  attribute {
    name = "gsi1sk"
    type = "S"
  }

  global_secondary_index {
    name            = "gsi1"
    hash_key        = "gsi1pk"
    range_key       = "gsi1sk"
    projection_type = "ALL"
  }

  point_in_time_recovery {
    enabled = true
  }

  server_side_encryption {
    enabled     = true
    kms_key_arn = aws_kms_key.app.arn
  }
}

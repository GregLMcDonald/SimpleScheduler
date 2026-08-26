output "cloudfront_distribution_id" {
  description = "CloudFront distribution ID (for cache invalidations)"
  value       = aws_cloudfront_distribution.site.id
}

output "cloudfront_domain_name" {
  description = "CloudFront distribution domain name"
  value       = aws_cloudfront_distribution.site.domain_name
}

output "site_bucket_name" {
  description = "S3 bucket holding the SPA build"
  value       = aws_s3_bucket.site.bucket
}

output "user_pool_id" {
  description = "Cognito user pool ID"
  value       = aws_cognito_user_pool.main.id
}

output "user_pool_client_id" {
  description = "Cognito user pool client ID (SPA)"
  value       = aws_cognito_user_pool_client.spa.id
}

output "api_endpoint" {
  description = "API Gateway HTTP API endpoint"
  value       = aws_apigatewayv2_api.api.api_endpoint
}

output "kms_key_arn" {
  description = "Customer-managed KMS key ARN (PII field encryption)"
  value       = aws_kms_key.app.arn
}

output "app_url" {
  description = "Public URL of the app"
  value       = "https://${var.domain_name}"
}

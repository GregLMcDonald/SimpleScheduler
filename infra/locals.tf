locals {
  # API Gateway HTTP API endpoint hostname (strip the https:// scheme).
  api_domain = replace(aws_apigatewayv2_api.api.api_endpoint, "https://", "")
}

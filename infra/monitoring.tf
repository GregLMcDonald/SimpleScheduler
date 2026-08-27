# SECURITY.md tier 2: shared secret gating the direct execute-api URL, and
# anomaly alarms (SNS email). The secret lives in Terraform state (encrypted
# bucket) — low-value secret, only closes the CloudFront bypass.

resource "random_password" "origin_verify" {
  length  = 48
  special = false
}

variable "alert_email" {
  description = "Email address receiving CloudWatch alarm notifications"
  type        = string
  default     = "gregmcdo@gmail.com"
}

resource "aws_sns_topic" "alerts" {
  name = "simplescheduler-alerts"
}

# The subscription must be confirmed once by clicking the link SNS emails.
resource "aws_sns_topic_subscription" "alerts_email" {
  topic_arn = aws_sns_topic.alerts.arn
  protocol  = "email"
  endpoint  = var.alert_email
}

# Abnormal volume of client errors (401 floods, scanners, brute force against the API).
resource "aws_cloudwatch_metric_alarm" "api_4xx" {
  alarm_name          = "simplescheduler-api-4xx-spike"
  alarm_description   = "Abnormal 4xx rate on the API (possible scan/abuse)"
  namespace           = "AWS/ApiGateway"
  metric_name         = "4xx"
  dimensions          = { ApiId = aws_apigatewayv2_api.api.id }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 300
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

# Server errors: anything above near-zero is a bug or an outage.
resource "aws_cloudwatch_metric_alarm" "api_5xx" {
  alarm_name          = "simplescheduler-api-5xx"
  alarm_description   = "5xx errors on the API (bug or outage)"
  namespace           = "AWS/ApiGateway"
  metric_name         = "5xx"
  dimensions          = { ApiId = aws_apigatewayv2_api.api.id }
  statistic           = "Sum"
  period              = 300
  evaluation_periods  = 1
  threshold           = 10
  comparison_operator = "GreaterThanThreshold"
  treat_missing_data  = "notBreaching"
  alarm_actions       = [aws_sns_topic.alerts.arn]
}

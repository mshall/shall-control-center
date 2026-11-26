# §32 runtime cost protection — must exist BEFORE any billable resource.
# Deployable independently: terraform apply -target=aws_budgets_budget.shall_zero -var deploy_budget=true
# (Budgets themselves are free: first two budgets per account cost nothing.)

variable "deploy_budget" { type = bool, default = false }
variable "alert_email"   { description = "Owner email for budget alerts" }

resource "aws_budgets_budget" "shall_zero" {
  count        = var.deploy_budget ? 1 : 0
  name         = "shall-control-center-zero-spend"
  budget_type  = "COST"
  limit_amount = "5"
  limit_unit   = "USD"
  time_unit    = "MONTHLY"

  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 80
    threshold_type             = "PERCENTAGE"
    notification_type          = "ACTUAL"
    subscriber_email_addresses = [var.alert_email]
  }
  notification {
    comparison_operator        = "GREATER_THAN"
    threshold                  = 50
    threshold_type             = "PERCENTAGE"
    notification_type          = "FORECASTED"
    subscriber_email_addresses = [var.alert_email]
  }
}

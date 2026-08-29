resource "aws_cognito_user_pool" "main" {
  name = var.app_name

  # Invitation only — no self-signup.
  admin_create_user_config {
    allow_admin_create_user_only = true

    invite_message_template {
      email_subject = "Votre accès à l'horaire ECT"
      email_message = "Bonjour,<br/><br/>Un compte a été créé pour vous sur l'horaire des traitements ECT (https://horaire.goojaji.com).<br/><br/>Votre nom d'utilisateur : {username}<br/>Votre mot de passe temporaire : {####}<br/><br/>Lors de votre première connexion, vous devrez choisir un nouveau mot de passe.<br/><br/>Merci."
      sms_message   = "Votre nom d'utilisateur est {username} et votre mot de passe temporaire est {####}"
    }
  }

  # Email is the username (username_attributes and alias_attributes are
  # mutually exclusive in Cognito).
  username_attributes      = ["email"]
  auto_verified_attributes = ["email"]

  password_policy {
    minimum_length    = 12
    require_lowercase = true
    require_uppercase = true
    require_numbers   = true
    require_symbols   = false
  }

  account_recovery_setting {
    recovery_mechanism {
      name     = "verified_email"
      priority = 1
    }
  }

  # French email for the self-service password-reset code (ForgotPassword).
  # Without this, Cognito sends its default English message.
  verification_message_template {
    default_email_option = "CONFIRM_WITH_CODE"
    email_subject        = "Réinitialisation de votre mot de passe — horaire ECT"
    email_message        = "Bonjour,<br/><br/>Une réinitialisation de mot de passe a été demandée pour votre compte sur l'horaire des traitements ECT (https://horaire.goojaji.com).<br/><br/>Votre code de réinitialisation : {####}<br/><br/>Si vous n'êtes pas à l'origine de cette demande, ignorez ce courriel.<br/><br/>Merci."
  }

  email_configuration {
    email_sending_account = "COGNITO_DEFAULT"
  }
}

resource "aws_cognito_user_pool_client" "spa" {
  name         = "${var.app_name}-spa"
  user_pool_id = aws_cognito_user_pool.main.id

  generate_secret = false

  explicit_auth_flows = [
    "ALLOW_USER_SRP_AUTH",
    "ALLOW_REFRESH_TOKEN_AUTH",
  ]

  id_token_validity      = 1
  access_token_validity  = 1
  refresh_token_validity = 30

  token_validity_units {
    id_token      = "hours"
    access_token  = "hours"
    refresh_token = "days"
  }

  prevent_user_existence_errors = "ENABLED"
}

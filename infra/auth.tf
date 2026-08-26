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
  refresh_token_validity = 12

  token_validity_units {
    id_token      = "hours"
    access_token  = "hours"
    refresh_token = "hours"
  }

  prevent_user_existence_errors = "ENABLED"
}

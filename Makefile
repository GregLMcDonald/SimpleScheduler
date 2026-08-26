PROFILE := readers-advance
# Ambient AWS_ACCESS_KEY_ID/SECRET (other account) must not override the profile.
TF := env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN -u AWS_PROFILE terraform -chdir=infra

.PHONY: build build-api build-app plan apply deploy-app invite

build: build-api build-app

build-api:
	cd api && npm run typecheck && npm run build

build-app:
	cd app && npm run build

plan: build-api
	$(TF) plan -out=tf.plan

apply:
	$(TF) apply tf.plan

# Builds the SPA with Cognito config pulled from terraform outputs, then publishes it.
deploy-app:
	POOL_ID=$$($(TF) output -raw user_pool_id) && \
	CLIENT_ID=$$($(TF) output -raw user_pool_client_id) && \
	test -n "$$POOL_ID" -a -n "$$CLIENT_ID" && \
	cd app && \
	VITE_COGNITO_USER_POOL_ID=$$POOL_ID \
	VITE_COGNITO_CLIENT_ID=$$CLIENT_ID \
	VITE_COGNITO_REGION=ca-central-1 \
	npm run build
	aws s3 sync app/dist "s3://$$($(TF) output -raw site_bucket_name)" --delete --profile $(PROFILE)
	aws cloudfront create-invalidation --distribution-id "$$($(TF) output -raw cloudfront_distribution_id)" --paths "/*" --profile $(PROFILE)

invite:
	@test -n "$(EMAIL)" || (echo "Usage: make invite EMAIL=someone@example.com" && exit 1)
	aws cognito-idp admin-create-user \
	  --user-pool-id "$$($(TF) output -raw user_pool_id)" \
	  --username "$(EMAIL)" \
	  --user-attributes Name=email,Value="$(EMAIL)" Name=email_verified,Value=true \
	  --desired-delivery-mediums EMAIL \
	  --profile $(PROFILE) --region ca-central-1

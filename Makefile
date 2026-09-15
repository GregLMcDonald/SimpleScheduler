PROFILE := readers-advance
# Ambient AWS_ACCESS_KEY_ID/SECRET (other account) must not override the profile.
TF := env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN -u AWS_PROFILE terraform -chdir=infra

.PHONY: build build-api build-app plan apply deploy-app invite dev-db dev-api dev-app dev-seed dev-down start stop logs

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

# --- Local dev: fully offline from AWS ---
# DynamoDB Local in Docker (data persisted under .dynamodb-local/), LOCAL_DEV=1 swaps
# KMS for a base64 shim and Cognito for a fixed dev identity (api/src/local.ts).
DEV_TABLE := simplescheduler-dev
DEV_DDB_CONTAINER := horaire-dynamodb-local

# Starts (or restarts) DynamoDB Local on :8000 and creates the table if needed.
dev-db:
	mkdir -p .dynamodb-local
	docker start $(DEV_DDB_CONTAINER) 2>/dev/null || \
	docker run -d --name $(DEV_DDB_CONTAINER) -p 8000:8000 \
	  -v "$$(pwd)/.dynamodb-local:/home/dynamodblocal/data" \
	  amazon/dynamodb-local -jar DynamoDBLocal.jar -sharedDb -dbPath /home/dynamodblocal/data
	@for i in 1 2 3 4 5 6 7 8 9 10; do curl -s -o /dev/null http://localhost:8000 && break; sleep 1; done
	cd api && TABLE_NAME=$(DEV_TABLE) node scripts/dev-table.mjs

# API on http://localhost:8787 (tsx watch) — DynamoDB Local only, no AWS credentials used.
dev-api:
	cd api && env -u AWS_ACCESS_KEY_ID -u AWS_SECRET_ACCESS_KEY -u AWS_SESSION_TOKEN -u AWS_PROFILE \
	  LOCAL_DEV=1 TABLE_NAME=$(DEV_TABLE) npm run dev

# SPA on http://localhost:5173 (app/.env.development sets VITE_LOCAL_DEV=1), proxies /api → :8787
dev-app:
	cd app && npm run dev

# Star Wars roster into the LOCAL table (API must be running).
dev-seed:
	cd scripts && API_BASE=http://localhost:8787/api SEED_TOKEN=dev:dev@local node seed.mjs

# Stops DynamoDB Local (data kept in .dynamodb-local/; delete that folder to reset).
dev-down:
	docker stop $(DEV_DDB_CONTAINER) 2>/dev/null || true

# One-shot: database + API + SPA in the background (PIDs and logs in .dev/).
start: dev-db
	mkdir -p .dev
	@if [ -f .dev/api.pid ] && kill -0 $$(cat .dev/api.pid) 2>/dev/null; then echo "API already running"; else \
	  nohup $(MAKE) dev-api > .dev/api.log 2>&1 & echo $$! > .dev/api.pid; fi
	@if [ -f .dev/app.pid ] && kill -0 $$(cat .dev/app.pid) 2>/dev/null; then echo "SPA already running"; else \
	  nohup $(MAKE) dev-app > .dev/app.log 2>&1 & echo $$! > .dev/app.pid; fi
	@for i in $$(seq 1 30); do curl -s -o /dev/null http://localhost:8787/api/settings && break; sleep 1; done
	@for i in $$(seq 1 30); do curl -s -o /dev/null http://localhost:5173/ && break; sleep 1; done
	@echo ""
	@echo "  App  → http://localhost:5173   (signed in as dev@local — DEV LOCAL badge)"
	@echo "  API  → http://localhost:8787   logs: .dev/api.log  .dev/app.log"
	@echo "  Data → DynamoDB Local :8000, table $(DEV_TABLE) (make dev-seed for sample patients)"

# Stops everything started by `make start` (kills the whole process trees, then the DB).
stop:
	@for name in api app; do \
	  if [ -f .dev/$$name.pid ]; then \
	    pid=$$(cat .dev/$$name.pid); \
	    pkill -TERM -P $$pid 2>/dev/null; kill -TERM $$pid 2>/dev/null; rm -f .dev/$$name.pid; \
	  fi; \
	done
	@# tsx/vite spawn grandchildren: sweep anything still bound to the dev ports
	@lsof -tiTCP:8787 -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null || true
	@lsof -tiTCP:5173 -sTCP:LISTEN 2>/dev/null | xargs kill 2>/dev/null || true
	@$(MAKE) dev-down
	@echo "Stopped."

# Tails both server logs.
logs:
	tail -f .dev/api.log .dev/app.log

invite:
	@test -n "$(EMAIL)" || (echo "Usage: make invite EMAIL=someone@example.com" && exit 1)
	aws cognito-idp admin-create-user \
	  --user-pool-id "$$($(TF) output -raw user_pool_id)" \
	  --username "$(EMAIL)" \
	  --user-attributes Name=email,Value="$(EMAIL)" Name=email_verified,Value=true \
	  --desired-delivery-mediums EMAIL \
	  --profile $(PROFILE) --region ca-central-1

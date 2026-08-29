# SimpleScheduler — Horaire ECT

Web app for coordinating ECT treatment scheduling (3 slots per weekday: Régulier 1,
Régulier 2, Dépannage) among three psychiatrists, replacing a printed-Excel-and-fax workflow.

Live at **https://horaire.goojaji.com** · AWS account **775745224945** · region **ca-central-1**.

Full technical contract (API, data model, purge semantics, PII rules): [docs/CONTRACT.md](docs/CONTRACT.md).

## Layout

- `infra/` — Terraform (S3+CloudFront frontend, API Gateway+Lambda API, Cognito, DynamoDB, KMS)
- `api/` — TypeScript Lambda (Hono)
- `app/` — React + Vite SPA (French UI)

## Privacy posture

Patient data is minimized (name, file number, treatment frequency, schedule history, plus two
bounded free-text fields — scheduling preferences and archive motif — nothing clinical). PII
fields, free text included, are KMS-encrypted at the application level before hitting DynamoDB.
PII never appears in URLs or logs. Every mutation is audited (who/what/when); purging a patient
nulls every free-form note, hard-deletes their attribute-change history, and redacts their PII
everywhere else, while keeping anonymized schedule history. See docs/CONTRACT.md and
docs/SECURITY.md (Law 25 rationale for the free-text change) for details.

## Prerequisites

- Node ≥ 22, Terraform ≥ 1.10, AWS CLI
- AWS profile `readers-advance` → account 775745224945.
  **Warning**: ambient `AWS_ACCESS_KEY_ID`/`AWS_SECRET_ACCESS_KEY` env vars override
  `AWS_PROFILE`. All scripts here pass `--profile readers-advance` explicitly; do the same
  for ad-hoc CLI commands.
- Terraform state: s3://goojaji-tf-state/simplescheduler/terraform.tfstate (bucket already exists,
  versioned + encrypted, native S3 lockfile).

## Workflow

```sh
make build        # typecheck + bundle API (dist/lambda.zip) and build SPA
make plan         # build API, then terraform plan (review before applying!)
make apply        # terraform apply (creates/updates all infra incl. the Lambda code)
make deploy-app   # build SPA with Cognito config from terraform outputs, sync to S3, invalidate CloudFront
make invite EMAIL=someone@example.com   # invite a user (Cognito emails a temp password)
```

First deploy order: `make plan` → review → `make apply` → `make deploy-app` → `make invite EMAIL=...`.

## Local dev

```sh
cd api && npm run dev     # API on :8787 (uses real AWS resources via the profile)
cd app && npm run dev     # Vite on :5173, proxies /api → :8787
```

`app/.env.example` documents the Cognito env vars needed for local login.

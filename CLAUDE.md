# SimpleScheduler — instructions for Claude

- **Language rule**: code comments, developer documentation (docs/, README, commit messages),
  and developer-tool output (scripts/) are in **English**. Everything user-facing stays in
  **French (fr-CA)**: all SPA UI strings, API error messages returned to the client, the
  Cognito invitation email template, and French UI strings quoted in docs/CONTRACT.md as specs.
- docs/CONTRACT.md is the source of truth for the API surface, data model, purge semantics,
  and PII rules. Update it BEFORE implementing a contract change.
- PII rules are non-negotiable: patient names/file numbers never in URLs, logs, or audit
  summaries; PII fields are KMS-encrypted before DynamoDB (`enc`, `encDetail` attributes).
- AWS: account 775745224945, profile `readers-advance`, region ca-central-1. Ambient
  AWS_ACCESS_KEY_ID/SECRET env vars point to a DIFFERENT account and override AWS_PROFILE —
  always pass `--profile readers-advance` to the AWS CLI and strip the env vars for Terraform
  (the Makefile does both).
- Never run `terraform apply` — generate the plan (`make plan`) and let the user review/apply.
- Verify before handing off: `npm run typecheck` + `npm run build` in api/, `npm run build`
  in app/, `terraform validate` in infra/. Frontend deploys via `make deploy-app`.
- After security-relevant changes, run `node scripts/security-check.mjs` against prod.

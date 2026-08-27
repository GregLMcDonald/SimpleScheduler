# SECURITY — current posture, risks, and tiered improvements

Last updated: 2026-08-27.

## Already in place (verified)

- **HTTPS everywhere, enforced**: CloudFront `redirect-to-https` on the default behavior
  AND on `/api/*` (verified: `http://` → 301 to `https://`); TLS ≥ 1.2; API Gateway
  only accepts HTTPS by construction; the API origin is called https-only.
- **Auth**: Cognito SRP (the password never travels in cleartext, even under TLS);
  closed sign-up (invitation only); passwords ≥ 12 characters;
  `prevent_user_existence_errors` (the login API does not reveal whether an email exists).
- **Cognito's built-in brute-force lockout**: after ~5 consecutive failures, exponential
  delays (doubling on each failure, capped at ~15 min). Important details:
  - The key is **the account (username), not the source IP**. A distributed attack against one
    account is still slowed down; on the other hand, an attacker who knows a physician's email
    can inflict these delays on them (an availability nuisance, self-resolving in minutes — not
    a breach).
  - Thresholds are set by AWS: **not configurable, not visible** on the standard tier. If IP
    should ever matter: WAF attaches directly to the Cognito user pool (per-IP rate limit,
    ~$5/month), or the Plus tier (adaptive auth by IP/device — oversized for 3 accounts).
  - These events are invisible by default; `InitiateAuth` failures are in CloudTrail
    (an alarm is possible — see tier 2).
  - Login attempts go DIRECTLY to Cognito — not to our Lambda — and authentication calls
    are not billed per call (pricing is per monthly active user, 50,000 free). Hammering
    the login costs us nothing.
- **API**: every `/api/*` request requires a verified JWT (aws-jwt-verify); 401 otherwise.
  API Gateway throttling: 10 req/s, burst 20.
- **Data**: PII encrypted at the application layer (KMS) before DynamoDB; PII never in URLs
  or logs; table encrypted (CMK); PITR enabled; audit log; irreversible purge.
- **IAM**: least-privilege Lambda role (enumerated DynamoDB actions on the table,
  KMS Encrypt/Decrypt on the key, 2 Cognito actions on the pool).

## The real cost vector: junk traffic to /api/*

An unauthenticated request to `/api/*` traverses CloudFront → API Gateway → Lambda (it's the
Lambda that rejects the token). So a "joker" who hoses the API pays our bills:

- Ceiling imposed by throttling: 10 req/s sustained ≈ 26M requests/month, worst case.
  Mechanics: token bucket (burst 20, refill 10/s) — **no queue**, the overflow gets an
  immediate 429 from API Gateway (the Lambda is neither executed nor billed). The bucket is
  SHARED across all clients: during an attack, legitimate users also eat 429s — the throttle
  protects the bill, not availability (that's the job of the WAF's per-IP rate limit, tier 2).
- Monthly worst case ≈ API GW ~$26 + Lambda ~$8 + CloudFront ~$25 ≈ **~$60/month**,
  i.e. ~$2/day. Unpleasant, not catastrophic — and immediately visible with a billing
  alert. That's the ceiling, not the expectation.
- Note: the direct `execute-api` URL bypasses CloudFront (but NOT the throttling or
  the auth). See tier 2.

## Tier 1 — do now (free, ~1 h)

1. **Billing alert** (AWS Budgets, e.g. $10/month threshold, email). This is THE defense
   proportionate to the actual risk here: the risk is a cost, and the alert makes it visible.
   $0 (2 free budgets).
2. **Security headers**: no headers are served today (verified). Attach the CloudFront
   managed `SecurityHeadersPolicy` (HSTS, X-Content-Type-Options,
   X-Frame-Options, Referrer-Policy) to the default behavior. One line of Terraform, $0.
3. **Self-check suite**: `node scripts/security-check.mjs` (provided) — HTTPS redirect,
   401 without a token / with an invalid token on every endpoint, no permissive CORS,
   headers present, no account-existence leak. Re-run after any infra change. $0.

## Tier 2 — soon (a few $/month, ~1–2 h)

4. **Lock down the direct `execute-api` URL**: CloudFront injects a secret header
   (origin custom header); the Lambda rejects any request without it. Closes the CloudFront
   bypass (and therefore the future WAF's). $0.
5. **AWS WAF on CloudFront** with a per-IP rate-limit rule (e.g. 300 req/5 min) +
   the basic managed rules (AWSManagedRulesCommonRuleSet). Cost: $5/month (web ACL)
   + ~$2/month (rules) + $0.60/M requests ≈ **~$7–8/month**. Enable it if the billing
   alert ever fires, or preemptively if $8/month is acceptable — it turns the
   "$60/month" worst case into background noise.
6. **CloudWatch retention/alarm**: alarm on an abnormal rate of 401/500 (SNS → email). ~$0.

## Tier 3 — later / if the context justifies it

7. **Cognito Plus tier (advanced protection)**: compromised-credential detection, adaptive
   blocking. Proportionally expensive (billed per MAU on the Plus tier) for 3 users —
   probably overkill here.
8. **Organized CloudTrail + GuardDuty** (~$4–8/month at this scale): anomaly detection on
   the AWS account side (key exfiltration, unusual calls). Relevant if the AWS account
   hosts other workloads.
9. **Penetration test / external review** before any expansion (other clinics, more
   users, clinical data).

## Short answers to frequent questions

- *"Is HTTPS forced?"* Yes — systematic 301 on HTTP, TLS ≥ 1.2, and the app only emits
  relative `/api` URLs (same origin).
- *"Is one login attempt one Lambda execution?"* No. Login talks to Cognito
  directly; our Lambda is only invoked by `/api/*` calls.
- *"Do we need the WAF right away?"* Throttling already caps the worst case at ~$2/day.
  Budget alert first (tier 1), WAF next (tier 2) — in that order.

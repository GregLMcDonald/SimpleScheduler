# SECURITY — current posture, risks, and tiered improvements

Last updated: 2026-08-29.

## Patient PII: leak protections and Law 25 posture

The personal information in the system: patient first/last name, hospital file number,
treatment frequency, schedule/attendance history, and two bounded free-text fields
(scheduling preferences, archive motif — see below). Everything here exists to keep those
from leaking, and maps onto Québec's Law 25 principles where noted.

### Minimize what exists (necessity principle)

- **No clinical data, by design**: no diagnosis, no birthdate, no contact info.
- **Free-text fields — the 2026-08 posture change.** The original plan admitted no free
  text at all (the note field was removed from the UI so a dataset that never contained
  sensitive detail could not leak it). Clinical practice pushed back: physicians need a
  per-patient "Préférences" field (scheduling logistics shown in the palette), a
  "Médecin traitant" field (the referring physician's name, added 2026-09) and a
  required "motif d'archivage" (why treatment ended) to manage treatment and use slots
  efficiently. These were added deliberately, with the risk bounded rather than avoided:
  - All three fields are **KMS-encrypted at the application layer** before DynamoDB (inside the
    same `enc` blob as the names / `encDetail` on audit entries) — never stored, logged,
    or indexed in cleartext, never in URLs, and capped at 500 characters.
  - The UI frames them as **logistics, not clinical notes**; physicians remain responsible
    for what they type, exactly as with the paper schedule today.
  - The **redaction policy is what keeps this Law 25-sound**: purging a patient nulls every
    free-form note — the encrypted blob is removed, the patient's attribute-change audit
    history is hard-deleted, and appointment-history details are stripped. Whatever a
    physician typed is erasable on request, completely and irreversibly (modulo the ≤ 35-day
    PITR backup window noted below).
  - Residual risk accepted: an authenticated physician could type something more sensitive
    than intended. The mitigation is scope (3 known users), encryption at rest, and full
    erasability — judged reasonable against the clinical benefit.
- **Identifiers are opaque**: patient IDs are random UUIDs; audit entries reference patients
  by UUID only. The subdomain name is deliberately bland (no treatment type in URLs that end
  up printed, faxed, or in browser history).

### Encrypt beyond the defaults

- **Application-level KMS encryption**: names + file number are encrypted into a single blob
  (`enc`) BEFORE reaching DynamoDB; PII-bearing audit details likewise (`encDetail`). A raw
  table dump or leaked table read shows ciphertext, not names. Every decrypt that reaches
  KMS is logged in CloudTrail (Console → CloudTrail → Event history, region ca-central-1,
  filter Event name = `Decrypt` — 90 days retained by default, no trail needed; note the
  Lambda's in-memory cache means warm-container decrypts don't hit KMS and thus don't log).
  The key is a customer-managed CMK with automatic rotation turned off (see Rotation
  below; check with `aws kms get-key-rotation-status` → false). Two layers share this
  key, and both show up in CloudTrail: application-level field decrypts (caller = the Lambda)
  and DynamoDB's own SSE (caller = dynamodb.amazonaws.com with a tableName encryption context).
  CloudTrail logs call metadata only — who acted on which patient lives in the app's own
  audit trail, not in CloudTrail.
- **Rotation**: automatic yearly rotation is off, to avoid the US$1/month that each of the
  first two rotations adds for good. The trade-off: all ciphertext stays under one generation
  of key material instead of a new one each year. Rotation would not re-encrypt existing data,
  and the key material never leaves KMS either way. It can be turned back on at any time
  (`enable_key_rotation` in `infra/data.tf`): the key ID does not change and old ciphertext
  stays readable.
- **Decryptability guarantee**: ciphertext is recoverable as long as the CMK exists. Key
  deletion is the one unrecoverable event; AWS requires a cancellable 7–30-day waiting
  window, and both the key and the table carry Terraform `prevent_destroy` guards so no
  plan can remove them.
- **Storage encryption underneath**: the table itself uses SSE with the same CMK; PITR
  backups inherit it. The Terraform state bucket is versioned + KMS-encrypted.
- The Lambda's in-memory decrypt cache lives only inside a running container and is keyed by
  ciphertext; nothing decrypted is ever persisted.

### Keep PII out of the exhaust (where leaks actually happen)

- **Never in URLs or query strings** — mutations carry PII in request bodies only, so nothing
  lands in access logs, browser history, or proxies.
- **Never in application logs** — the API logs method, path, status, actor, duration only;
  error responses echo no patient fields; CloudWatch retention is 30 days.
- **Never in audit summaries** — summaries are PII-free by construction ("Patient modifié");
  the human-readable diff lives only in the KMS-encrypted detail.
- **Never in email** — Cognito invitations contain only a temp password, password-reset
  emails only a verification code; alarms carry metrics.
- **Not in the browser** — localStorage holds display preferences only (namespaced per user
  by Cognito sub, a UUID), never patient data.

### Control who sees it (and prove who saw what)

- Invitation-only Cognito accounts, HTTPS enforced end to end, every API call JWT-verified,
  direct API URL locked to CloudFront. Single small user group known by name.
- **Full audit trail** (accountability): every mutation records who/what/when. Actor identity
  is kept on every entry and displayed in the app (Historique).

### Right to erasure (Law 25 droit à l'effacement)

- **Irreversible purge** (strengthened 2026-08): the encrypted blob is removed — name, file
  number, preferences, and archive motif all go with it; the patient's attribute-change
  audit entries (create/update/archive history, motifs included) are **hard-deleted**, not
  just redacted; appointment-history audit entries keep only their PII-free summaries; a
  final PII-free audit entry records the act, its author, and the date. Schedule history
  survives only as anonymized slot occupancy ("Supprimé le <date>"). Type-to-confirm in the
  UI. This is the mechanism an erasure request would use. Residual window: DynamoDB PITR
  backups retain the pre-purge ciphertext for up to 35 days.

### Data residency

- Everything lives in **ca-central-1 (Montréal)** — inside Québec, which sidesteps Law 25's
  extra requirements for communicating personal information outside the province. The one
  exception by design: the printed schedule handed to the surgical team is paper and leaves
  the system's control — as the current fax workflow already does.

### Honest gaps (not covered by the tool)

- No formal Law 25 program artifacts: no privacy impact assessment, no designated privacy
  officer, no incident register — those belong to the organization, not the app. The working
  posture is "best practices + ask forgiveness"; a hospital blessing would close this.
- Paper copies (printouts/faxes) are outside any technical control, as today.
- A future email/fax sending feature (docs/SENDING.md) would add a third-party processor —
  to be assessed before adoption.

## Already in place (verified)

- **HTTPS everywhere, enforced**: CloudFront `redirect-to-https` on the default behavior
  AND on `/api/*` (verified: `http://` → 301 to `https://`); TLS ≥ 1.2; API Gateway
  only accepts HTTPS by construction; the API origin is called https-only.
- **Auth**: Cognito SRP (the password never travels in cleartext, even under TLS);
  closed sign-up (invitation only); passwords ≥ 12 characters;
  `prevent_user_existence_errors` (the login API does not reveal whether an email exists —
  the self-service password reset shows the same neutral confirmation either way).
  User deletion removes the Cognito account immediately (no further logins) and keeps only
  a tombstone (email, initials, deletion date) so history labels still resolve.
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
  KMS Encrypt/Decrypt on the key, 3 Cognito actions on the pool:
  AdminCreateUser, AdminDeleteUser, ListUsers).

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

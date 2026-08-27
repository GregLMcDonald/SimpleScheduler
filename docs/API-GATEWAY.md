# API Gateway primer — how this app uses it, and what it could do

Companion to `infra/api.tf`. Short version: we use API Gateway as a deliberately thin front
door, and that's a choice — it can do much more, including serving CRUD with no Lambda at all.

## What it is

API Gateway is AWS's managed HTTP front end: it terminates TLS, accepts requests at scale,
and forwards them to *integrations* (a Lambda, another AWS service, any HTTP backend). It
comes in three flavors:

- **HTTP API** (aka "v2" — what we use): lean, fast, ~$1.00/M requests. Fewer features.
- **REST API** ("v1"): the older, heavier one, ~$3.50/M. Many more built-in features
  (see below) — this is the flavor where "build it in the gateway" stories come from.
- **WebSocket API**: persistent two-way connections (chat, live updates). Not used here.

## How WE use it (all of `infra/api.tf`'s gateway config)

```
aws_apigatewayv2_api          — an HTTP API
route: ANY /{proxy+}          — every method, every path, one route
integration: AWS_PROXY 2.0    — hand the raw request to the Lambda, return whatever it returns
stage: $default, auto-deploy  — no versioned stages/deployments to manage
throttling: 10 req/s, burst 20
```

That's it. Every request is passed through untouched; the Hono router inside the Lambda does
all the routing (`/api/patients`, `/api/schedule`, …), and the Lambda does auth, validation,
and the work. The gateway's entire job for us:

1. **Be the HTTPS endpoint** Lambda needs (Lambdas aren't directly reachable).
2. **Throttle** (the token bucket described in SECURITY.md) — rejected requests never reach
   or bill the Lambda.
3. **Bill nothing at idle** — like everything else in the stack.

Why so thin? Because with a single-Lambda monolith and a code-level router, gateway-level
routing would be pure duplication: every new endpoint would need Terraform *and* code changes
instead of just code. One `{proxy+}` route means the API surface lives in exactly one place
(`api/src/routes/`), and the contract doc — not the infrastructure — defines it.

(CloudFront sits in front of the gateway for the public URL; the gateway also has its own
`execute-api` URL, which our Lambda rejects via the `X-Origin-Verify` header — see SECURITY.md.)

## What API Gateway can do that we don't use

**On our HTTP API, available if wanted:**
- **JWT authorizer**: the gateway itself can verify Cognito tokens and reject bad requests
  *before invoking the Lambda*. We verify in the Lambda instead (one place for auth +
  origin-check + actor extraction). Trade-off: under a junk-traffic flood, gateway-level JWT
  rejection would stop those requests from billing Lambda invocations. If the 4xx alarm ever
  fires for real, this is a cheap hardening step.
- **Per-route configuration**: different throttles, authorizers, or integrations per path.
- **Direct AWS service integrations** (no Lambda): HTTP APIs can front SQS, EventBridge,
  Step Functions, Kinesis — "POST here, message lands in the queue."
- **Custom domains** at the gateway (we do our domain at CloudFront instead), access logging,
  mTLS, VPC links to private backends.

**REST-API-only features (the "can you build CRUD in the gateway" answer):**
- **Yes — direct DynamoDB integrations.** A REST API can map an HTTP request straight to a
  DynamoDB `PutItem`/`GetItem`/`Query` using **VTL mapping templates** (a small template
  language that reshapes request → DynamoDB call → response). Zero Lambda: cheaper per
  request, no cold starts, one less moving part. The cost is real, though: VTL is painful to
  write, test, and debug; logic ends up smeared across Terraform templates instead of code;
  and anything beyond reshaping (our KMS field encryption, audit writes, purge sweeps,
  validation in French) is impossible or grotesque. It shines for dead-simple pass-throughs,
  not for an API with behavior.
- **Request/response validation** against JSON Schema at the gateway, **response caching**,
  **API keys + usage plans** (per-client quotas — for selling APIs), **canary deployments**,
  and direct **WAF attachment** (HTTP APIs can't attach WAF; ours would go on CloudFront).

## Why this shape is right for this app

The Lambda is where all the interesting behavior lives (auth + actor identity, KMS field
crypto, audit trail, purge semantics, French validation) — none of which a gateway can
express. Given that, the gateway's only sensible role is the thin one it has: TLS, throttle,
invoke. The features worth revisiting later are exactly two: a **gateway JWT authorizer**
(cost armor under attack) and **WAF on CloudFront** (already tier 2 in SECURITY.md).

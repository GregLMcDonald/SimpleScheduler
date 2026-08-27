# Sending the schedule by email / fax (to revisit)

Status: **proposal, not scheduled**. Context: the secretary currently faxes the schedule for
the next two weeks to the operating-room coordinator (typically on Friday). We would like a
"Envoyer" button on the Print page, with destinations configured in Settings.

## The central problem: rendering

Today it is the BROWSER that renders the document (Print page + print CSS). Server-side
sending requires the backend to produce the document itself.

**Option A — server-side PDF (recommended)**: a dedicated Lambda with headless Chromium
(`@sparticuz/chromium` + `puppeteer-core`) renders an HTML template (same data, same layout)
to PDF. Lambda ~1.5 GB of memory, ~3–5 s per render, cold start ~5 s. The PDF serves both
the email (SES attachment) and the fax (fax APIs take a PDF).

**Option B — HTML email without PDF**: the backend builds the schedule as HTML tables in the
email body (SES). Trivial to do, no Chromium — but nothing reusable for the fax, and the
coordinator cannot file/print it as cleanly as a PDF.

## Fax: AWS has NO fax service

(Twilio also dropped theirs in 2021.) A third-party fax API provider is required:

| Provider | Notes | Approx. cost |
|---|---|---|
| SRFax | Canadian, healthcare-oriented (PIPEDA) | ~CA$0.07–0.12/page + ~$10/month |
| Documo (mFax) | Healthcare-oriented (US) | similar |
| Telnyx | General-purpose API | ~US$0.07/page + number |

All of them: POST a PDF + destination number. Privacy consideration: one more third party
carrying names + file numbers — to validate before committing. **Check first**: would the
coordinator accept an email with a PDF? Many "fax" requirements are easily replaced.

## Recommended phasing

1. **Phase 1 — SES email + server-side PDF**: a "Envoyer par courriel" button on the Print
   page (same range controls), recipients configured in Settings (restricted to the hospital's
   domain as a guardrail), every send audited. SES caveat: new account = sandbox — either
   verify the coordinator's exact address (sufficient for 1–2 fixed recipients), or
   request production access (simple form, ~24 h).
2. **Phase 2 — fax via SRFax**, only if fax is truly required. The PDF rendering from
   phase 1 is the hard part; adding fax is small.

## AWS costs

Expected real usage (a few sends/week): **$0 — everything falls within the free tier.**
The Lambda free tier (400,000 GB-s/month, permanent) would cover ~65,000 PDF renders/month.

Out of curiosity, if everything were billed (ca-central-1, 2026 orders of magnitude):

| Item | Calculation | Unit cost |
|---|---|---|
| PDF render (Lambda) | 1.5 GB × ~4 s = 6 GB-s × ~$0.0000133/GB-s (arm64) | **~$0.00008 / PDF** |
| SES email | $0.10 / 1,000 messages | ~$0.0001 / email |
| SES attachment | $0.12/GB outbound; PDF ~1 MB | ~$0.00012 / send |
| **Total email+PDF** | | **~$0.0003 / send** (≈ 3,300 sends for $1) |
| Fax (third party, outside AWS) | 2 pages × ~$0.10 + number | ~$0.20 / fax + ~$10/month |

In other words: email is free for all practical purposes; fax actually costs
something (the provider, not AWS).

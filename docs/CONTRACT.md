# SimpleScheduler — Contrat technique (source of truth)

Web app for scheduling ECT treatments. Three psychiatrists share scheduling duty.
UI language: **French (Québec)**. Hosted at **https://horaire.goojaji.com**.

## Architecture

- **Frontend**: React + Vite + TypeScript SPA in `app/`. Served from S3 via CloudFront.
- **API**: Single Node.js 22 Lambda (TypeScript, Hono router) in `api/`, behind API Gateway HTTP API.
  CloudFront routes `/api/*` to API Gateway (same origin as SPA — **no CORS needed**).
- **Auth**: Cognito user pool (ca-central-1), self-signup **disabled** (invitation only, single role).
  SPA authenticates with `amazon-cognito-identity-js` (SRP flow), sends the **ID token** as
  `Authorization: Bearer <idToken>`. API verifies with `aws-jwt-verify` (tokenUse `"id"`).
- **Data**: DynamoDB single table, on-demand. PII fields encrypted with a customer-managed KMS key
  (direct `Encrypt`/`Decrypt`, payloads are tiny).
- **Region**: ca-central-1 everything, except the ACM cert for CloudFront (us-east-1).
- **Terraform state**: S3 backend, bucket `goojaji-tf-state`, key `simplescheduler/terraform.tfstate`,
  region ca-central-1, `use_lockfile = true`. AWS profile: `readers-advance` (account 775745224945).

## Domain model

Slots: every weekday (Mon–Fri) has exactly 3 slots: `R1` ("Régulier 1"), `R2` ("Régulier 2"),
`DEP` ("Dépannage"). Dates are `YYYY-MM-DD` strings, times irrelevant.

```ts
type Frequency = { times: number; perWeeks: number }; // "3 fois par 1 semaine"
type PatientStatus = 'actif' | 'archive' | 'supprime';

interface Patient {
  id: string;                    // uuid v4
  status: PatientStatus;
  firstName: string | null;      // null iff status === 'supprime' (purged)
  lastName: string | null;       // idem
  fileNumber: string | null;     // idem — file number is PII, purged too
  frequency: Frequency;
  note: string;                  // logistics only, no clinical info
  createdAt: string;             // ISO 8601
  updatedAt: string;
  deletedAt: string | null;      // set on purge
}

type SlotId = 'R1' | 'R2' | 'DEP';
type SlotStatus = 'planifie' | 'donne' | 'absent' | 'annule';

interface SlotAssignment {
  date: string;                  // YYYY-MM-DD (weekday)
  slot: SlotId;
  patientId: string;
  status: SlotStatus;
  updatedAt: string;
}

interface Holiday { date: string; label: string }   // "Férié"

interface Settings { infoBlock: string }            // fixed text printed for the surgical team

interface AuditEntry {
  id: string;
  timestamp: string;             // ISO 8601
  actor: string;                 // user email from Cognito token
  action: string;                // e.g. 'patient.create', 'patient.purge', 'slot.assign',
                                 // 'slot.status', 'slot.clear', 'holiday.set', 'holiday.unset',
                                 // 'settings.update', 'user.invite'
  entityType: 'patient' | 'slot' | 'holiday' | 'settings' | 'user';
  entityId: string;              // patientId, "date#slot", date, 'settings', or email-less user id
  summary: string;               // NEVER contains PII ("Patient modifié", "Case attribuée")
  detail: string | null;         // human-readable diff, MAY contain PII, stored KMS-encrypted;
                                 // null after the patient is purged
}

interface AppUser { email: string; status: string; createdAt: string }
```

### Purge semantics (irreversible)

`POST /api/patients/:id/purge`:
1. Patient item: firstName/lastName/fileNumber set to null (encrypted blob removed),
   note cleared, status `supprime`, `deletedAt` set.
2. All audit entries for that patient: encrypted `detail` attribute **removed**.
3. One new audit entry: action `patient.purge`, summary "Patient supprimé" (no PII).
4. Slot assignments keep their `patientId`; the UI renders them as
   "Supprimé le {deletedAt}" by joining on the patient list.

## API endpoints

All under `/api`, all require valid Bearer token, all JSON. Errors: `{ "error": "<message français>" }`
with appropriate 4xx/5xx. 401 for missing/invalid token.

| Method & path | Body | Returns |
|---|---|---|
| GET `/api/patients` | — | `Patient[]` — ALL patients incl. archive/supprime (SPA filters) |
| POST `/api/patients` | `{firstName, lastName, fileNumber, frequency, note?}` | `Patient` (201) |
| PUT `/api/patients/:id` | any subset of the POST fields | `Patient` |
| POST `/api/patients/:id/archive` | — | `Patient` |
| POST `/api/patients/:id/reactivate` | — | `Patient` |
| POST `/api/patients/:id/purge` | — | `{ok: true}` |
| GET `/api/patients/:id/history` | — | `SlotAssignment[]` (all dates, desc) |
| GET `/api/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD` | — | `{slots: SlotAssignment[], holidays: Holiday[]}` |
| PUT `/api/schedule/slot` | `{date, slot, patientId, status?}` — assign (status defaults `planifie`) or update status | `SlotAssignment` |
| DELETE `/api/schedule/slot` | `{date, slot}` | `{ok: true}` |
| PUT `/api/holidays` | `{date, label}` | `Holiday` |
| DELETE `/api/holidays` | `{date}` | `{ok: true}` |
| GET `/api/settings` | — | `Settings` |
| PUT `/api/settings` | `{infoBlock}` | `Settings` |
| GET `/api/audit?limit=50&cursor=<opaque>` | — | `{entries: AuditEntry[], cursor: string \| null}` (desc) |
| GET `/api/users` | — | `AppUser[]` |
| POST `/api/users/invite` | `{email}` | `{ok: true}` — Cognito AdminCreateUser, temp password emailed |

Validation: reject weekend dates for slots; reject assigning a non-`actif` patient;
reject unknown patientId; frequency `times >= 1`, `perWeeks in 1..8`.

## DynamoDB single table

Table `simplescheduler`, keys `pk`/`sk` (S). GSI `gsi1` with `gsi1pk`/`gsi1sk` (S), projection ALL.
PITR enabled. SSE with the customer-managed KMS key.

| Entity | pk | sk | gsi1pk | gsi1sk | notes |
|---|---|---|---|---|---|
| Patient | `PATIENT#<id>` | `META` | `PATIENT` | `<id>` | `enc` attr = KMS ciphertext (base64) of JSON `{firstName,lastName,fileNumber}`; removed on purge |
| Slot | `SLOT#<date>` | `<slotId>` | `PATSLOT#<patientId>` | `<date>#<slotId>` | |
| Holiday | `HOLIDAY#<date>` | `META` | `HOLIDAY` | `<date>` | |
| Settings | `SETTINGS` | `META` | — | — | |
| Audit | `AUDIT#<entityKey>` | `<ts>#<shortRand>` | `AUDIT` | `<ts>#<shortRand>` | `encDetail` attr = KMS ciphertext; entityKey = patientId for patient actions so purge can sweep `pk = AUDIT#<patientId>` |

Schedule range query: slots' gsi1 is reserved for patient history, so for date-range reads the
API issues one `Query pk = SLOT#<date>` per weekday in range, in parallel (a printed range is
≤ 4 weeks = ≤ 20 queries, fine at this scale). Holidays by range: `Query gsi1pk =
'HOLIDAY' AND gsi1sk BETWEEN from AND to`.

## PII rules (both API and SPA)

- Names/file numbers NEVER appear in URLs, query strings, or log lines. Mutations carry PII in
  POST/PUT bodies only.
- API logging: log method, path, status, actor, latency. Never log request/response bodies.
- Audit `summary` is PII-free by construction; PII lives only in `detail`/`encDetail`.

## Environment variables

Lambda: `TABLE_NAME`, `KMS_KEY_ID`, `USER_POOL_ID`, `CLIENT_ID`, `USER_POOL_REGION`.
SPA build: `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_REGION`
(read via `import.meta.env`, provided at deploy time; `app/.env.example` documents them).
API base for the SPA is always relative `/api` (same origin). For local dev, Vite proxies
`/api` to `http://localhost:8787` (the API's local dev server, `npm run dev` in `api/`).

## SPA screens (all French)

- **Connexion** — email/password, Cognito SRP; handles NEW_PASSWORD_REQUIRED challenge
  (first login after invitation). Idle auto-logout after 30 min of no pointer/keyboard activity.
- **Horaire** (default) — week-by-week grid, Mon–Fri columns, rows R1/R2/DEP with labels
  Régulier 1 / Régulier 2 / Dépannage. Prev/next week nav + "Aujourd'hui". Assign a patient to a
  slot from a dropdown of actif patients; set status (Planifié/Donné/Absent/Annulé) with clear
  visual coding; clear a slot. Mark/unmark a day "Férié" (label, e.g. "Fête du travail") —
  férié days visually muted. Slots of purged patients show "Supprimé le <date>".
- **Patients** — roster list (actif by default, toggle to show archived), add/edit
  (name, file number, frequency as "X fois par Y semaine(s)", note), archive/reactivate,
  purge with type-to-confirm dialog ("Cette action est définitive — tapez SUPPRIMER").
  Per-patient history view (dates, slots, statuses).
- **Impression** — pick start week + number of weeks (1–4); renders a print-optimized layout:
  one grid per week (full name + file number in cells), the current actif roster with frequencies,
  and the `infoBlock` (editable elsewhere in Réglages). `@media print` stylesheet, "Imprimer" button
  → `window.print()`.
- **Historique** — audit list, newest first, "load more" via cursor. Shows actor, time, summary,
  and detail when present.
- **Réglages** — edit infoBlock; user list + "Inviter" (email).

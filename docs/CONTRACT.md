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
  lastTreatment: string | null;  // response-only, computed: date (YYYY-MM-DD) of the most recent
                                 // slot assignment with date <= today, from gsi1 PATSLOT#<id>
  nextTreatment: string | null;  // response-only, computed: date of the next assignment > today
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

interface Holiday { date: string; label: string }   // "Férié" — styling only, does NOT block scheduling

interface WeekInfo { weekStart: string; doctor: string }  // weekStart = a Monday (YYYY-MM-DD);
                                                          // doctor = free-text name of the physician
                                                          // covering that week ("" = unset)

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
  patientId?: string;            // present when entityType is 'patient' or 'slot' (derived from
                                 // the AUDIT#<patientId> partition; a UUID, not PII) — the SPA
                                 // joins it against the patient list for display
}

interface AppUser { email: string; status: string; createdAt: string; initials: string }
// initials: short display identity ("" = unset → UI falls back to email). Stored as a
// USER#<email>/META item in DynamoDB (NOT a Cognito custom attribute — adding one to an
// existing pool forces pool replacement). Audit entries always store the actor EMAIL;
// the SPA maps email → initials at display time everywhere an actor is shown.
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

All under `/api`, all require valid Bearer token, all JSON. Errors: `{ "error": "<French message>" }`
with appropriate 4xx/5xx. 401 for missing/invalid token.

| Method & path | Body | Returns |
|---|---|---|
| GET `/api/patients` | — | `Patient[]` — ALL patients incl. archive/supprime (SPA filters) |
| GET `/api/patients/:id` | — | `Patient` (single, with computed lastTreatment/nextTreatment) |
| POST `/api/patients` | `{firstName, lastName, fileNumber, frequency, note?}` | `Patient` (201) |
| PUT `/api/patients/:id` | any subset of the POST fields | `Patient` |
| POST `/api/patients/:id/archive` | — | `Patient` |
| POST `/api/patients/:id/reactivate` | — | `Patient` |
| POST `/api/patients/:id/purge` | — | `{ok: true}` |
| GET `/api/patients/:id/history` | — | `SlotAssignment[]` (all dates, desc) |
| GET `/api/patients/:id/audit` | — | `AuditEntry[]` (that patient's audit entries, desc, detail decrypted) |
| GET `/api/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD` | — | `{slots: SlotAssignment[], holidays: Holiday[], weeks: WeekInfo[]}` (weeks whose Monday falls in range) |
| PUT `/api/weeks` | `{weekStart, doctor}` — weekStart must be a Monday; empty doctor clears | `WeekInfo` |
| PUT `/api/schedule/slot` | `{date, slot, patientId, status?}` — assign (status defaults `planifie`) or update status | `SlotAssignment` |
| DELETE `/api/schedule/slot` | `{date, slot}` | `{ok: true}` |
| GET `/api/holidays` | — | `Holiday[]` (all, ascending by date) |
| PUT `/api/holidays` | `{date, label}` | `Holiday` |
| DELETE `/api/holidays` | `{date}` | `{ok: true}` |
| GET `/api/settings` | — | `Settings` |
| PUT `/api/settings` | `{infoBlock}` | `Settings` |
| GET `/api/audit?limit=50&cursor=<opaque>` | — | `{entries: AuditEntry[], cursor: string \| null}` (desc) |
| GET `/api/audit?date=YYYY-MM-DD` | — | `{entries: AuditEntry[]}` — all entries whose timestamp falls on that date, ASCENDING (chronological); `date` and `cursor` are mutually exclusive |
| GET `/api/users` | — | `AppUser[]` (initials merged from the USER# items) |
| POST `/api/users/invite` | `{email}` | `{ok: true}` — Cognito AdminCreateUser, temp password emailed |
| PUT `/api/users/initials` | `{email, initials}` — email in BODY (not URL); initials trimmed, ≤ 8 chars, "" clears | `AppUser` |

Validation: reject weekend dates for slots; reject assigning a non-`actif` patient;
reject unknown patientId; frequency `times` and `perWeeks` are integers `>= 1` with NO upper
bound (UI number inputs likewise have min=1 and no max).

## DynamoDB single table

Table `simplescheduler`, keys `pk`/`sk` (S). GSI `gsi1` with `gsi1pk`/`gsi1sk` (S), projection ALL.
PITR enabled. SSE with the customer-managed KMS key.

| Entity | pk | sk | gsi1pk | gsi1sk | notes |
|---|---|---|---|---|---|
| Patient | `PATIENT#<id>` | `META` | `PATIENT` | `<id>` | `enc` attr = KMS ciphertext (base64) of JSON `{firstName,lastName,fileNumber}`; removed on purge |
| Slot | `SLOT#<date>` | `<slotId>` | `PATSLOT#<patientId>` | `<date>#<slotId>` | |
| Holiday | `HOLIDAY#<date>` | `META` | `HOLIDAY` | `<date>` | |
| Week | `WEEK#<monday>` | `META` | `WEEK` | `<monday>` | attr `doctor` (S); range query on gsi1 like holidays |
| Settings | `SETTINGS` | `META` | — | — | |
| UserProfile | `USER#<email>` | `META` | — | — | attr `initials` (S); read via BatchGet against the Cognito user list |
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
  (first login after invitation). NO idle auto-logout — sessions persist until explicit
  Déconnexion or refresh-token expiry (30 days); the physician controls the connection.
  Inputs carry proper `name` + `autocomplete` attributes (username / current-password /
  new-password) inside a real `<form>` so password managers offer to fill.
- **Horaire** (default) — week-by-week compact grid, Mon–Fri columns headed "DD/MM" (plus short
  weekday), three unlabeled slot rows (no slot-name column). The whole 15-slot grid must fit
  small/mobile viewports. Patient names render "Prénom Nom", small, no file number, no status
  controls (the API status field stays but the UI always writes 'planifie'). Today's column is
  visually highlighted when it's a weekday. Week header row: "Semaine du <date>" left-aligned,
  and the week's doctor right-aligned — an inline-editable text field (PUT /api/weeks).
  Assignment interaction: tap an empty slot to select it, then tap a patient row in the
  "Patients actifs" palette below the grid → assigned. Rows can also be dragged (long-press
  pickup on touch): palette→slot assigns, slot→slot moves, and an assigned patient can be
  removed (tap the assigned cell → "Retirer", and/or drag to a discard zone).
  Palette layout: SINGLE COLUMN, one row per actif patient: [name in a compact no-wrap button —
  the drag/tap handle, with the week count badge] then, to its right, the frequency in compact
  form, then the date of the patient's most recent treatment as DD/MM (from `lastTreatment`;
  "—" when null). Above the list: a toggle switching the frequency representation between
  "X:Y" (X fois par Y semaines) and interval-in-days = floor((Y*7)/X) (e.g. 3:1 → 2, 1:2 → 14),
  plus a small circled "?" button that explains both representations (popover/dialog, French).
  Férié days are styled distinctly (muted + holiday name shown in that day's header) but
  scheduling there is NOT blocked, and there are NO holiday set/remove actions on this screen —
  holidays are managed in Réglages. Slots of purged patients show "Supprimé le <date>".
- **Patients** — roster table (actif by default, toggle for archived): single "Nom" column with
  full name as "Prénom Nom", plus N° dossier and Fréquence. No note field anywhere (API keeps
  accepting it; UI drops it). Actions must be compact and mobile-friendly (icon buttons or a "⋯"
  overflow menu, not wide labeled buttons): Modifier, Archiver/Réactiver, Historique, and
  (archived only) purge with type-SUPPRIMER confirm.
- **Impression** — pick start week + number of weeks (1–4); the document header shows the
  print date ("Imprimé le <date longue fr-CA>"); renders a print-optimized layout:
  one grid per week (cells: "Prénom Nom" + file number — print is the ONLY place file numbers
  appear with names), week doctor shown by each week table, férié days marked, then a
  "Patients actifs" block (name, file number, frequency), and the `infoBlock`. `@media print`
  stylesheet, "Imprimer" → `window.print()`.
- **Historique** — day-at-a-time view: a date navigator (‹ jour précédent | date picker |
  jour suivant ›, default today) showing that day's events CHRONOLOGICALLY (ascending) as a
  compact list (time · actor initials · summary/detail · patient badge), via
  GET /api/audit?date=. Actor shown as their initials (email→initials map from /api/users),
  falling back to the email when initials are unset. Patient badge joined from patientId as
  before. Clear empty state ("Aucun événement ce jour").
- **Nav** — on small viewports (≤ 720px) the top nav collapses to a brand + hamburger button
  opening a menu (links, user identity, Déconnexion); no wrapped multi-row nav.
- **Patient history** (modal from Patients) — merged, chronological: the patient's audit entries
  (Créé / Modifié with short detail, actor, time) AND their slot assignments (date only, slot
  irrelevant), from GET /api/patients/:id/audit + /history.
- **Réglages** — edit infoBlock; user list (email, initials — editable inline via
  PUT /api/users/initials —, statut, date) + "Inviter" (email); "Jours fériés" section:
  CRUD list of holidays (date picker + name field, add/edit/delete, sorted ascending,
  via GET/PUT/DELETE /api/holidays) — the only place holidays are managed.

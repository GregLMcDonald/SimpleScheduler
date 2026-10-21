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
type ArchiveReasonCode = 'abandon_tx' | 'cessation_md' | 'autre';

interface Patient {
  id: string;                    // uuid v4
  status: PatientStatus;
  firstName: string | null;      // null iff status === 'supprime' (purged)
  lastName: string | null;       // idem
  fileNumber: string | null;     // idem — file number is PII, purged too
  attendingPhysician: string | null; // "Médecin traitant" — free text (name of the referring
                                 // physician); stored inside the encrypted blob; "" = unset;
                                 // null iff purged. Max 500 chars.
  preferences: string | null;    // free text, scheduling preferences ONLY (logistics, no clinical
                                 // info); PII → stored inside the encrypted blob; "" = unset;
                                 // null iff purged. Max 500 chars.
  archiveReason: string | null;  // French rendering of the archive motif(s); non-null ONLY while
                                 // status === 'archive'. Set exclusively by POST /:id/archive
                                 // (never by POST/PUT), wiped by reactivate, gone after purge.
  frequency: Frequency;
  note: string;                  // legacy, unused by the UI (kept for API compat)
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
                                                          // doctor = display name of the physician
                                                          // covering that week ("" = unset). Stored as
                                                          // plain text: the SPA "stamps" the chosen
                                                          // Settings.doctors label into it, so a
                                                          // later rename/removal of the option never
                                                          // rewrites past weeks.

interface Settings {
  infoBlock: string;             // fixed text printed for the surgical team
  doctors: string[];             // configurable "Médecin de la semaine" options, in display
                                 // order; unique, trimmed, non-empty, ≤ 120 chars each, ≤ 50
                                 // entries; [] when unset (legacy items lack the attribute)
}

interface AuditEntry {
  id: string;
  timestamp: string;             // ISO 8601
  actor: string;                 // user email from Cognito token
  action: string;                // e.g. 'patient.create', 'patient.purge', 'slot.assign',
                                 // 'slot.status', 'slot.clear', 'holiday.set', 'holiday.unset',
                                 // 'settings.update', 'user.invite', 'user.delete'
  entityType: 'patient' | 'slot' | 'holiday' | 'week' | 'settings' | 'user';
  entityId: string;              // patientId, "date#slot", date, 'settings', or email-less user id
  summary: string;               // NEVER contains PII ("Patient modifié", "Case attribuée")
  detail: string | null;         // human-readable diff, MAY contain PII, stored KMS-encrypted;
                                 // null after the patient is purged
  patientId?: string;            // present when entityType is 'patient' or 'slot' (derived from
                                 // the AUDIT#<patientId> partition; a UUID, not PII) — the SPA
                                 // joins it against the patient list for display
}

interface AppUser {
  email: string; status: string; createdAt: string; initials: string;
  deleted?: true;                // archived (soft-deleted) users only
  deletedAt?: string;            // idem, ISO 8601
}
// initials: short display identity ("" = unset → UI falls back to email). Stored as a
// USER#<email>/META item in DynamoDB (NOT a Cognito custom attribute — adding one to an
// existing pool forces pool replacement). Audit entries always store the actor EMAIL;
// the SPA maps email → initials at display time everywhere an actor is shown.
//
// User deletion is a soft delete: the Cognito account is removed (which frees the email for
// a future re-invitation) but a USERDEL# tombstone keeps {archivedEmail, initials, deletedAt}
// so historical actor emails still resolve to a label. GET /api/users returns active users
// plus tombstones (status "DELETED", deleted: true). SPA email→label resolution rule:
// an ACTIVE user with that email wins; otherwise the tombstone with the NEWEST deletedAt.
// A re-invited email therefore makes past labels approximate — accepted at this scale.
```

### Archive semantics

`POST /api/patients/:id/archive` requires a motif:
- Body `{reasons: ArchiveReasonCode[], otherText?: string}`. `reasons` non-empty, known codes
  only, deduplicated. `otherText` (trimmed, ≤ 500 chars) is REQUIRED iff `reasons` includes
  `'autre'`, and rejected otherwise. 409 if the patient is already archived or purged.
- French labels (also the UI checklist strings): `abandon_tx` → "Abandon du traitement",
  `cessation_md` → "Cessation par le MD traitant", `autre` → "Autre : <texte>".
  The rendering joined with "; " is stored as `archiveReason` (with the codes) inside the
  patient's encrypted blob, and the audit entry `patient.archive` carries an encrypted
  detail "Motif d'archivage : <rendu>".
- `POST /api/patients/:id/reactivate` takes no body and WIPES `archiveReason`/codes from the
  encrypted blob: re-archiving later starts from a blank motif (history keeps the old one in
  the previous archive entry's encrypted detail until purge).

### Purge semantics (irreversible)

`POST /api/patients/:id/purge`:
1. Audit sweep of `AUDIT#<patientId>`: entries with entityType `patient` (create/update/
   archive/reactivate history — i.e. changes to patient attributes, motifs included) are
   **hard-deleted**; entries with entityType `slot` (appointment history) are kept with their
   encrypted `detail` attribute removed.
2. Patient item: firstName/lastName/fileNumber/attendingPhysician/preferences/archiveReason set to null
   (encrypted blob removed — this nulls every free-form note), note cleared, status
   `supprime`, `deletedAt` set.
3. One new audit entry: action `patient.purge`, summary "Patient supprimé" (no PII) — written
   after the sweep, it survives (re-purge is blocked by a 409 on status `supprime`).
4. Slot assignments keep their `patientId`; the UI renders them as
   "Supprimé le {deletedAt}" by joining on the patient list.

Consequences: after purge, `GET /api/patients/:id/audit` returns only the purge entry plus
detail-stripped slot entries, and past days in the global Historique no longer show that
patient's attribute-change events (the purge dialog warns about this).

## API endpoints

All under `/api`, all require valid Bearer token, all JSON. Errors: `{ "error": "<French message>" }`
with appropriate 4xx/5xx. 401 for missing/invalid token.

| Method & path | Body | Returns |
|---|---|---|
| GET `/api/patients` | — | `Patient[]` — ALL patients incl. archive/supprime (SPA filters) |
| GET `/api/patients/:id` | — | `Patient` (single, with computed lastTreatment/nextTreatment) |
| POST `/api/patients` | `{firstName, lastName, fileNumber, frequency, attendingPhysician?, preferences?, note?}` | `Patient` (201) |
| PUT `/api/patients/:id` | any subset of the POST fields | `Patient` |
| POST `/api/patients/:id/archive` | `{reasons: ArchiveReasonCode[], otherText?}` (see Archive semantics) | `Patient` |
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
| PUT `/api/settings` | `{infoBlock?, doctors?}` — any subset; omitted fields keep their value | `Settings` |
| GET `/api/audit?limit=50&cursor=<opaque>[&from=YYYY-MM-DD&to=YYYY-MM-DD]` | — | `{entries: AuditEntry[], cursor: string \| null}` (desc); `from`/`to` (both or neither, from ≤ to) bound the list to a closed range of America/Toronto calendar days (local midnight bounds on the UTC timestamps) via the gsi1 key condition — no cost beyond the entries scanned |
| GET `/api/audit?date=YYYY-MM-DD` | — | `{entries: AuditEntry[]}` — all entries whose timestamp falls on that date, ASCENDING (chronological); `date` and `cursor` are mutually exclusive |
| GET `/api/users` | — | `AppUser[]` (active users with initials merged from USER# items, then soft-deleted tombstones flagged `deleted: true`) |
| POST `/api/users/invite` | `{email}` | `{ok: true}` — Cognito AdminCreateUser, temp password emailed |
| POST `/api/users/delete` | `{email}` — email in BODY (not URL) | `{ok: true}` — writes a USERDEL# tombstone, removes the USER# item, Cognito AdminDeleteUser. 403 when a user targets their own account; 404 if unknown |
| PUT `/api/users/initials` | `{email, initials}` — email in BODY (not URL); initials trimmed, ≤ 8 chars, "" clears | `AppUser` |

Audit filters: `GET /api/audit` also accepts optional `entityType=<enum value>` and
`actor=<email>` params, combinable with each other and with either `cursor`/`from`/`to` or `date`
(actor is an email but arrives in a query string only as an exact-match filter on staff —
not patient PII). Filtering uses a `FilterExpression` with an internal fill-the-limit loop,
so a returned page may be shorter than `limit` even when a `cursor` is returned; an empty
`entries` with a non-null `cursor` means "keep paging".

Validation: reject weekend dates for slots; reject assigning a non-`actif` patient;
reject unknown patientId; frequency `times` and `perWeeks` are integers `>= 1` with NO upper
bound (UI number inputs likewise have min=1 and no max).

## DynamoDB single table

Table `simplescheduler`, keys `pk`/`sk` (S). GSI `gsi1` with `gsi1pk`/`gsi1sk` (S), projection ALL.
PITR enabled. SSE with the customer-managed KMS key.

| Entity | pk | sk | gsi1pk | gsi1sk | notes |
|---|---|---|---|---|---|
| Patient | `PATIENT#<id>` | `META` | `PATIENT` | `<id>` | `enc` attr = KMS ciphertext (base64) of JSON `{firstName,lastName,fileNumber,attendingPhysician?,preferences?,archiveReasonCodes?,archiveReason?}`; removed on purge. Older ciphertexts lack the optional fields — readers default them (absence-tolerant, no migration; blobs upgrade on next re-encrypt) |
| Slot | `SLOT#<date>` | `<slotId>` | `PATSLOT#<patientId>` | `<date>#<slotId>` | |
| Holiday | `HOLIDAY#<date>` | `META` | `HOLIDAY` | `<date>` | |
| Week | `WEEK#<monday>` | `META` | `WEEK` | `<monday>` | attr `doctor` (S); range query on gsi1 like holidays |
| Settings | `SETTINGS` | `META` | — | — | |
| UserProfile | `USER#<email>` | `META` | — | — | attr `initials` (S); read via BatchGet against the Cognito user list |
| UserTombstone | `USERDEL#<uuid>` | `META` | `USERDEL` | `<deletedAt>#<uuid>` | attrs `archivedEmail`, `initials`, `deletedAt`; written on user delete; listed via gsi1 (chronological) |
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
- Free-text patient fields (`attendingPhysician`, `preferences`, archive `otherText`) are PII by assumption: they are
  KMS-encrypted inside `enc`/`encDetail` before DynamoDB, capped at 500 chars, intended for
  scheduling logistics (not clinical notes), and nulled by purge (see SECURITY.md for the
  Law 25 rationale). The audit diff for a preferences change is the value-free
  "Préférences modifiées"; the diff for the attending physician is "Médecin traitant modifié".
- localStorage holds display preferences only, namespaced per user by Cognito `sub`
  (`horaire.<sub>.<pref>`) — a UUID, never an email, never patient data.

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
  Every password input has a show/hide toggle (eye icon, "Afficher le mot de passe" /
  "Masquer le mot de passe") — login, first-connection change, and reset forms alike.
  "Mot de passe oublié ?" link → self-service reset (Cognito ForgotPassword): step 1 asks the
  email and always shows the same neutral confirmation ("Si un compte existe pour ce courriel,
  un code de réinitialisation a été envoyé." — the pool hides user existence); step 2 asks the
  emailed code + new password (+ confirmation). The reset-code email is French
  (verification_message_template in Terraform).
- **Horaire** (default) — shows 1 to 4 week grids stacked vertically (segmented control in the
  top controls row; preference stored per user in localStorage, default 1). Each grid: compact
  Mon–Fri columns headed "DD/MM" (plus short weekday), three unlabeled slot rows (no slot-name
  column); a 15-slot grid must fit small/mobile viewports. Patient names render "Prénom Nom",
  small, no file number, no status controls (the API status field stays but the UI always
  writes 'planifie'). Today's column is visually highlighted when it's a weekday.
  Navigation ‹/› moves the FIRST displayed week by one week; "Aujourd'hui" makes the current
  week the first. No standalone "Semaine du …" label in the controls row; each grid carries its
  own small week heading ("Semaine du <date>") with the week's doctor right-aligned. When the
  week has no doctor, a `<select>` ("Médecin de la semaine…") lists `Settings.doctors`; picking
  one saves immediately (PUT /api/weeks with the option label). When a doctor is set, the name
  shows with a pencil; the pencil swaps in the same select (current value preselected — a
  legacy free-text value that matches no option appears as a disabled first entry — plus an
  "Effacer" entry that clears the week). Escape/blur cancels. If no options are configured yet,
  the select is replaced by the former free-text input. One GET /api/schedule fetch covers the whole
  visible range (≤ 4 weeks, under the 55-day API cap).
  Assignment interaction: tap an empty slot to select it, then tap a patient row in the
  "Patients actifs" palette below the grids → assigned. Rows can also be dragged (long-press
  pickup on touch): palette→slot assigns, slot→slot moves (across weeks too), and an assigned
  patient can be removed (tap the assigned cell → "Retirer", and/or drag to a discard zone).
  Selecting a palette row (tap) also HIGHLIGHTS every visible cell already assigned to that
  patient, answering "when is this patient already scheduled".
  Palette layout: SINGLE COLUMN, one row per actif patient: [card button — the drag/tap
  handle, with the visible-range count badge] then, to its right, the frequency, last and next
  treatment columns. The card shows the patient's FULL name (wrapping allowed — never
  truncated in the palette) and, underneath, the `preferences` text in a smaller, lighter
  style. Rows keep a 44px minimum touch target but grow vertically as needed.
  Frequency representation is FIXED to "X:Y" (X fois par Y semaines); the former
  X:Y / interval-in-days toggle and its "?" explainer are removed from the UI (the
  interval-in-days formatters remain in code, unused, in case the preference returns).
  Férié days are styled distinctly (muted + holiday name shown in that day's header) but
  scheduling there is NOT blocked, and there are NO holiday set/remove actions on this screen —
  holidays are managed in Réglages. Slots of purged patients show "Supprimé le <date>".
- **Patients** — roster table (actif by default, toggle for archived): single "Nom" column with
  the full name and, underneath in a smaller, lighter style, the `attendingPhysician` and
  `preferences` when set (same rendering as the palette card, minus the file number), plus
  N° dossier and Fréquence. Clicking anywhere on a row opens the edit dialog (same as
  "Modifier"). No note field anywhere (API keeps
  accepting it; UI drops it). The create/edit form includes an optional "Médecin traitant"
  text input, an optional "Préférences" textarea
  (≤ 500 chars) and, on CREATE only, an optional "Premier traitement" block (weekday date +
  slot): the SPA then calls POST /api/patients followed by PUT /api/schedule/slot (status
  'donne' when the date is today or earlier, else 'planifie') so `lastTreatment` is meaningful
  immediately; if the slot call fails the patient stays created and the form reports
  "Patient créé, mais la case est déjà occupée." Actions must be compact and mobile-friendly
  (icon buttons or a "⋯" overflow menu, not wide labeled buttons): Modifier, Archiver/Réactiver,
  Historique, and (archived only) purge with type-SUPPRIMER confirm (dialog also warns that the
  patient's attribute-change history will be erased). Archiving — from this page OR from the
  palette — opens the motif dialog: checklist "Abandon du traitement" / "Cessation par le
  MD traitant" / "Autre", where checking "Autre" reveals a required text field; confirm
  is disabled until the motif is valid. Reactivating asks nothing. Archived rows show their
  `archiveReason`.
- **Impression** — pick start week + number of weeks (1–4); the document header shows the
  print date ("Imprimé le <date longue fr-CA>"); renders a print-optimized layout:
  one grid per week (column headers abbreviated "lun. 14 sept."; cells: "Prénom Nom"), week
  doctor shown by each week table, férié days marked, then a "Patients actifs" block listing
  EVERY actif patient (not only those scheduled in the printed range), sorted by family name,
  with columns: Nom (bold full name, then ONE flowed line "dossier • médecin traitant •
  préférences", parts omitted when empty), Fréq. ("1 / 3 sem.", "4 / sem."), Tx dern.
  (`lastTreatment`) and Tx proch. (`nextTreatment`) as "JJ/MM" or "—", and the `infoBlock`.
  Layout is dense on purpose: two weeks plus ~8 roster rows must fit one Letter page. Header
  rows carry a heavy bottom rule as well as a tint, because mobile browsers commonly drop
  background colours when printing. `@media print`
  stylesheet, "Imprimer" → `window.print()`.
- **Historique** — filterable event log, ONE layout for every mode: a compact list, newest
  first, of (date + time · actor initials · summary with the patient badge when relevant ·
  detail underneath). Filter bar, left to right: Type (Patients / Horaire / Congés / Semaines /
  Réglages / Utilisateurs → entityType), Patient (select, "Prénom Nom" fr-CA alphabetical,
  purged patients as "Patient supprimé (le <date>)"; DISABLED — and cleared — when the chosen
  type is not patient-related, i.e. anything but "Tous les types" / Patients / Horaire),
  Utilisateur (select incl. soft-deleted users). Period row: presets "7 derniers jours"
  (default) / "30 derniers jours" / "Tout" and a "Du … au …" date-range pair; editing a date
  deselects the presets. Data:
  1. No patient filter → GET /api/audit with `entityType`/`actor`/`from`/`to`, cursor-paged
     with a "Charger plus" button ("Tout" sends no range).
  2. Patient filter active → GET /api/patients/:id/audit (that patient's whole partition,
     fiche changes AND slot events), filtered client-side by type / actor / period.
  The patient filter is deep-linkable (`/historique?patient=<id>` — a UUID, not PII); the
  patient badge on a row sets it. Actor shown as their initials (email→label map from
  /api/users, active-wins/newest-tombstone rule), falling back to the email. Empty state:
  "Aucun événement pour cette période."
- **Nav** — on small viewports (≤ 720px) the top nav collapses to a brand + hamburger button
  opening a menu (links, user identity, Déconnexion); no wrapped multi-row nav.
- **Patient history** (modal from Patients) — merged, chronological: the patient's audit entries
  (Créé / Modifié with short detail, actor, time) AND their slot assignments (date only, slot
  irrelevant), from GET /api/patients/:id/audit + /history. Includes a "Voir dans l'historique"
  link deep-linking to the Historique page pre-filtered on that patient
  (`/historique?patient=<id>` — a UUID, not PII).
- **Réglages** — edit infoBlock; "Médecins de la semaine" section: ordered list of names
  (add / remove, saved via PUT /api/settings `{doctors}`) that feeds the Horaire select —
  removing a name never alters weeks already stamped with it; user list (email, initials — editable inline via
  PUT /api/users/initials —, statut, date) + "Inviter" (email) + per-user "Retirer" action (all list/table row removals use "Retirer"; only the patient purge says "Supprimer définitivement")
  with a French confirm dialog (explains the account is removed, the email can be re-invited,
  and history keeps showing their initials/email); soft-deleted users hidden behind an
  "Afficher les utilisateurs supprimés" toggle; own account not deletable. "Jours fériés"
  section: CRUD list of holidays (date picker + name field, add/edit/delete, sorted ascending,
  via GET/PUT/DELETE /api/holidays) — the only place holidays are managed.

# DynamoDB primer — how this app uses it

A guide for reading `infra/data.tf` and the query code in `api/src/routes/`. Assumes you know
SQL databases; DynamoDB is different in ways that explain every odd-looking line in our code.

## The mental model

DynamoDB is not a relational database. There are no joins, no ad-hoc `WHERE` clauses, no
schema beyond the key attributes. It is a giant distributed **key-value/wide-column store**:

- An **item** is a JSON-ish document (attributes of various types). Items in the same table
  can have completely different shapes — only the key attributes are mandatory.
- Every item is addressed by a **partition key** (`pk`) and, in our table, a **sort key**
  (`sk`). The pair must be unique. The partition key decides *where* the item physically
  lives (it's hashed across storage partitions); the sort key orders items *within* one
  partition.
- The only fast operations are: fetch one item by exact `pk`+`sk` (**GetItem**), and read a
  contiguous, sorted slice of one partition (**Query**: exact `pk`, plus a condition on `sk`
  like `=`, `<=`, `BETWEEN`, `begins_with`). Anything else is a **Scan** — read the whole
  table and filter — which we never do.

The consequence: you don't design tables around entities and then write queries; you design
keys around the queries you'll need. Access patterns first, schema second.

## Single-table design

Instead of one table per entity (patients, slots, holidays…), everything lives in ONE table
(`simplescheduler`), distinguished by key prefixes. This is idiomatic DynamoDB: it lets one
table serve many access patterns without joins.

| Entity | pk | sk | example |
|---|---|---|---|
| Patient | `PATIENT#<uuid>` | `META` | one item per patient |
| Slot assignment | `SLOT#<date>` | `R1` / `R2` / `DEP` | all of a day's slots share one partition |
| Holiday | `HOLIDAY#<date>` | `META` | |
| Week info (doctor) | `WEEK#<monday>` | `META` | |
| Settings | `SETTINGS` | `META` | a singleton |
| User profile (initials) | `USER#<email>` | `META` | |
| Audit entry | `AUDIT#<entityKey>` | `<ISO timestamp>#<rand>` | a patient's audits share one partition, time-ordered |

Reading this table answers "why does `getPatientItem` look like that":

```ts
new GetCommand({ TableName: TABLE, Key: { pk: `PATIENT#${id}`, sk: 'META' } })
```

— exact key, single item, ~5ms. And "get all slots for one day" is a Query on `pk =
SLOT#2026-08-31`, which returns at most 3 items already sorted by slot id.

The audit design exploits sort-key ordering: entries for a patient share `pk =
AUDIT#<patientId>` with a timestamp sort key, so "this patient's history, newest first" is a
single Query with `ScanIndexForward: false` (descending) — and the purge sweep is a Query for
the same partition followed by updates. No index needed.

## The GSI (`gsi1`) — the second lens

A partition key only supports lookups you planned for. "List ALL patients" can't be done with
`pk = PATIENT#<uuid>` (every patient is in a different partition). A **Global Secondary
Index** solves this: it's a shadow copy of the table, automatically maintained, with a
DIFFERENT key pair (`gsi1pk`/`gsi1sk`). Items opt in by carrying those attributes.

| Entity | gsi1pk | gsi1sk | access pattern it serves |
|---|---|---|---|
| Patient | `PATIENT` | `<uuid>` | list all patients (one Query) |
| Slot | `PATSLOT#<patientId>` | `<date>#<slot>` | a patient's treatment history; lastTreatment/nextTreatment |
| Holiday | `HOLIDAY` | `<date>` | holidays in a date range (`BETWEEN`) |
| Week | `WEEK` | `<monday>` | week doctors in a date range |
| Audit | `AUDIT` | `<timestamp>#<rand>` | global audit feed (desc) or one day (`begins_with '<date>T'`) |

So `getLastTreatment` reads:

```ts
KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk <= :sk',   // :pk = PATSLOT#<id>, :sk = today#~
ScanIndexForward: false,  // walk the partition backwards (latest first)
Limit: 1,                 // stop after one item
```

— "the newest slot on or before today", answered by reading exactly one item. The `#~` trick:
`~` sorts after any date/slot character, so `<= today#~` includes all of today's slots.
`nextTreatment` is the mirror image (`>`, ascending, Limit 1).

`projection ALL` in the Terraform means the GSI stores full item copies, so a GSI query never
needs a second fetch to the base table.

## Why some things look like workarounds

- **Schedule range = one Query per weekday** (`schedule.ts`): slot partitions are per-day, and
  you can't Query multiple partition keys at once. Five to twenty parallel Queries of ≤3 items
  each is idiomatic and fast (~50–70ms total, as measured), not a hack. The alternative (a
  second GSI keyed for date ranges) wasn't worth an index for this size.
- **Pagination loops** (`do { … } while (lastKey)`): a Query returns at most 1MB per call plus
  a `LastEvaluatedKey` cursor. Our data never hits that, but the loops make correctness not
  depend on data staying small. The audit list's opaque `cursor` is exactly this key,
  base64-encoded and handed to the SPA.
- **BatchGetItem** (`users.ts`): fetches many exact keys in one round trip (used to merge
  initials for all Cognito users). It can return `UnprocessedKeys` under throttling, hence
  the retry loop.
- **No transactions here**: a slot "move" is a Delete + Put. If the second call failed, you'd
  briefly have neither — visible, and fixable by re-assigning. DynamoDB does have
  transactions (`TransactWriteItems`); we skipped them for simplicity at this risk level.

## What `infra/data.tf` actually sets up

```hcl
billing_mode = "PAY_PER_REQUEST"   # on-demand: no capacity planning, pay per million requests
                                    # (~$0.35/M reads); at our volume, ~zero. The alternative
                                    # (provisioned RCU/WCU) only wins at sustained high traffic.
hash_key  = "pk"                    # DynamoDB's name for the partition key
range_key = "sk"                    # …and the sort key
attribute { … }                     # ONLY key attributes are declared — everything else is schemaless
global_secondary_index "gsi1"       # the second lens (above), projection ALL
point_in_time_recovery              # continuous backup, restore to any second in 35 days
server_side_encryption + CMK        # whole-table encryption under our KMS key (see SECURITY.md —
                                    # distinct from the app-level `enc` field encryption)
lifecycle { prevent_destroy }       # terraform refuses to ever delete the table
```

## Reading the API code

`db.ts` exports a `DynamoDBDocumentClient` — the flavor of the SDK that speaks plain JS values
(`{ pk: 'PATIENT#…' }`) instead of DynamoDB's typed wire format (`{ pk: { S: 'PATIENT#…' } }`).
The commands you'll see, in decreasing frequency:

- `QueryCommand` — read a sorted slice of one partition (table or GSI). The workhorse.
- `GetCommand` / `PutCommand` / `UpdateCommand` / `DeleteCommand` — single-item CRUD by exact key.
- `BatchGetCommand` — many exact keys, one round trip.

There is deliberately no `ScanCommand` anywhere in the API: if a new feature seems to need
one, it needs a new key pattern or GSI instead. Admin scripts are the exception — a one-off
maintenance sweep over the whole table (e.g. `scripts/reset-data.mjs`) is exactly what Scan
is for, and no key pattern enumerates "everything".

## Versus PostgreSQL and MongoDB

They are NOT functionally equivalent, and "schemaless" is a red herring: MongoDB is
schemaless *and* supports rich ad-hoc queries on any field; DynamoDB's defining constraint is
its **query model** (keys only), not its lack of schema. The real axis is *query flexibility
vs operational model*.

| | DynamoDB | PostgreSQL | MongoDB |
|---|---|---|---|
| **Query flexibility** | Keys only — access patterns designed up front; new question may mean new GSI | Anything: joins, aggregates, ad-hoc `WHERE`, full SQL | Rich ad-hoc queries + aggregation pipeline on any field; secondary indexes at will |
| **Schema** | Schemaless beyond keys | Enforced schema, migrations | Schemaless (optional validation) |
| **Transactions / integrity** | Limited (TransactWrite ≤ 100 items); no FKs, no constraints | Full ACID, foreign keys, constraints, triggers | Multi-document ACID since 4.0, weaker ecosystem habits around it |
| **Serverless fit** | Native: pay-per-request, zero idle cost, no connections, IAM auth | Needs a running server (RDS ≈ $15+/mo idle) or serverless variants (Aurora Serverless ≈ $40+/mo floor; Neon/Supabase = third party); connection pooling pain with Lambda | Atlas Serverless exists (third party); classic Mongo needs a running cluster |
| **Ops burden** | None: no patching, no capacity, no vacuum | Real: version upgrades, connection limits, tuning (managed RDS reduces, not removes) | Real, or outsourced to Atlas |
| **Latency at our scale** | Single-digit ms per key op, flat forever | Comparable once connected; connection setup hurts cold Lambdas | Comparable via driver |
| **Scaling story** | Automatic, effectively unlimited, no re-architecture | Vertical first; serious horizontal scale is work | Horizontal via sharding, operationally involved |
| **Cost at THIS app's size** | ~$0/month | ~$15–40/month floor | ~$0 (Atlas free tier) to ~$10+/month |
| **Analytics / reporting** | Poor — export to S3/Athena for anything aggregate | Excellent, it's the reference | Good (aggregation pipeline) |
| **Lock-in** | High: AWS-only, query model doesn't port | Low: runs anywhere, SQL is universal | Medium: runs anywhere, Mongo-specific API |

Why DynamoDB won *here*: the access patterns are few, known, and stable (a schedule grid, a
16-patient roster, an audit trail); traffic is tiny and bursty (perfect for pay-per-request);
there is no ops staff; and Lambda + IAM + KMS integration is native. The classic reasons to
prefer PostgreSQL — ad-hoc queries, reporting, relational integrity, portability — barely
apply to a 3-user scheduling tool. If this app ever grew real reporting needs ("attendance
rates by quarter"), the honest move is exporting to something query-flexible rather than
bending DynamoDB into analytics.

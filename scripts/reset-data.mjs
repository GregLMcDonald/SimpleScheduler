// reset-data.mjs — permanently delete all patients, slot assignments, and audit
// history from the DynamoDB table, keeping users (profiles + tombstones), settings,
// holidays, and médecin-de-la-semaine entries.
//
// Talks to DynamoDB directly (NOT through the API). Scan is fine here: this is a
// one-off admin sweep over the whole table (see docs/DYNAMODB.md). The script only
// ever reads pk/sk — no PII leaves DynamoDB.
//
// The app should be idle while this runs (a live write racing the scan could survive).
//
// Usage:
//   node scripts/reset-data.mjs                 # dry run: counts per entity type
//   node scripts/reset-data.mjs --yes           # delete (asks to type SUPPRIMER)
//   node scripts/reset-data.mjs --yes --weeks   # also wipe médecin-de-la-semaine
//   node scripts/reset-data.mjs --yes --holidays  # also wipe holidays
//   --table <name>    (default: simplescheduler)
//   --profile <name>  (default: readers-advance — ambient env creds point at the
//                      WRONG account and override AWS_PROFILE, so fromIni is explicit)
//   --region <name>   (default: ca-central-1)

import { createInterface } from 'node:readline/promises';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { BatchWriteCommand, DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { fromIni } from '@aws-sdk/credential-providers';

const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const TABLE = opt('table', 'simplescheduler');
const PROFILE = opt('profile', 'readers-advance');
const REGION = opt('region', 'ca-central-1');
const DELETE_MODE = flag('yes');
const WIPE_WEEKS = flag('weeks');
const WIPE_HOLIDAYS = flag('holidays');

const ddb = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: REGION, credentials: fromIni({ profile: PROFILE }) }),
);

/** pk prefix → entity type + action. Unknown prefixes are ALWAYS kept. */
function classify(pk) {
  if (pk.startsWith('PATIENT#')) return { type: 'patients', del: true };
  if (pk.startsWith('SLOT#')) return { type: 'slot assignments', del: true };
  if (pk.startsWith('AUDIT#')) return { type: 'audit entries', del: true };
  if (pk.startsWith('WEEK#')) return { type: 'week doctors', del: WIPE_WEEKS };
  if (pk.startsWith('HOLIDAY#')) return { type: 'holidays', del: WIPE_HOLIDAYS };
  if (pk.startsWith('USER#')) return { type: 'user profiles', del: false };
  if (pk.startsWith('USERDEL#')) return { type: 'user tombstones', del: false };
  if (pk === 'SETTINGS') return { type: 'settings', del: false };
  return { type: `UNKNOWN (${pk.split('#')[0]})`, del: false, unknown: true };
}

async function scanKeys() {
  const keys = [];
  let lastKey;
  do {
    const out = await ddb.send(
      new ScanCommand({
        TableName: TABLE,
        ProjectionExpression: 'pk, sk',
        ExclusiveStartKey: lastKey,
      }),
    );
    keys.push(...(out.Items ?? []));
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);
  return keys;
}

async function batchDelete(keys) {
  let deleted = 0;
  for (let i = 0; i < keys.length; i += 25) {
    let requests = keys.slice(i, i + 25).map((k) => ({ DeleteRequest: { Key: k } }));
    for (let attempt = 0; requests.length > 0; attempt++) {
      const out = await ddb.send(new BatchWriteCommand({ RequestItems: { [TABLE]: requests } }));
      const unprocessed = out.UnprocessedItems?.[TABLE];
      if (!unprocessed || unprocessed.length === 0) break;
      if (attempt >= 5) {
        throw new Error(`BatchWrite: ${unprocessed.length} items still unprocessed after retries`);
      }
      await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
      requests = unprocessed;
    }
    deleted += Math.min(25, keys.length - i);
    if (deleted % 500 === 0 || deleted === keys.length) {
      console.log(`  deleted ${deleted}/${keys.length}`);
    }
  }
}

const keys = await scanKeys();

const counts = new Map();
const toDelete = [];
let unknownSeen = false;
for (const k of keys) {
  const { type, del, unknown } = classify(k.pk);
  const label = `${type} — ${del ? 'DELETE' : 'keep'}`;
  counts.set(label, (counts.get(label) ?? 0) + 1);
  if (unknown) unknownSeen = true;
  if (del) toDelete.push({ pk: k.pk, sk: k.sk });
}

console.log(`Table ${TABLE} (${REGION}, profile ${PROFILE}) — ${keys.length} items:\n`);
for (const [label, n] of [...counts.entries()].sort()) {
  console.log(`  ${String(n).padStart(6)}  ${label}`);
}
if (unknownSeen) {
  console.warn('\n⚠ Unknown pk prefixes found — those items are kept. Investigate before rerunning.');
}
console.log(`\n${toDelete.length} items would be deleted.`);

if (!DELETE_MODE) {
  console.log('\nDry run (default). Rerun with --yes to delete.');
  process.exit(0);
}
if (toDelete.length === 0) {
  console.log('Nothing to delete.');
  process.exit(0);
}

const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question(
  `\nThis permanently deletes ${toDelete.length} items. Type SUPPRIMER to confirm: `,
);
rl.close();
if (answer.trim() !== 'SUPPRIMER') {
  console.log('Aborted — nothing deleted.');
  process.exit(1);
}

await batchDelete(toDelete);
console.log('Done.');

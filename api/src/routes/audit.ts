import { Hono } from 'hono';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { type AuditItem, auditItemToEntry } from '../audit';
import { type AppEnv, type AuditEntry, isValidDate, torontoMidnightUtc } from '../types';

function encodeCursor(key: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (typeof parsed !== 'object' || parsed === null) return null;
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

const ENTITY_TYPES = ['patient', 'slot', 'holiday', 'week', 'settings', 'user'] as const;

interface Filters {
  entityType?: string;
  actor?: string;
}

function filterParams(f: Filters): {
  FilterExpression?: string;
  ExpressionAttributeNames?: Record<string, string>;
  values: Record<string, unknown>;
} {
  const clauses: string[] = [];
  const names: Record<string, string> = {};
  const values: Record<string, unknown> = {};
  if (f.entityType) {
    clauses.push('entityType = :et');
    values[':et'] = f.entityType;
  }
  if (f.actor) {
    // "actor" is a DynamoDB reserved word.
    names['#a'] = 'actor';
    clauses.push('#a = :actor');
    values[':actor'] = f.actor;
  }
  return {
    FilterExpression: clauses.length > 0 ? clauses.join(' AND ') : undefined,
    ExpressionAttributeNames: Object.keys(names).length > 0 ? names : undefined,
    values,
  };
}

// Max internal pages per request when a filter is active — bounds latency; the
// client keeps paging with the returned cursor (a short or empty page is valid).
const MAX_FILL_PAGES = 20;

export const audit = new Hono<AppEnv>();

// GET /api/audit?limit=50&cursor=<opaque>[&from=YYYY-MM-DD&to=YYYY-MM-DD] — newest first,
//   optionally bounded to a closed date range (both bounds required together)
// GET /api/audit?date=YYYY-MM-DD — that day's entries, ascending, no pagination
// Optional filters on both modes: &entityType=<enum>&actor=<email> (exact match;
// staff emails, not patient PII — see CONTRACT.md).
audit.get('/', async (c) => {
  const filters: Filters = {};
  const entityTypeRaw = c.req.query('entityType');
  if (entityTypeRaw !== undefined) {
    if (!(ENTITY_TYPES as readonly string[]).includes(entityTypeRaw)) {
      return c.json({ error: 'Paramètre entityType invalide' }, 400);
    }
    filters.entityType = entityTypeRaw;
  }
  const actorRaw = c.req.query('actor');
  if (actorRaw !== undefined) {
    if (actorRaw.trim() === '') return c.json({ error: 'Paramètre actor invalide' }, 400);
    filters.actor = actorRaw.trim();
  }
  const { FilterExpression, ExpressionAttributeNames, values } = filterParams(filters);

  const dateRaw = c.req.query('date');
  if (dateRaw !== undefined) {
    if (c.req.query('cursor') !== undefined) {
      return c.json({ error: 'Les paramètres date et cursor sont mutuellement exclusifs' }, 400);
    }
    if (c.req.query('from') !== undefined || c.req.query('to') !== undefined) {
      return c.json({ error: 'Les paramètres date et from/to sont mutuellement exclusifs' }, 400);
    }
    if (!isValidDate(dateRaw)) {
      return c.json({ error: 'Paramètre date invalide (format AAAA-MM-JJ)' }, 400);
    }

    // gsi1sk = `<ISO timestamp>#<shortRand>` (e.g. "2026-08-26T14:03:22.123Z#ab12cd34"),
    // so all of a day's entries share the `<date>T` prefix.
    const items: AuditItem[] = [];
    let lastKey: Record<string, unknown> | undefined;
    do {
      const out = await ddb.send(
        new QueryCommand({
          TableName: TABLE,
          IndexName: 'gsi1',
          KeyConditionExpression: 'gsi1pk = :pk AND begins_with(gsi1sk, :prefix)',
          FilterExpression,
          ExpressionAttributeNames,
          ExpressionAttributeValues: { ':pk': 'AUDIT', ':prefix': `${dateRaw}T`, ...values },
          ScanIndexForward: true,
          ExclusiveStartKey: lastKey,
        }),
      );
      items.push(...((out.Items ?? []) as AuditItem[]));
      lastKey = out.LastEvaluatedKey;
    } while (lastKey);

    const entries: AuditEntry[] = await Promise.all(items.map(auditItemToEntry));
    return c.json({ entries });
  }

  const limitRaw = c.req.query('limit');
  let limit = 50;
  if (limitRaw !== undefined) {
    const n = Number(limitRaw);
    if (!Number.isInteger(n) || n < 1 || n > 200) {
      return c.json({ error: 'Paramètre limit invalide (1 à 200)' }, 400);
    }
    limit = n;
  }

  // Optional closed date range in the user's (Toronto) days: gsi1sk is
  // `<ISO UTC timestamp>#<rand>`, so bound it by local midnight of `from` and of
  // the day after `to` (an entry at that exact millisecond is a negligible edge).
  const fromRaw = c.req.query('from');
  const toRaw = c.req.query('to');
  if ((fromRaw === undefined) !== (toRaw === undefined)) {
    return c.json({ error: 'Les paramètres from et to doivent être fournis ensemble' }, 400);
  }
  if (fromRaw !== undefined && (!isValidDate(fromRaw) || !isValidDate(toRaw))) {
    return c.json({ error: 'Paramètres from/to invalides (format AAAA-MM-JJ)' }, 400);
  }
  if (fromRaw !== undefined && toRaw !== undefined && fromRaw > toRaw) {
    return c.json({ error: 'Le paramètre from doit précéder to' }, 400);
  }
  const ranged = fromRaw !== undefined && toRaw !== undefined;

  let exclusiveStartKey: Record<string, unknown> | undefined;
  const cursorRaw = c.req.query('cursor');
  if (cursorRaw) {
    const decoded = decodeCursor(cursorRaw);
    if (!decoded) return c.json({ error: 'Curseur invalide' }, 400);
    exclusiveStartKey = decoded;
  }

  // Fill-the-limit loop: Limit applies BEFORE the FilterExpression, so a filtered
  // page may hold fewer matches than requested — keep querying until the page is
  // full, the partition is exhausted, or the internal page cap is hit.
  const matches: AuditItem[] = [];
  let lastKey = exclusiveStartKey;
  let exhausted = false;
  for (let page = 0; page < MAX_FILL_PAGES; page++) {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: ranged
          ? 'gsi1pk = :pk AND gsi1sk BETWEEN :from AND :to'
          : 'gsi1pk = :pk',
        FilterExpression,
        ExpressionAttributeNames,
        ExpressionAttributeValues: {
          ':pk': 'AUDIT',
          ...(ranged
            ? { ':from': torontoMidnightUtc(fromRaw), ':to': torontoMidnightUtc(toRaw, 1) }
            : {}),
          ...values,
        },
        ScanIndexForward: false,
        Limit: limit,
        ExclusiveStartKey: lastKey,
      }),
    );
    matches.push(...((out.Items ?? []) as AuditItem[]));
    lastKey = out.LastEvaluatedKey;
    if (!lastKey) {
      exhausted = true;
      break;
    }
    if (matches.length >= limit) break;
  }

  // When trimming excess matches, the cursor must resume right after the LAST
  // RETURNED item (not after the fetched page) or the trimmed matches would be
  // skipped — rebuild the ExclusiveStartKey from that item's index keys.
  const returned = matches.slice(0, limit);
  let cursor: string | null = null;
  const last = returned[returned.length - 1];
  if (matches.length > limit && last) {
    cursor = encodeCursor({ pk: last.pk, sk: last.sk, gsi1pk: last.gsi1pk, gsi1sk: last.gsi1sk });
  } else if (!exhausted) {
    cursor = lastKey ? encodeCursor(lastKey) : null;
  }

  // Decrypt only what is actually returned.
  const entries: AuditEntry[] = await Promise.all(returned.map(auditItemToEntry));
  return c.json({ entries, cursor });
});

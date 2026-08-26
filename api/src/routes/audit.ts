import { Hono } from 'hono';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { type AuditItem, auditItemToEntry } from '../audit';
import { type AppEnv, type AuditEntry, isValidDate } from '../types';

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

export const audit = new Hono<AppEnv>();

// GET /api/audit?limit=50&cursor=<opaque> — newest first
// GET /api/audit?date=YYYY-MM-DD — that day's entries, ascending, no pagination
audit.get('/', async (c) => {
  const dateRaw = c.req.query('date');
  if (dateRaw !== undefined) {
    if (c.req.query('cursor') !== undefined) {
      return c.json({ error: 'Les paramètres date et cursor sont mutuellement exclusifs' }, 400);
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
          ExpressionAttributeValues: { ':pk': 'AUDIT', ':prefix': `${dateRaw}T` },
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

  let exclusiveStartKey: Record<string, unknown> | undefined;
  const cursorRaw = c.req.query('cursor');
  if (cursorRaw) {
    const decoded = decodeCursor(cursorRaw);
    if (!decoded) return c.json({ error: 'Curseur invalide' }, 400);
    exclusiveStartKey = decoded;
  }

  const out = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk',
      ExpressionAttributeValues: { ':pk': 'AUDIT' },
      ScanIndexForward: false,
      Limit: limit,
      ExclusiveStartKey: exclusiveStartKey,
    }),
  );

  const items = (out.Items ?? []) as AuditItem[];
  const entries: AuditEntry[] = await Promise.all(items.map(auditItemToEntry));

  const cursor = out.LastEvaluatedKey ? encodeCursor(out.LastEvaluatedKey) : null;
  return c.json({ entries, cursor });
});

import { Hono } from 'hono';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { decryptString } from '../crypto';
import type { AppEnv, AuditEntry } from '../types';

interface AuditItem {
  pk: string;
  sk: string;
  id: string;
  timestamp: string;
  actor: string;
  action: string;
  entityType: AuditEntry['entityType'];
  entityId: string;
  summary: string;
  encDetail?: string;
}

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
audit.get('/', async (c) => {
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
  const entries: AuditEntry[] = await Promise.all(
    items.map(async (it) => ({
      id: it.id,
      timestamp: it.timestamp,
      actor: it.actor,
      action: it.action,
      entityType: it.entityType,
      entityId: it.entityId,
      summary: it.summary,
      detail: it.encDetail ? await decryptString(it.encDetail) : null,
    })),
  );

  const cursor = out.LastEvaluatedKey ? encodeCursor(out.LastEvaluatedKey) : null;
  return c.json({ entries, cursor });
});

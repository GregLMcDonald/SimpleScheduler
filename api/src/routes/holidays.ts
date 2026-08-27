import { Hono } from 'hono';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import { type AppEnv, type Holiday, isNonEmptyString, isValidDate } from '../types';

export const holidays = new Hono<AppEnv>();

// GET /api/holidays — all holidays, ascending by date
holidays.get('/', async (c) => {
  const items: Holiday[] = [];
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'HOLIDAY' },
        ExclusiveStartKey: lastKey,
      }),
    );
    for (const it of (out.Items ?? []) as (Holiday & Record<string, unknown>)[]) {
      items.push({ date: it.date, label: it.label });
    }
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);

  return c.json(items);
});

// PUT /api/holidays — {date, label}
holidays.put('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const { date, label } = body;
  if (!isValidDate(date)) return c.json({ error: 'Date invalide (format AAAA-MM-JJ)' }, 400);
  if (!isNonEmptyString(label)) return c.json({ error: 'Libellé du férié requis' }, 400);

  const holiday = { date, label: label.trim() };
  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        pk: `HOLIDAY#${date}`,
        sk: 'META',
        gsi1pk: 'HOLIDAY',
        gsi1sk: date,
        ...holiday,
      },
    }),
  );

  await writeAudit({
    actor: c.get('actor'),
    action: 'holiday.set',
    entityType: 'holiday',
    entityKey: date,
    entityId: date,
    summary: 'Férié défini',
    detail: `Férié ${date}: ${holiday.label}`,
  });

  return c.json(holiday);
});

// DELETE /api/holidays — {date}
holidays.delete('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const { date } = body;
  if (!isValidDate(date)) return c.json({ error: 'Date invalide (format AAAA-MM-JJ)' }, 400);

  const existing = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `HOLIDAY#${date}`, sk: 'META' } }),
  );
  if (!existing.Item) return c.json({ error: 'Férié introuvable' }, 404);

  await ddb.send(
    new DeleteCommand({ TableName: TABLE, Key: { pk: `HOLIDAY#${date}`, sk: 'META' } }),
  );

  await writeAudit({
    actor: c.get('actor'),
    action: 'holiday.unset',
    entityType: 'holiday',
    entityKey: date,
    entityId: date,
    summary: 'Férié retiré',
    detail: `Férié ${date} retiré`,
  });

  return c.json({ ok: true });
});

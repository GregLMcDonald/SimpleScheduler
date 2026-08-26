import { Hono } from 'hono';
import { DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import { type AppEnv, isNonEmptyString, isValidDate } from '../types';

export const holidays = new Hono<AppEnv>();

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

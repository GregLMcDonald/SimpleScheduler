import { Hono } from 'hono';
import { DeleteCommand, GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import { type AppEnv, type WeekInfo, isMonday, isValidDate } from '../types';

const MAX_DOCTOR_LENGTH = 120;

interface WeekItem {
  pk: string;
  sk: string;
  weekStart: string;
  doctor: string;
}

export const weeks = new Hono<AppEnv>();

// PUT /api/weeks — {weekStart, doctor}; empty/whitespace doctor clears
weeks.put('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const { weekStart, doctor } = body;
  if (!isValidDate(weekStart)) return c.json({ error: 'Date invalide (format AAAA-MM-JJ)' }, 400);
  if (!isMonday(weekStart)) return c.json({ error: 'La date de début de semaine doit être un lundi' }, 400);
  if (typeof doctor !== 'string') return c.json({ error: 'Nom du médecin invalide' }, 400);
  const newDoctor = doctor.trim();
  if (newDoctor.length > MAX_DOCTOR_LENGTH) {
    return c.json({ error: `Nom du médecin trop long (maximum ${MAX_DOCTOR_LENGTH} caractères)` }, 400);
  }

  const existing = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `WEEK#${weekStart}`, sk: 'META' } }),
  );
  const prevDoctor = ((existing.Item as WeekItem | undefined) ?? null)?.doctor ?? '';

  const week: WeekInfo = { weekStart, doctor: newDoctor };
  if (newDoctor === prevDoctor) return c.json(week);

  if (newDoctor === '') {
    await ddb.send(
      new DeleteCommand({ TableName: TABLE, Key: { pk: `WEEK#${weekStart}`, sk: 'META' } }),
    );
  } else {
    await ddb.send(
      new PutCommand({
        TableName: TABLE,
        Item: {
          pk: `WEEK#${weekStart}`,
          sk: 'META',
          gsi1pk: 'WEEK',
          gsi1sk: weekStart,
          ...week,
        },
      }),
    );
  }

  await writeAudit({
    actor: c.get('actor'),
    action: 'week.doctor',
    entityType: 'week',
    entityKey: weekStart,
    entityId: weekStart,
    summary: 'Médecin de la semaine modifié',
    detail: `Semaine du ${weekStart} : « ${prevDoctor} » → « ${newDoctor} »`,
  });

  return c.json(week);
});

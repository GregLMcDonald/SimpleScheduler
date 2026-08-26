import { Hono } from 'hono';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import { getPatientItem } from './patients';
import {
  type AppEnv,
  type Holiday,
  type SlotAssignment,
  type WeekInfo,
  isSlotId,
  isSlotStatus,
  isValidDate,
  isWeekday,
} from '../types';

const DAY_MS = 86_400_000;
const MAX_RANGE_DAYS = 55; // 8 weeks

const SLOT_STATUS_LABELS: Record<string, string> = {
  planifie: 'Planifié',
  donne: 'Donné',
  absent: 'Absent',
  annule: 'Annulé',
};

interface SlotItem extends SlotAssignment {
  pk: string;
  sk: string;
}

function slotOf(it: SlotItem): SlotAssignment {
  return { date: it.date, slot: it.slot, patientId: it.patientId, status: it.status, updatedAt: it.updatedAt };
}

export const schedule = new Hono<AppEnv>();

// GET /api/schedule?from=YYYY-MM-DD&to=YYYY-MM-DD
schedule.get('/', async (c) => {
  const from = c.req.query('from');
  const to = c.req.query('to');
  if (!isValidDate(from) || !isValidDate(to)) {
    return c.json({ error: 'Paramètres from/to invalides (format AAAA-MM-JJ)' }, 400);
  }
  const fromMs = Date.parse(`${from}T00:00:00Z`);
  const toMs = Date.parse(`${to}T00:00:00Z`);
  if (toMs < fromMs) {
    return c.json({ error: 'La date de fin précède la date de début' }, 400);
  }
  if ((toMs - fromMs) / DAY_MS > MAX_RANGE_DAYS) {
    return c.json({ error: 'Plage maximale de 8 semaines' }, 400);
  }

  const weekdays: string[] = [];
  for (let t = fromMs; t <= toMs; t += DAY_MS) {
    const d = new Date(t).toISOString().slice(0, 10);
    if (isWeekday(d)) weekdays.push(d);
  }

  const [slotResults, holidayResult, weekResult] = await Promise.all([
    Promise.all(
      weekdays.map((date) =>
        ddb.send(
          new QueryCommand({
            TableName: TABLE,
            KeyConditionExpression: 'pk = :pk',
            ExpressionAttributeValues: { ':pk': `SLOT#${date}` },
          }),
        ),
      ),
    ),
    ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':pk': 'HOLIDAY', ':from': from, ':to': to },
      }),
    ),
    ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk BETWEEN :from AND :to',
        ExpressionAttributeValues: { ':pk': 'WEEK', ':from': from, ':to': to },
      }),
    ),
  ]);

  const slots: SlotAssignment[] = [];
  for (const res of slotResults) {
    for (const it of (res.Items ?? []) as SlotItem[]) slots.push(slotOf(it));
  }
  const holidays: Holiday[] = ((holidayResult.Items ?? []) as (Holiday & Record<string, unknown>)[]).map(
    (h) => ({ date: h.date, label: h.label }),
  );
  const weeks: WeekInfo[] = ((weekResult.Items ?? []) as (WeekInfo & Record<string, unknown>)[]).map(
    (w) => ({ weekStart: w.weekStart, doctor: w.doctor }),
  );

  return c.json({ slots, holidays, weeks });
});

// PUT /api/schedule/slot — assign (status defaults planifie) or update status
schedule.put('/slot', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const { date, slot, patientId, status } = body;
  if (!isValidDate(date)) return c.json({ error: 'Date invalide (format AAAA-MM-JJ)' }, 400);
  if (!isWeekday(date)) return c.json({ error: 'Les cases existent seulement du lundi au vendredi' }, 400);
  if (!isSlotId(slot)) return c.json({ error: 'Case invalide (R1, R2 ou DEP)' }, 400);
  if (typeof patientId !== 'string' || patientId.length === 0) {
    return c.json({ error: 'Patient inconnu' }, 400);
  }
  if (status !== undefined && !isSlotStatus(status)) {
    return c.json({ error: 'Statut invalide' }, 400);
  }

  const patient = await getPatientItem(patientId);
  if (!patient) return c.json({ error: 'Patient inconnu' }, 400);
  if (patient.status !== 'actif') {
    return c.json({ error: 'Seul un patient actif peut être attribué à une case' }, 400);
  }

  const existing = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `SLOT#${date}`, sk: slot } }),
  );
  const prev = (existing.Item as SlotItem | undefined) ?? null;

  const now = new Date().toISOString();
  const assignment: SlotAssignment = {
    date,
    slot,
    patientId,
    status: isSlotStatus(status) ? status : 'planifie',
    updatedAt: now,
  };
  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        pk: `SLOT#${date}`,
        sk: slot,
        gsi1pk: `PATSLOT#${patientId}`,
        gsi1sk: `${date}#${slot}`,
        ...assignment,
      },
    }),
  );

  const isStatusUpdate = prev !== null && prev.patientId === patientId;
  await writeAudit({
    actor: c.get('actor'),
    action: isStatusUpdate ? 'slot.status' : 'slot.assign',
    entityType: 'slot',
    entityKey: patientId,
    entityId: `${date}#${slot}`,
    summary: isStatusUpdate ? 'Statut de la case modifié' : 'Case attribuée',
    detail: isStatusUpdate
      ? `Case ${date} ${slot}: statut ${SLOT_STATUS_LABELS[prev.status] ?? prev.status} → ${SLOT_STATUS_LABELS[assignment.status]}`
      : `Case ${date} ${slot} attribuée (statut ${SLOT_STATUS_LABELS[assignment.status]})`,
  });

  return c.json(assignment);
});

// DELETE /api/schedule/slot
schedule.delete('/slot', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const { date, slot } = body;
  if (!isValidDate(date)) return c.json({ error: 'Date invalide (format AAAA-MM-JJ)' }, 400);
  if (!isSlotId(slot)) return c.json({ error: 'Case invalide (R1, R2 ou DEP)' }, 400);

  const existing = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `SLOT#${date}`, sk: slot } }),
  );
  const prev = (existing.Item as SlotItem | undefined) ?? null;
  if (!prev) return c.json({ error: 'Case introuvable' }, 404);

  await ddb.send(
    new DeleteCommand({ TableName: TABLE, Key: { pk: `SLOT#${date}`, sk: slot } }),
  );

  await writeAudit({
    actor: c.get('actor'),
    action: 'slot.clear',
    entityType: 'slot',
    entityKey: prev.patientId,
    entityId: `${date}#${slot}`,
    summary: 'Case libérée',
    detail: `Case ${date} ${slot} libérée`,
  });

  return c.json({ ok: true });
});

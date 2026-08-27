import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { Context } from 'hono';
import { GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { encryptString, decryptString } from '../crypto';
import { type AuditItem, auditItemToEntry, writeAudit } from '../audit';
import {
  type AppEnv,
  type AuditEntry,
  type Frequency,
  type Patient,
  type SlotAssignment,
  formatFrequency,
  isNonEmptyString,
  isValidFrequency,
  torontoToday,
} from '../types';

interface Pii {
  firstName: string;
  lastName: string;
  fileNumber: string;
}

interface PatientItem {
  pk: string;
  sk: string;
  id: string;
  status: Patient['status'];
  frequency: Frequency;
  note: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  enc?: string;
}

/** Date (YYYY-MM-DD) of the patient's most recent slot assignment with date <= today. */
async function getLastTreatment(id: string, today: string): Promise<string | null> {
  const out = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk <= :sk',
      ExpressionAttributeValues: { ':pk': `PATSLOT#${id}`, ':sk': `${today}#~` },
      ScanIndexForward: false,
      Limit: 1,
    }),
  );
  const slot = (out.Items ?? [])[0] as { date: string } | undefined;
  return slot?.date ?? null;
}

/** Date (YYYY-MM-DD) of the patient's next slot assignment with date > today. */
async function getNextTreatment(id: string, today: string): Promise<string | null> {
  const out = await ddb.send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'gsi1',
      KeyConditionExpression: 'gsi1pk = :pk AND gsi1sk > :sk',
      ExpressionAttributeValues: { ':pk': `PATSLOT#${id}`, ':sk': `${today}#~` },
      ScanIndexForward: true,
      Limit: 1,
    }),
  );
  const slot = (out.Items ?? [])[0] as { date: string } | undefined;
  return slot?.date ?? null;
}

async function itemToPatient(item: PatientItem, today = torontoToday()): Promise<Patient> {
  const [rawPii, lastTreatment, nextTreatment] = await Promise.all([
    item.enc ? decryptString(item.enc) : Promise.resolve(null),
    getLastTreatment(item.id, today),
    getNextTreatment(item.id, today),
  ]);
  const pii = rawPii ? (JSON.parse(rawPii) as Pii) : null;
  return {
    id: item.id,
    status: item.status,
    firstName: pii?.firstName ?? null,
    lastName: pii?.lastName ?? null,
    fileNumber: pii?.fileNumber ?? null,
    frequency: item.frequency,
    note: item.note,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt ?? null,
    lastTreatment,
    nextTreatment,
  };
}

export async function getPatientItem(id: string): Promise<PatientItem | null> {
  const out = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `PATIENT#${id}`, sk: 'META' } }),
  );
  return (out.Item as PatientItem | undefined) ?? null;
}

export const patients = new Hono<AppEnv>();

// GET /api/patients — ALL patients incl. archive/supprime
patients.get('/', async (c) => {
  const items: PatientItem[] = [];
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'PATIENT' },
        ExclusiveStartKey: lastKey,
      }),
    );
    items.push(...((out.Items ?? []) as PatientItem[]));
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);

  const today = torontoToday();
  const result = await Promise.all(items.map((item) => itemToPatient(item, today)));
  return c.json(result);
});

// GET /api/patients/:id — single patient with computed lastTreatment/nextTreatment,
// so the SPA can refresh one entry after a slot mutation instead of the whole list.
patients.get('/:id', async (c) => {
  const item = await getPatientItem(c.req.param('id'));
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  return c.json(await itemToPatient(item));
});

// POST /api/patients
patients.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const { firstName, lastName, fileNumber, frequency, note } = body;
  if (!isNonEmptyString(firstName) || !isNonEmptyString(lastName) || !isNonEmptyString(fileNumber)) {
    return c.json({ error: 'Prénom, nom et numéro de dossier sont requis' }, 400);
  }
  if (!isValidFrequency(frequency)) {
    return c.json({ error: 'Fréquence invalide (fois et semaines ≥ 1)' }, 400);
  }
  if (note !== undefined && typeof note !== 'string') {
    return c.json({ error: 'Note invalide' }, 400);
  }

  const id = randomUUID();
  const now = new Date().toISOString();
  const pii: Pii = {
    firstName: firstName.trim(),
    lastName: lastName.trim(),
    fileNumber: fileNumber.trim(),
  };
  const enc = await encryptString(JSON.stringify(pii));
  const item: PatientItem & { gsi1pk: string; gsi1sk: string } = {
    pk: `PATIENT#${id}`,
    sk: 'META',
    gsi1pk: 'PATIENT',
    gsi1sk: id,
    id,
    status: 'actif',
    frequency: { times: frequency.times, perWeeks: frequency.perWeeks },
    note: typeof note === 'string' ? note : '',
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    enc,
  };
  await ddb.send(new PutCommand({ TableName: TABLE, Item: item }));

  await writeAudit({
    actor: c.get('actor'),
    action: 'patient.create',
    entityType: 'patient',
    entityKey: id,
    entityId: id,
    summary: 'Patient créé',
    detail: `Création: ${pii.firstName} ${pii.lastName}, dossier ${pii.fileNumber}, ${formatFrequency(item.frequency)}`,
  });

  return c.json(await itemToPatient(item), 201);
});

// PUT /api/patients/:id — any subset of the POST fields
patients.put('/:id', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  if (item.status === 'supprime') {
    return c.json({ error: 'Impossible de modifier un patient supprimé' }, 409);
  }

  const { firstName, lastName, fileNumber, frequency, note } = body;
  for (const [label, v] of [
    ['Prénom', firstName],
    ['Nom', lastName],
    ['Numéro de dossier', fileNumber],
  ] as const) {
    if (v !== undefined && !isNonEmptyString(v)) {
      return c.json({ error: `Champ invalide: ${label}` }, 400);
    }
  }
  if (frequency !== undefined && !isValidFrequency(frequency)) {
    return c.json({ error: 'Fréquence invalide (fois et semaines ≥ 1)' }, 400);
  }
  if (note !== undefined && typeof note !== 'string') {
    return c.json({ error: 'Note invalide' }, 400);
  }

  const oldPii = JSON.parse(await decryptString(item.enc!)) as Pii;
  const newPii: Pii = {
    firstName: isNonEmptyString(firstName) ? firstName.trim() : oldPii.firstName,
    lastName: isNonEmptyString(lastName) ? lastName.trim() : oldPii.lastName,
    fileNumber: isNonEmptyString(fileNumber) ? fileNumber.trim() : oldPii.fileNumber,
  };
  const newFrequency = frequency !== undefined && isValidFrequency(frequency)
    ? { times: frequency.times, perWeeks: frequency.perWeeks }
    : item.frequency;
  const newNote = note !== undefined ? (note as string) : item.note;

  const changes: string[] = [];
  if (newPii.firstName !== oldPii.firstName) changes.push(`Prénom: ${oldPii.firstName} → ${newPii.firstName}`);
  if (newPii.lastName !== oldPii.lastName) changes.push(`Nom: ${oldPii.lastName} → ${newPii.lastName}`);
  if (newPii.fileNumber !== oldPii.fileNumber) changes.push(`Dossier: ${oldPii.fileNumber} → ${newPii.fileNumber}`);
  if (newFrequency.times !== item.frequency.times || newFrequency.perWeeks !== item.frequency.perWeeks) {
    changes.push(`Fréquence: ${formatFrequency(item.frequency)} → ${formatFrequency(newFrequency)}`);
  }
  if (newNote !== item.note) changes.push('Note modifiée');

  const now = new Date().toISOString();
  const enc = await encryptString(JSON.stringify(newPii));
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `PATIENT#${id}`, sk: 'META' },
      UpdateExpression: 'SET enc = :enc, frequency = :f, note = :n, updatedAt = :u',
      ExpressionAttributeValues: {
        ':enc': enc,
        ':f': newFrequency,
        ':n': newNote,
        ':u': now,
      },
    }),
  );

  await writeAudit({
    actor: c.get('actor'),
    action: 'patient.update',
    entityType: 'patient',
    entityKey: id,
    entityId: id,
    summary: 'Patient modifié',
    detail: changes.length > 0 ? changes.join('; ') : null,
  });

  return c.json(
    await itemToPatient({ ...item, enc, frequency: newFrequency, note: newNote, updatedAt: now }),
  );
});

async function setStatus(
  c: Context<AppEnv>,
  id: string,
  target: 'archive' | 'actif',
  action: string,
  summary: string,
) {
  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  if (item.status === 'supprime') {
    return c.json({ error: 'Ce patient a été supprimé' }, 409);
  }
  const now = new Date().toISOString();
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `PATIENT#${id}`, sk: 'META' },
      UpdateExpression: 'SET #s = :s, updatedAt = :u',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': target, ':u': now },
    }),
  );
  await writeAudit({
    actor: c.get('actor'),
    action,
    entityType: 'patient',
    entityKey: id,
    entityId: id,
    summary,
  });
  return c.json(await itemToPatient({ ...item, status: target, updatedAt: now }));
}

// POST /api/patients/:id/archive
patients.post('/:id/archive', (c) =>
  setStatus(c, c.req.param('id'), 'archive', 'patient.archive', 'Patient archivé'));

// POST /api/patients/:id/reactivate
patients.post('/:id/reactivate', (c) =>
  setStatus(c, c.req.param('id'), 'actif', 'patient.reactivate', 'Patient réactivé'));

// POST /api/patients/:id/purge — irreversible, 4-step semantics
patients.post('/:id/purge', async (c) => {
  const id = c.req.param('id');
  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  if (item.status === 'supprime') {
    return c.json({ error: 'Ce patient a déjà été supprimé' }, 409);
  }

  const now = new Date().toISOString();

  // 1. Strip PII from the patient item: remove enc, clear note, set status/deletedAt.
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `PATIENT#${id}`, sk: 'META' },
      UpdateExpression: 'SET #s = :s, note = :n, deletedAt = :d, updatedAt = :u REMOVE enc',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'supprime', ':n': '', ':d': now, ':u': now },
    }),
  );

  // 2. Remove encDetail from every audit entry of this patient.
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `AUDIT#${id}` },
        ExclusiveStartKey: lastKey,
        ProjectionExpression: 'pk, sk',
      }),
    );
    const keys = (out.Items ?? []) as { pk: string; sk: string }[];
    await Promise.all(
      keys.map((k) =>
        ddb.send(
          new UpdateCommand({
            TableName: TABLE,
            Key: { pk: k.pk, sk: k.sk },
            UpdateExpression: 'REMOVE encDetail',
          }),
        ),
      ),
    );
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);

  // 3. Final purge audit entry, no PII (no detail at all).
  await writeAudit({
    actor: c.get('actor'),
    action: 'patient.purge',
    entityType: 'patient',
    entityKey: id,
    entityId: id,
    summary: 'Patient supprimé',
  });

  // 4. Slot assignments keep their patientId — nothing to do.
  return c.json({ ok: true });
});

// GET /api/patients/:id/history — all slot assignments, desc
patients.get('/:id/history', async (c) => {
  const id = c.req.param('id');
  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);

  const slots: SlotAssignment[] = [];
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': `PATSLOT#${id}` },
        ScanIndexForward: false,
        ExclusiveStartKey: lastKey,
      }),
    );
    for (const it of (out.Items ?? []) as (SlotAssignment & Record<string, unknown>)[]) {
      slots.push({
        date: it.date,
        slot: it.slot,
        patientId: it.patientId,
        status: it.status,
        updatedAt: it.updatedAt,
      });
    }
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);

  return c.json(slots);
});

// GET /api/patients/:id/audit — that patient's audit entries, desc, detail decrypted
patients.get('/:id/audit', async (c) => {
  const id = c.req.param('id');
  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);

  const items: AuditItem[] = [];
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `AUDIT#${id}` },
        ScanIndexForward: false,
        ExclusiveStartKey: lastKey,
      }),
    );
    items.push(...((out.Items ?? []) as AuditItem[]));
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);

  const entries: AuditEntry[] = await Promise.all(items.map(auditItemToEntry));
  return c.json(entries);
});

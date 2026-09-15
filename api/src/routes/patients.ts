import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import type { Context } from 'hono';
import {
  BatchWriteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { encryptString, decryptString } from '../crypto';
import { type AuditItem, auditItemToEntry, writeAudit } from '../audit';
import {
  type AppEnv,
  type ArchiveReasonCode,
  type AuditEntry,
  type Frequency,
  type Patient,
  type SlotAssignment,
  ARCHIVE_REASON_LABELS,
  FREE_TEXT_MAX,
  formatFrequency,
  isArchiveReasonCode,
  isNonEmptyString,
  isValidFrequency,
  torontoToday,
} from '../types';

// Encrypted blob. Older ciphertexts predate the optional fields — readers default them
// (absence-tolerant, no migration; blobs upgrade on the next re-encrypt).
interface Pii {
  firstName: string;
  lastName: string;
  fileNumber: string;
  attendingPhysician?: string;
  preferences?: string;
  archiveReasonCodes?: ArchiveReasonCode[];
  archiveReason?: string;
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
    attendingPhysician: pii ? (pii.attendingPhysician ?? '') : null,
    preferences: pii ? (pii.preferences ?? '') : null,
    archiveReason: item.status === 'archive' ? (pii?.archiveReason ?? null) : null,
    frequency: item.frequency,
    note: item.note,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt ?? null,
    lastTreatment,
    nextTreatment,
  };
}

/** Validates an optional free-text body field; returns a French error message or null. */
function freeTextError(label: string, v: unknown): string | null {
  if (v === undefined) return null;
  if (typeof v !== 'string') return `${label} invalide`;
  if (v.trim().length > FREE_TEXT_MAX) return `${label} trop long (maximum ${FREE_TEXT_MAX} caractères)`;
  return null;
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

  const { firstName, lastName, fileNumber, frequency, attendingPhysician, preferences, note } = body;
  if (!isNonEmptyString(firstName) || !isNonEmptyString(lastName) || !isNonEmptyString(fileNumber)) {
    return c.json({ error: 'Prénom, nom et numéro de dossier sont requis' }, 400);
  }
  if (!isValidFrequency(frequency)) {
    return c.json({ error: 'Fréquence invalide (fois et semaines ≥ 1)' }, 400);
  }
  const physicianErr = freeTextError('Médecin traitant', attendingPhysician);
  if (physicianErr) return c.json({ error: physicianErr }, 400);
  if (preferences !== undefined && typeof preferences !== 'string') {
    return c.json({ error: 'Préférences invalides' }, 400);
  }
  if (typeof preferences === 'string' && preferences.trim().length > FREE_TEXT_MAX) {
    return c.json({ error: `Préférences trop longues (maximum ${FREE_TEXT_MAX} caractères)` }, 400);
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
    attendingPhysician: typeof attendingPhysician === 'string' ? attendingPhysician.trim() : '',
    preferences: typeof preferences === 'string' ? preferences.trim() : '',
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

  const { firstName, lastName, fileNumber, frequency, attendingPhysician, preferences, note } = body;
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
  const physicianErr = freeTextError('Médecin traitant', attendingPhysician);
  if (physicianErr) return c.json({ error: physicianErr }, 400);
  if (preferences !== undefined && typeof preferences !== 'string') {
    return c.json({ error: 'Préférences invalides' }, 400);
  }
  if (typeof preferences === 'string' && preferences.trim().length > FREE_TEXT_MAX) {
    return c.json({ error: `Préférences trop longues (maximum ${FREE_TEXT_MAX} caractères)` }, 400);
  }
  if (note !== undefined && typeof note !== 'string') {
    return c.json({ error: 'Note invalide' }, 400);
  }

  const oldPii = JSON.parse(await decryptString(item.enc!)) as Pii;
  // archiveReason/codes are managed exclusively by /archive and /reactivate — carry them over.
  const newPii: Pii = {
    ...oldPii,
    firstName: isNonEmptyString(firstName) ? firstName.trim() : oldPii.firstName,
    lastName: isNonEmptyString(lastName) ? lastName.trim() : oldPii.lastName,
    fileNumber: isNonEmptyString(fileNumber) ? fileNumber.trim() : oldPii.fileNumber,
    attendingPhysician:
      typeof attendingPhysician === 'string'
        ? attendingPhysician.trim()
        : (oldPii.attendingPhysician ?? ''),
    preferences: preferences !== undefined ? preferences.trim() : (oldPii.preferences ?? ''),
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
  // Value-free by design: the old→new text would bloat the encrypted diff (CONTRACT.md).
  if (newPii.attendingPhysician !== (oldPii.attendingPhysician ?? '')) changes.push('Médecin traitant modifié');
  if (newPii.preferences !== (oldPii.preferences ?? '')) changes.push('Préférences modifiées');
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

async function setStatusEnc(
  c: Context<AppEnv>,
  id: string,
  item: PatientItem,
  target: 'archive' | 'actif',
  enc: string,
  action: string,
  summary: string,
  detail?: string,
) {
  const now = new Date().toISOString();
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `PATIENT#${id}`, sk: 'META' },
      UpdateExpression: 'SET #s = :s, enc = :enc, updatedAt = :u',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': target, ':enc': enc, ':u': now },
    }),
  );
  await writeAudit({
    actor: c.get('actor'),
    action,
    entityType: 'patient',
    entityKey: id,
    entityId: id,
    summary,
    detail,
  });
  return c.json(await itemToPatient({ ...item, status: target, enc, updatedAt: now }));
}

// POST /api/patients/:id/archive — requires a motif (CONTRACT.md, Archive semantics)
patients.post('/:id/archive', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);

  const rawReasons = body.reasons;
  if (!Array.isArray(rawReasons) || rawReasons.length === 0 || !rawReasons.every(isArchiveReasonCode)) {
    return c.json({ error: 'Motif d’archivage requis' }, 400);
  }
  const reasons: ArchiveReasonCode[] = [...new Set(rawReasons as ArchiveReasonCode[])];
  const otherText = body.otherText;
  if (reasons.includes('autre')) {
    if (!isNonEmptyString(otherText)) {
      return c.json({ error: 'Précisez le motif « Autre »' }, 400);
    }
    if (otherText.trim().length > FREE_TEXT_MAX) {
      return c.json({ error: `Motif trop long (maximum ${FREE_TEXT_MAX} caractères)` }, 400);
    }
  } else if (otherText !== undefined && otherText !== '') {
    return c.json({ error: 'Texte « Autre » fourni sans le motif correspondant' }, 400);
  }

  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  if (item.status === 'supprime') return c.json({ error: 'Ce patient a été supprimé' }, 409);
  if (item.status === 'archive') return c.json({ error: 'Patient déjà archivé' }, 409);

  const rendered = reasons
    .map((r) => (r === 'autre' ? `Autre : ${(otherText as string).trim()}` : ARCHIVE_REASON_LABELS[r]))
    .join('; ');

  const pii = JSON.parse(await decryptString(item.enc!)) as Pii;
  const enc = await encryptString(
    JSON.stringify({ ...pii, archiveReasonCodes: reasons, archiveReason: rendered } satisfies Pii),
  );
  return setStatusEnc(
    c, id, item, 'archive', enc,
    'patient.archive', 'Patient archivé', `Motif d’archivage : ${rendered}`,
  );
});

// POST /api/patients/:id/reactivate — wipes the archive motif so a later
// re-archive never prefills (the previous motif survives only in audit detail).
patients.post('/:id/reactivate', async (c) => {
  const id = c.req.param('id');
  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  if (item.status === 'supprime') return c.json({ error: 'Ce patient a été supprimé' }, 409);

  const pii = JSON.parse(await decryptString(item.enc!)) as Pii;
  delete pii.archiveReason;
  delete pii.archiveReasonCodes;
  const enc = await encryptString(JSON.stringify(pii));
  return setStatusEnc(c, id, item, 'actif', enc, 'patient.reactivate', 'Patient réactivé');
});

/** Hard-delete a set of keys via BatchWrite (chunks of 25) with UnprocessedItems retry. */
async function batchDelete(keys: { pk: string; sk: string }[]): Promise<void> {
  for (let i = 0; i < keys.length; i += 25) {
    let requests = keys.slice(i, i + 25).map((k) => ({ DeleteRequest: { Key: k } }));
    for (let attempt = 0; requests.length > 0; attempt++) {
      const out = await ddb.send(
        new BatchWriteCommand({ RequestItems: { [TABLE]: requests } }),
      );
      const unprocessed = out.UnprocessedItems?.[TABLE] as typeof requests | undefined;
      if (!unprocessed || unprocessed.length === 0) break;
      if (attempt >= 5) throw new Error('BatchWrite: unprocessed items after retries');
      await new Promise((r) => setTimeout(r, 100 * 2 ** attempt));
      requests = unprocessed;
    }
  }
}

// POST /api/patients/:id/purge — irreversible (CONTRACT.md, Purge semantics).
// Order matters for crash-retryability: sweep the audit partition BEFORE flipping the
// patient's status — a mid-sweep failure leaves the patient un-purged and retryable.
patients.post('/:id/purge', async (c) => {
  const id = c.req.param('id');
  const item = await getPatientItem(id);
  if (!item) return c.json({ error: 'Patient introuvable' }, 404);
  if (item.status === 'supprime') {
    return c.json({ error: 'Ce patient a déjà été supprimé' }, 409);
  }

  // 1. Audit sweep: hard-delete attribute-change history (entityType 'patient'),
  //    keep appointment history (entityType 'slot') with encDetail removed.
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'pk = :pk',
        ExpressionAttributeValues: { ':pk': `AUDIT#${id}` },
        ExclusiveStartKey: lastKey,
        ProjectionExpression: 'pk, sk, entityType',
      }),
    );
    const page = (out.Items ?? []) as { pk: string; sk: string; entityType: string }[];
    const toDelete = page.filter((k) => k.entityType === 'patient').map(({ pk, sk }) => ({ pk, sk }));
    const toStrip = page.filter((k) => k.entityType !== 'patient');
    await Promise.all([
      batchDelete(toDelete),
      ...toStrip.map((k) =>
        ddb.send(
          new UpdateCommand({
            TableName: TABLE,
            Key: { pk: k.pk, sk: k.sk },
            UpdateExpression: 'REMOVE encDetail',
          }),
        ),
      ),
    ]);
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);

  const now = new Date().toISOString();

  // 2. Strip PII from the patient item: remove enc (nulls every free-form note too),
  //    clear note, set status/deletedAt.
  await ddb.send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { pk: `PATIENT#${id}`, sk: 'META' },
      UpdateExpression: 'SET #s = :s, note = :n, deletedAt = :d, updatedAt = :u REMOVE enc',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':s': 'supprime', ':n': '', ':d': now, ':u': now },
    }),
  );

  // 3. Final purge audit entry, no PII (no detail at all). Written after the sweep,
  //    it survives — re-purge is blocked by the 409 above.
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

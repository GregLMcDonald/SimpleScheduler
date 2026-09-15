import { Hono } from 'hono';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import { type AppEnv, type Settings, DOCTORS_MAX, DOCTOR_NAME_MAX } from '../types';

export const settings = new Hono<AppEnv>();

async function readSettings(): Promise<Settings> {
  const out = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: 'SETTINGS', sk: 'META' } }),
  );
  const item = out.Item as Partial<Settings> | undefined;
  return {
    infoBlock: typeof item?.infoBlock === 'string' ? item.infoBlock : '',
    doctors: Array.isArray(item?.doctors)
      ? item.doctors.filter((d): d is string => typeof d === 'string')
      : [],
  };
}

/** Validates the doctors list; returns the normalized list or a French error message. */
function parseDoctors(raw: unknown): string[] | { error: string } {
  if (!Array.isArray(raw) || !raw.every((d) => typeof d === 'string')) {
    return { error: 'Liste des médecins invalide' };
  }
  const doctors = (raw as string[]).map((d) => d.trim());
  if (doctors.some((d) => d.length === 0)) return { error: 'Un nom de médecin est vide' };
  if (doctors.some((d) => d.length > DOCTOR_NAME_MAX)) {
    return { error: `Nom de médecin trop long (maximum ${DOCTOR_NAME_MAX} caractères)` };
  }
  if (doctors.length > DOCTORS_MAX) {
    return { error: `Trop de médecins (maximum ${DOCTORS_MAX})` };
  }
  if (new Set(doctors).size !== doctors.length) return { error: 'Un nom de médecin est en double' };
  return doctors;
}

// GET /api/settings
settings.get('/', async (c) => c.json(await readSettings()));

// PUT /api/settings — {infoBlock?, doctors?}; omitted fields keep their stored value
settings.put('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body) return c.json({ error: 'Corps de requête invalide' }, 400);
  if (body.infoBlock === undefined && body.doctors === undefined) {
    return c.json({ error: 'Au moins un champ (infoBlock ou doctors) est requis' }, 400);
  }
  if (body.infoBlock !== undefined && typeof body.infoBlock !== 'string') {
    return c.json({ error: 'Le champ infoBlock est invalide' }, 400);
  }
  let doctors: string[] | undefined;
  if (body.doctors !== undefined) {
    const parsed = parseDoctors(body.doctors);
    if (!Array.isArray(parsed)) return c.json(parsed, 400);
    doctors = parsed;
  }

  const current = await readSettings();
  const next: Settings = {
    infoBlock: typeof body.infoBlock === 'string' ? body.infoBlock : current.infoBlock,
    doctors: doctors ?? current.doctors,
  };

  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: { pk: 'SETTINGS', sk: 'META', ...next },
    }),
  );

  const changes: string[] = [];
  if (next.infoBlock !== current.infoBlock) changes.push('Bloc d’information mis à jour');
  if (JSON.stringify(next.doctors) !== JSON.stringify(current.doctors)) {
    changes.push('Liste des médecins de la semaine mise à jour');
  }
  await writeAudit({
    actor: c.get('actor'),
    action: 'settings.update',
    entityType: 'settings',
    entityKey: 'settings',
    entityId: 'settings',
    summary: 'Réglages modifiés',
    detail: changes.length > 0 ? changes.join('; ') : null,
  });

  return c.json(next);
});

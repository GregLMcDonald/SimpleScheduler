import { Hono } from 'hono';
import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import type { AppEnv, Settings } from '../types';

export const settings = new Hono<AppEnv>();

// GET /api/settings
settings.get('/', async (c) => {
  const out = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: 'SETTINGS', sk: 'META' } }),
  );
  const item = out.Item as (Settings & Record<string, unknown>) | undefined;
  return c.json({ infoBlock: item?.infoBlock ?? '' });
});

// PUT /api/settings — {infoBlock}
settings.put('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.infoBlock !== 'string') {
    return c.json({ error: 'Le champ infoBlock est requis' }, 400);
  }

  await ddb.send(
    new PutCommand({
      TableName: TABLE,
      Item: { pk: 'SETTINGS', sk: 'META', infoBlock: body.infoBlock },
    }),
  );

  await writeAudit({
    actor: c.get('actor'),
    action: 'settings.update',
    entityType: 'settings',
    entityKey: 'settings',
    entityId: 'settings',
    summary: 'Réglages modifiés',
    detail: 'Bloc d’information mis à jour',
  });

  return c.json({ infoBlock: body.infoBlock });
});

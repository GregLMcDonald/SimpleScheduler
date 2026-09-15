import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  UsernameExistsException,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider';
import {
  BatchGetCommand,
  type BatchGetCommandOutput,
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
} from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from '../db';
import { writeAudit } from '../audit';
import { LOCAL_DEV, LOCAL_USERS } from '../local';
import type { AppEnv, AppUser } from '../types';

const LOCAL_ONLY_ERROR = 'Indisponible en mode développement local (pas de Cognito)';

const cognito = new CognitoIdentityProviderClient({
  region: process.env.USER_POOL_REGION ?? 'ca-central-1',
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface UserProfileItem {
  pk: string;
  sk: string;
  initials?: string;
}

// Soft-delete tombstone: the Cognito account is gone (email freed for re-invitation)
// but history actor emails must still resolve to a label (CONTRACT.md).
interface UserTombstoneItem {
  pk: string; // USERDEL#<uuid>
  sk: 'META';
  gsi1pk: 'USERDEL';
  gsi1sk: string; // <deletedAt>#<uuid> — chronological listing
  archivedEmail: string;
  initials: string;
  deletedAt: string;
}

async function listTombstones(): Promise<UserTombstoneItem[]> {
  const items: UserTombstoneItem[] = [];
  let lastKey: Record<string, unknown> | undefined;
  do {
    const out = await ddb.send(
      new QueryCommand({
        TableName: TABLE,
        IndexName: 'gsi1',
        KeyConditionExpression: 'gsi1pk = :pk',
        ExpressionAttributeValues: { ':pk': 'USERDEL' },
        ExclusiveStartKey: lastKey,
      }),
    );
    items.push(...((out.Items ?? []) as UserTombstoneItem[]));
    lastKey = out.LastEvaluatedKey;
  } while (lastKey);
  return items;
}

function toAppUser(u: UserType, initials = ''): AppUser {
  const emailAttr = u.Attributes?.find((a) => a.Name === 'email')?.Value;
  return {
    email: emailAttr ?? u.Username ?? '',
    status: u.UserStatus ?? 'UNKNOWN',
    createdAt: u.UserCreateDate ? u.UserCreateDate.toISOString() : '',
    initials,
  };
}

async function listCognitoUsers(): Promise<UserType[]> {
  if (LOCAL_DEV) {
    return LOCAL_USERS.map((u) => ({
      Username: u.email,
      UserStatus: 'CONFIRMED',
      UserCreateDate: new Date(u.createdAt),
      Attributes: [
        { Name: 'email', Value: u.email },
        { Name: 'sub', Value: u.sub },
      ],
    }));
  }
  const result: UserType[] = [];
  let paginationToken: string | undefined;
  do {
    const out = await cognito.send(
      new ListUsersCommand({
        UserPoolId: process.env.USER_POOL_ID!,
        PaginationToken: paginationToken,
      }),
    );
    result.push(...(out.Users ?? []));
    paginationToken = out.PaginationToken;
  } while (paginationToken);
  return result;
}

/**
 * Fetches initials for a set of emails from the USER#<email>/META items.
 * BatchGet caps at 100 keys per request; this pool holds a handful of users,
 * but chunk defensively anyway.
 */
async function getInitialsMap(emails: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = [...new Set(emails.filter((e) => e !== ''))];
  for (let i = 0; i < unique.length; i += 100) {
    const keys = unique.slice(i, i + 100).map((email) => ({ pk: `USER#${email}`, sk: 'META' }));
    let request: Record<string, { Keys: Record<string, unknown>[] }> | undefined = {
      [TABLE]: { Keys: keys },
    };
    do {
      const out: BatchGetCommandOutput = await ddb.send(
        new BatchGetCommand({ RequestItems: request }),
      );
      for (const it of (out.Responses?.[TABLE] ?? []) as UserProfileItem[]) {
        map.set(it.pk.slice('USER#'.length), it.initials ?? '');
      }
      const unprocessed = out.UnprocessedKeys?.[TABLE];
      request = unprocessed?.Keys?.length
        ? { [TABLE]: { Keys: unprocessed.Keys } }
        : undefined;
    } while (request);
  }
  return map;
}

export const users = new Hono<AppEnv>();

// GET /api/users — active users (initials merged from the USER# items, "" when missing)
// followed by soft-deleted tombstones flagged deleted: true.
users.get('/', async (c) => {
  const [cognitoUsers, tombstones] = await Promise.all([listCognitoUsers(), listTombstones()]);
  const base = cognitoUsers.map((u) => toAppUser(u));
  const initialsMap = await getInitialsMap(base.map((u) => u.email));
  const result: AppUser[] = base.map((u) => ({
    ...u,
    initials: initialsMap.get(u.email) ?? '',
  }));
  for (const t of tombstones) {
    result.push({
      email: t.archivedEmail,
      status: 'DELETED',
      createdAt: '',
      initials: t.initials,
      deleted: true,
      deletedAt: t.deletedAt,
    });
  }
  return c.json(result);
});

// POST /api/users/invite — {email}
users.post('/invite', async (c) => {
  if (LOCAL_DEV) return c.json({ error: LOCAL_ONLY_ERROR }, 400);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.email !== 'string' || !EMAIL_RE.test(body.email.trim())) {
    return c.json({ error: 'Adresse courriel invalide' }, 400);
  }
  const email = body.email.trim().toLowerCase();

  let created: UserType | undefined;
  try {
    const out = await cognito.send(
      new AdminCreateUserCommand({
        UserPoolId: process.env.USER_POOL_ID!,
        Username: email,
        UserAttributes: [
          { Name: 'email', Value: email },
          { Name: 'email_verified', Value: 'true' },
        ],
        DesiredDeliveryMediums: ['EMAIL'],
      }),
    );
    created = out.User;
  } catch (err) {
    if (err instanceof UsernameExistsException) {
      return c.json({ error: 'Cet utilisateur existe déjà' }, 409);
    }
    throw err;
  }

  const sub = created?.Attributes?.find((a) => a.Name === 'sub')?.Value ?? 'inconnu';
  await writeAudit({
    actor: c.get('actor'),
    action: 'user.invite',
    entityType: 'user',
    entityKey: sub,
    entityId: sub,
    summary: 'Utilisateur invité',
    detail: `Invitation envoyée à ${email}`,
  });

  return c.json({ ok: true });
});

// POST /api/users/delete — {email} in the body (not URL). Soft delete: writes a
// USERDEL# tombstone, removes the USER# profile item, then deletes the Cognito account
// (freeing the email for a future re-invitation). Tombstone is written FIRST so a crash
// leaves an active user with a stray tombstone rather than a deleted user with no label.
users.post('/delete', async (c) => {
  if (LOCAL_DEV) return c.json({ error: LOCAL_ONLY_ERROR }, 400);
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.email !== 'string' || !EMAIL_RE.test(body.email.trim())) {
    return c.json({ error: 'Adresse courriel invalide' }, 400);
  }
  const email = body.email.trim().toLowerCase();
  if (c.get('actor').toLowerCase() === email) {
    return c.json({ error: 'Impossible de supprimer votre propre compte' }, 403);
  }

  const cognitoUsers = await listCognitoUsers();
  const target = cognitoUsers
    .map((u) => ({ u, appUser: toAppUser(u) }))
    .find(({ appUser }) => appUser.email.toLowerCase() === email);
  if (!target) return c.json({ error: 'Utilisateur introuvable' }, 404);

  const initialsMap = await getInitialsMap([target.appUser.email]);
  const now = new Date().toISOString();
  const uuid = randomUUID();
  const tombstone: UserTombstoneItem = {
    pk: `USERDEL#${uuid}`,
    sk: 'META',
    gsi1pk: 'USERDEL',
    gsi1sk: `${now}#${uuid}`,
    archivedEmail: target.appUser.email,
    initials: initialsMap.get(target.appUser.email) ?? '',
    deletedAt: now,
  };
  await ddb.send(new PutCommand({ TableName: TABLE, Item: tombstone }));
  await ddb.send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { pk: `USER#${target.appUser.email}`, sk: 'META' },
    }),
  );
  await cognito.send(
    new AdminDeleteUserCommand({
      UserPoolId: process.env.USER_POOL_ID!,
      Username: target.u.Username!,
    }),
  );

  const sub = target.u.Attributes?.find((a) => a.Name === 'sub')?.Value ?? 'inconnu';
  await writeAudit({
    actor: c.get('actor'),
    action: 'user.delete',
    entityType: 'user',
    entityKey: sub,
    entityId: sub,
    summary: 'Utilisateur supprimé',
    detail: `Suppression de ${target.appUser.email}`,
  });

  return c.json({ ok: true });
});

// PUT /api/users/initials — {email, initials}; initials trimmed, ≤ 8 chars, "" clears
users.put('/initials', async (c) => {
  const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
  if (!body || typeof body.email !== 'string' || typeof body.initials !== 'string') {
    return c.json({ error: 'Corps de requête invalide' }, 400);
  }
  const email = body.email.trim().toLowerCase();
  const initials = body.initials.trim();
  if (initials.length > 8) {
    return c.json({ error: 'Initiales invalides (8 caractères maximum)' }, 400);
  }

  const cognitoUsers = await listCognitoUsers();
  const target = cognitoUsers
    .map((u) => ({ u, appUser: toAppUser(u) }))
    .find(({ appUser }) => appUser.email.toLowerCase() === email);
  if (!target) return c.json({ error: 'Utilisateur introuvable' }, 404);

  const old = await ddb.send(
    new GetCommand({ TableName: TABLE, Key: { pk: `USER#${target.appUser.email}`, sk: 'META' } }),
  );
  const oldInitials = (old.Item as UserProfileItem | undefined)?.initials ?? '';

  if (initials === '') {
    await ddb.send(
      new DeleteCommand({
        TableName: TABLE,
        Key: { pk: `USER#${target.appUser.email}`, sk: 'META' },
      }),
    );
  } else {
    await ddb.send(
      new PutCommand({
        TableName: TABLE,
        Item: { pk: `USER#${target.appUser.email}`, sk: 'META', initials },
      }),
    );
  }

  if (initials !== oldInitials) {
    const sub = target.u.Attributes?.find((a) => a.Name === 'sub')?.Value ?? 'inconnu';
    await writeAudit({
      actor: c.get('actor'),
      action: 'user.initials',
      entityType: 'user',
      entityKey: sub,
      entityId: sub,
      summary: 'Initiales modifiées',
      detail: `${target.appUser.email} : « ${oldInitials} » → « ${initials} »`,
    });
  }

  return c.json(toAppUser(target.u, initials));
});

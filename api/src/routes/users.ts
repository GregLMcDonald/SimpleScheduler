import { Hono } from 'hono';
import {
  AdminCreateUserCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  UsernameExistsException,
  type UserType,
} from '@aws-sdk/client-cognito-identity-provider';
import { writeAudit } from '../audit';
import type { AppEnv, AppUser } from '../types';

const cognito = new CognitoIdentityProviderClient({
  region: process.env.USER_POOL_REGION ?? 'ca-central-1',
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function toAppUser(u: UserType): AppUser {
  const emailAttr = u.Attributes?.find((a) => a.Name === 'email')?.Value;
  return {
    email: emailAttr ?? u.Username ?? '',
    status: u.UserStatus ?? 'UNKNOWN',
    createdAt: u.UserCreateDate ? u.UserCreateDate.toISOString() : '',
  };
}

export const users = new Hono<AppEnv>();

// GET /api/users
users.get('/', async (c) => {
  const result: AppUser[] = [];
  let paginationToken: string | undefined;
  do {
    const out = await cognito.send(
      new ListUsersCommand({
        UserPoolId: process.env.USER_POOL_ID!,
        PaginationToken: paginationToken,
      }),
    );
    for (const u of out.Users ?? []) result.push(toAppUser(u));
    paginationToken = out.PaginationToken;
  } while (paginationToken);

  return c.json(result);
});

// POST /api/users/invite — {email}
users.post('/invite', async (c) => {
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

import { CognitoJwtVerifier } from 'aws-jwt-verify';
import { createMiddleware } from 'hono/factory';
import { LOCAL_DEV, LOCAL_TOKEN_PREFIX, LOCAL_USERS } from './local';
import type { AppEnv } from './types';

let verifier: ReturnType<typeof CognitoJwtVerifier.create<{
  userPoolId: string;
  tokenUse: 'id';
  clientId: string;
}>> | null = null;

function getVerifier() {
  if (!verifier) {
    verifier = CognitoJwtVerifier.create({
      userPoolId: process.env.USER_POOL_ID!,
      tokenUse: 'id',
      clientId: process.env.CLIENT_ID!,
    });
  }
  return verifier;
}

/**
 * Rejects requests that bypass CloudFront: CloudFront injects a secret origin header
 * (X-Origin-Verify) on the /api/* behavior; direct execute-api calls lack it.
 * Skipped when CF_SECRET is unset (local dev).
 */
export const originVerifyMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const secret = process.env.CF_SECRET;
  if (secret && c.req.header('x-origin-verify') !== secret) {
    return c.json({ error: 'Accès refusé' }, 403);
  }
  await next();
});

/** Verifies the Cognito ID token and attaches the actor email to the context. */
export const authMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match || !match[1]) {
    return c.json({ error: 'Jeton d’authentification manquant' }, 401);
  }
  if (LOCAL_DEV) {
    // `Bearer dev:<email>` for one of the stand-in accounts; nothing else passes.
    const token = match[1];
    const email = token.startsWith(LOCAL_TOKEN_PREFIX) ? token.slice(LOCAL_TOKEN_PREFIX.length) : '';
    if (!LOCAL_USERS.some((u) => u.email === email)) {
      return c.json({ error: 'Jeton d’authentification invalide' }, 401);
    }
    c.set('actor', email);
    await next();
    return;
  }
  try {
    const payload = await getVerifier().verify(match[1]);
    const email =
      (typeof payload.email === 'string' && payload.email) ||
      (typeof payload['cognito:username'] === 'string' && payload['cognito:username']) ||
      'inconnu';
    c.set('actor', email);
  } catch {
    return c.json({ error: 'Jeton d’authentification invalide' }, 401);
  }
  await next();
});

/** PII-safe request logging: method, path, status, actor, duration only. */
export const loggingMiddleware = createMiddleware<AppEnv>(async (c, next) => {
  const start = Date.now();
  await next();
  const ms = Date.now() - start;
  const actor = c.get('actor') ?? '-';
  console.log(
    JSON.stringify({
      method: c.req.method,
      path: c.req.path,
      status: c.res.status,
      actor,
      ms,
    }),
  );
});

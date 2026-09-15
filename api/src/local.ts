// Local development mode (LOCAL_DEV=1): DynamoDB Local on :8000, no KMS (plain
// base64 "ciphertexts"), no Cognito (a `Bearer dev:<email>` token names the actor,
// and a fixed user list stands in for the pool). The Lambda build never sets it,
// and src/dev.ts refuses to start without it, so a local run can never touch prod.
export const LOCAL_DEV = process.env.LOCAL_DEV === '1';

export const LOCAL_DDB_ENDPOINT = process.env.LOCAL_DDB_ENDPOINT ?? 'http://localhost:8000';

/** Stand-in for the Cognito pool: two accounts so actor filters and initials have data. */
export const LOCAL_USERS: { email: string; sub: string; createdAt: string }[] = [
  { email: 'dev@local', sub: 'local-dev-user', createdAt: '2026-01-01T00:00:00.000Z' },
  { email: 'collegue@local', sub: 'local-dev-user-2', createdAt: '2026-01-02T00:00:00.000Z' },
];

export const LOCAL_TOKEN_PREFIX = 'dev:';

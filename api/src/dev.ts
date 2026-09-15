// Local dev server: `make dev-api` — serves the API on http://localhost:8787.
// Refuses to start without LOCAL_DEV=1: the local server only ever talks to
// DynamoDB Local (see src/local.ts), never to the AWS account.
import { serve } from '@hono/node-server';
import { LOCAL_DEV, LOCAL_DDB_ENDPOINT } from './local';

if (!LOCAL_DEV) {
  console.error('Refusing to start: set LOCAL_DEV=1 (use `make dev-api`). The dev server never runs against AWS.');
  process.exit(1);
}

const { default: app } = await import('./index');

const port = 8787;
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`Local API on http://localhost:${info.port} — DynamoDB Local at ${LOCAL_DDB_ENDPOINT}`);
});

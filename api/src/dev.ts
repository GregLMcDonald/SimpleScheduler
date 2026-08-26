// Local dev server: `npm run dev` — serves the API on http://localhost:8787.
// Uses real AWS credentials from the environment / AWS profile.
import { serve } from '@hono/node-server';
import app from './index';

const port = 8787;
serve({ fetch: app.fetch, port }, (info) => {
  console.log(`API locale sur http://localhost:${info.port}`);
});

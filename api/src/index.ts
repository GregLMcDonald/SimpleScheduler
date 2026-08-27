import { Hono } from 'hono';
import { handle } from 'hono/aws-lambda';
import { authMiddleware, loggingMiddleware, originVerifyMiddleware } from './auth';
import { patients } from './routes/patients';
import { schedule } from './routes/schedule';
import { holidays } from './routes/holidays';
import { weeks } from './routes/weeks';
import { settings } from './routes/settings';
import { audit } from './routes/audit';
import { users } from './routes/users';
import type { AppEnv } from './types';

const app = new Hono<AppEnv>();

app.use('*', loggingMiddleware);
app.use('/api/*', originVerifyMiddleware);
app.use('/api/*', authMiddleware);

app.route('/api/patients', patients);
app.route('/api/schedule', schedule);
app.route('/api/holidays', holidays);
app.route('/api/weeks', weeks);
app.route('/api/settings', settings);
app.route('/api/audit', audit);
app.route('/api/users', users);

app.notFound((c) => c.json({ error: 'Ressource introuvable' }, 404));

app.onError((err, c) => {
  // Never log request/response bodies — error name/stack only.
  console.error(err.name, err.stack ?? err.message);
  return c.json({ error: 'Erreur interne du serveur' }, 500);
});

export default app;
export const handler = handle(app);

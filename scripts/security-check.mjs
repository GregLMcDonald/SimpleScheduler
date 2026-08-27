// Suite d'auto-vérification de sécurité — à lancer contre le vrai backend.
//   node scripts/security-check.mjs
// Optionnel : API_DIRECT_URL=https://xxxx.execute-api.ca-central-1.amazonaws.com
//   (terraform output api_endpoint) pour vérifier aussi l'URL directe.
// Aucune donnée n'est créée ni modifiée : tout doit être rejeté avant d'agir.

const APP = process.env.APP_URL ?? 'https://horaire.goojaji.com';
const DIRECT = process.env.API_DIRECT_URL ?? null;

let pass = 0;
let fail = 0;
let warn = 0;

function ok(name, cond, detail = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function warnIf(name, cond, detail = '') {
  if (cond) {
    warn++;
    console.log(`  ⚠ ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    pass++;
    console.log(`  ✓ ${name}`);
  }
}

async function expect401(base, method, path, body) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  return res.status === 401;
}

console.log(`Cible : ${APP}\n`);

// --- 1. HTTPS forcé ---
console.log('HTTPS');
{
  const res = await fetch(APP.replace('https://', 'http://') + '/', { redirect: 'manual' });
  ok(
    'HTTP redirigé vers HTTPS (301)',
    res.status === 301 && (res.headers.get('location') ?? '').startsWith('https://'),
    `status=${res.status}`,
  );
}

// --- 2. API fermée sans jeton ---
console.log('\nAPI sans authentification → 401 attendu partout');
const NO_AUTH_CASES = [
  ['GET', '/api/patients'],
  ['POST', '/api/patients', { firstName: 'x', lastName: 'x', fileNumber: '0', frequency: { times: 1, perWeeks: 1 } }],
  ['GET', '/api/schedule?from=2026-01-05&to=2026-01-09'],
  ['PUT', '/api/schedule/slot', { date: '2026-01-05', slot: 'R1', patientId: 'x' }],
  ['GET', '/api/holidays'],
  ['PUT', '/api/holidays', { date: '2026-01-01', label: 'x' }],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings', { infoBlock: 'x' }],
  ['GET', '/api/audit'],
  ['GET', '/api/users'],
  ['POST', '/api/users/invite', { email: 'evil@example.com' }],
  ['PUT', '/api/users/initials', { email: 'x@example.com', initials: 'XX' }],
  ['PUT', '/api/weeks', { weekStart: '2026-01-05', doctor: 'x' }],
];
for (const [method, path, body] of NO_AUTH_CASES) {
  ok(`${method} ${path.split('?')[0]}`, await expect401(APP, method, path, body));
}

// --- 3. Jeton invalide / forgé ---
console.log('\nJetons invalides → 401 attendu');
for (const [name, token] of [
  ['jeton fantaisiste', 'Bearer not-a-jwt'],
  ['JWT forgé (signature bidon)', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ4IiwiZW1haWwiOiJ4QHguY29tIn0.aW52YWxpZA'],
  ['schéma Basic', 'Basic dXNlcjpwYXNz'],
]) {
  const res = await fetch(`${APP}/api/patients`, { headers: { Authorization: token } });
  ok(name, res.status === 401, `status=${res.status}`);
}

// --- 4. Pas de CORS permissif ---
console.log('\nCORS');
{
  const res = await fetch(`${APP}/api/patients`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'GET' },
  });
  const allow = res.headers.get('access-control-allow-origin');
  ok(
    'aucune autorisation CORS pour une origine étrangère',
    allow === null || allow === '',
    `Access-Control-Allow-Origin=${allow}`,
  );
}

// --- 5. En-têtes de sécurité (palier 1 — ⚠ tant que non déployés) ---
console.log('\nEn-têtes de sécurité (SPA)');
{
  const res = await fetch(`${APP}/`);
  const h = (n) => res.headers.get(n);
  warnIf('Strict-Transport-Security', !h('strict-transport-security'), 'absent (palier 1)');
  warnIf('X-Content-Type-Options', h('x-content-type-options') !== 'nosniff', 'absent (palier 1)');
  warnIf('X-Frame-Options', !h('x-frame-options'), 'absent (palier 1)');
}

// --- 6. Fuites d'erreur ---
console.log('\nContenu des erreurs');
{
  const res = await fetch(`${APP}/api/patients`);
  const text = await res.text();
  ok(
    'le 401 ne contient ni stack trace ni détail interne',
    !/at |Error:|node_modules|dynamodb/i.test(text) && text.length < 200,
    text.slice(0, 80),
  );
}

// --- 7. URL directe execute-api (optionnel) ---
if (DIRECT) {
  console.log('\nURL directe execute-api');
  ok('GET /api/patients sans jeton → 401', await expect401(DIRECT, 'GET', '/api/patients'));
} else {
  console.log('\n(API_DIRECT_URL non fourni — vérification execute-api sautée)');
}

console.log(`\nRésultat : ${pass} ✓, ${warn} ⚠, ${fail} ✗`);
if (fail > 0) process.exit(1);

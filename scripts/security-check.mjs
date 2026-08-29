// Security self-check suite — run against the real backend.
//   node scripts/security-check.mjs
// Optional: API_DIRECT_URL=https://xxxx.execute-api.ca-central-1.amazonaws.com
//   (terraform output api_endpoint) to also check the direct URL.
// No data is created or modified: everything must be rejected before acting.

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

console.log(`Target: ${APP}\n`);

// --- 1. HTTPS enforced ---
console.log('HTTPS');
{
  const res = await fetch(APP.replace('https://', 'http://') + '/', { redirect: 'manual' });
  ok(
    'HTTP redirected to HTTPS (301)',
    res.status === 301 && (res.headers.get('location') ?? '').startsWith('https://'),
    `status=${res.status}`,
  );
}

// --- 2. API closed without a token ---
console.log('\nAPI without authentication → 401 expected everywhere');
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
  ['POST', '/api/users/delete', { email: 'evil@example.com' }],
  ['PUT', '/api/users/initials', { email: 'x@example.com', initials: 'XX' }],
  ['PUT', '/api/weeks', { weekStart: '2026-01-05', doctor: 'x' }],
];
for (const [method, path, body] of NO_AUTH_CASES) {
  ok(`${method} ${path.split('?')[0]}`, await expect401(APP, method, path, body));
}

// --- 3. Invalid / forged token ---
console.log('\nInvalid tokens → 401 expected');
for (const [name, token] of [
  ['nonsense token', 'Bearer not-a-jwt'],
  ['forged JWT (bogus signature)', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ4IiwiZW1haWwiOiJ4QHguY29tIn0.aW52YWxpZA'],
  ['Basic scheme', 'Basic dXNlcjpwYXNz'],
]) {
  const res = await fetch(`${APP}/api/patients`, { headers: { Authorization: token } });
  ok(name, res.status === 401, `status=${res.status}`);
}

// --- 4. No permissive CORS ---
console.log('\nCORS');
{
  const res = await fetch(`${APP}/api/patients`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example.com', 'Access-Control-Request-Method': 'GET' },
  });
  const allow = res.headers.get('access-control-allow-origin');
  ok(
    'no CORS allowance for a foreign origin',
    allow === null || allow === '',
    `Access-Control-Allow-Origin=${allow}`,
  );
}

// --- 5. Security headers (tier 1 — ⚠ until deployed) ---
console.log('\nSecurity headers (SPA)');
{
  const res = await fetch(`${APP}/`);
  const h = (n) => res.headers.get(n);
  warnIf('Strict-Transport-Security', !h('strict-transport-security'), 'missing (tier 1)');
  warnIf('X-Content-Type-Options', h('x-content-type-options') !== 'nosniff', 'missing (tier 1)');
  warnIf('X-Frame-Options', !h('x-frame-options'), 'missing (tier 1)');
}

// --- 6. Error leakage ---
console.log('\nError contents');
{
  const res = await fetch(`${APP}/api/patients`);
  const text = await res.text();
  ok(
    'the 401 contains no stack trace or internal detail',
    !/at |Error:|node_modules|dynamodb/i.test(text) && text.length < 200,
    text.slice(0, 80),
  );
}

// --- 7. Direct execute-api URL (optional) ---
if (DIRECT) {
  console.log('\nDirect execute-api URL');
  // With the CloudFront origin lock deployed, direct calls are rejected with 403
  // (missing X-Origin-Verify) even before auth; 401 means the lock isn't live yet.
  const res = await fetch(`${DIRECT}/api/patients`, { redirect: 'manual' });
  ok('rejected without CloudFront (403) or at least unauthenticated (401)', res.status === 403 || res.status === 401, `status=${res.status}`);
  warnIf('CloudFront origin lock active (403)', res.status !== 403, `status=${res.status} — tier 2 item 4 not deployed yet`);
} else {
  console.log('\n(API_DIRECT_URL not provided — execute-api check skipped)');
}

console.log(`\nResult: ${pass} ✓, ${warn} ⚠, ${fail} ✗`);
if (fail > 0) process.exit(1);

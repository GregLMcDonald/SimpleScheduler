// Seed the active patient roster with Star Wars characters, via the real API.
//
// Usage:
//   cd scripts && npm install   (first time only)
//   SEED_EMAIL=you@example.com SEED_PASSWORD='...' node seed.mjs
//
// Optional env: API_BASE (default https://horaire.goojaji.com/api),
//               COGNITO_POOL_ID, COGNITO_CLIENT_ID (default: the deployed pool),
//               SEED_TOKEN — a ready-made bearer token, skipping Cognito (local dev:
//               `make dev-seed` passes `dev:dev@local` against http://localhost:8787/api).
// Idempotent: patients whose file number already exists are skipped.

import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserPool,
} from 'amazon-cognito-identity-js';

const API_BASE = process.env.API_BASE ?? 'https://horaire.goojaji.com/api';
const POOL_ID = process.env.COGNITO_POOL_ID ?? 'ca-central-1_FI65n3Spt';
const CLIENT_ID = process.env.COGNITO_CLIENT_ID ?? '6j0eajmmf1thd7kn8fk45b8n13';

const EMAIL = process.env.SEED_EMAIL;
const PASSWORD = process.env.SEED_PASSWORD;
const TOKEN = process.env.SEED_TOKEN;
if (!TOKEN && (!EMAIL || !PASSWORD)) {
  console.error('Set SEED_EMAIL and SEED_PASSWORD in the environment.');
  process.exit(1);
}

// frequency = { times, perWeeks } — "times fois par perWeeks semaine(s)"
const PATIENTS = [
  { firstName: 'Luke', lastName: 'Skywalker', fileNumber: '770525', frequency: { times: 3, perWeeks: 1 } },
  { firstName: 'Leia', lastName: 'Organa', fileNumber: '770526', frequency: { times: 2, perWeeks: 1 } },
  { firstName: 'Han', lastName: 'Solo', fileNumber: '800521', frequency: { times: 1, perWeeks: 2 } },
  { firstName: 'Chewbacca', lastName: 'de Kashyyyk', fileNumber: '191977', frequency: { times: 1, perWeeks: 4 } },
  { firstName: 'Obi-Wan', lastName: 'Kenobi', fileNumber: '570211', frequency: { times: 1, perWeeks: 8 } },
  { firstName: 'Anakin', lastName: 'Skywalker', fileNumber: '660604', frequency: { times: 3, perWeeks: 1 } },
  { firstName: 'Padmé', lastName: 'Amidala', fileNumber: '650216', frequency: { times: 1, perWeeks: 3 } },
  { firstName: 'Lando', lastName: 'Calrissian', fileNumber: '800517', frequency: { times: 1, perWeeks: 2 } },
  { firstName: 'Yoda', lastName: 'de Dagobah', fileNumber: '000900', frequency: { times: 1, perWeeks: 12 } },
  { firstName: 'Rey', lastName: 'Palpatine', fileNumber: '151218', frequency: { times: 2, perWeeks: 1 } },
  { firstName: 'R2', lastName: 'D2', fileNumber: '320123', frequency: { times: 1, perWeeks: 6 } },
  { firstName: 'C', lastName: '3PO', fileNumber: '320124', frequency: { times: 4, perWeeks: 1 } },
  { firstName: 'BB', lastName: '8', fileNumber: '151217', frequency: { times: 1, perWeeks: 2 } },
  { firstName: 'Wicket W.', lastName: 'Warrick', fileNumber: '830525', frequency: { times: 1, perWeeks: 3 } },
  { firstName: 'Jabba', lastName: 'le Hutt', fileNumber: '830526', frequency: { times: 1, perWeeks: 16 } },
  { firstName: 'Jar Jar', lastName: 'Binks', fileNumber: '990519', frequency: { times: 5, perWeeks: 1 } },
];

function login() {
  const pool = new CognitoUserPool({ UserPoolId: POOL_ID, ClientId: CLIENT_ID });
  const user = new CognitoUser({ Username: EMAIL, Pool: pool });
  const details = new AuthenticationDetails({ Username: EMAIL, Password: PASSWORD });
  return new Promise((resolve, reject) => {
    user.authenticateUser(details, {
      onSuccess: (session) => resolve(session.getIdToken().getJwtToken()),
      onFailure: reject,
      newPasswordRequired: () =>
        reject(new Error('Account pending a password change — sign in once in the app first.')),
    });
  });
}

async function main() {
  let token = TOKEN;
  if (!token) {
    console.log(`Signing in to Cognito (${EMAIL})…`);
    token = await login();
  }
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const listRes = await fetch(`${API_BASE}/patients`, { headers });
  if (!listRes.ok) throw new Error(`GET /patients → ${listRes.status}`);
  const existing = await listRes.json();
  const knownFiles = new Set(existing.map((p) => p.fileNumber).filter(Boolean));

  let created = 0;
  for (const p of PATIENTS) {
    if (knownFiles.has(p.fileNumber)) {
      console.log(`— ${p.firstName} ${p.lastName} (file ${p.fileNumber}) already exists, skipped`);
      continue;
    }
    const res = await fetch(`${API_BASE}/patients`, {
      method: 'POST',
      headers,
      body: JSON.stringify(p),
    });
    if (!res.ok) {
      const body = await res.text();
      console.error(`✗ ${p.firstName} ${p.lastName} : ${res.status} ${body}`);
      continue;
    }
    created++;
    console.log(`✓ ${p.firstName} ${p.lastName} — ${p.frequency.times}x / ${p.frequency.perWeeks} wk`);
  }
  console.log(`Done: ${created} created, ${PATIENTS.length - created} skipped/failed.`);
}

main().catch((err) => {
  console.error('Failed:', err.message ?? err);
  process.exit(1);
});

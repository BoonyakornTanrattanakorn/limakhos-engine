// Smoke test for the Worker's auth + read-only API, run against `wrangler dev --local`.
//
// One-time setup (generates an RSA test key under .wrangler/ and writes .dev.vars with
// GOOGLE_CLIENT_ID + GOOGLE_JWKS_OVERRIDE; both are git-ignored):
//     node tests/auth_smoke.mjs --setup
// Then (from crates/makhos-worker):
//     npx wrangler d1 migrations apply limakhos --local
//     npx wrangler dev --local            # port 8787
//     node tests/auth_smoke.mjs           # BASE_URL=http://127.0.0.1:8787 by default
//
// Exports `signIdToken`, `testClientId` etc. so the integration suite can reuse them.

import { generateKeyPairSync, createPrivateKey, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const crateDir = join(here, '..');
const keyFile = join(crateDir, '.wrangler', 'test-google-key.json');
const devVarsFile = join(crateDir, '.dev.vars');

export const testClientId = 'test-client-id.apps.googleusercontent.com';
export const testKid = 'limakhos-test-key-1';
export const testIssuer = 'limakhos-test';

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/** Load (or create) the persisted test key pair. */
export function loadTestKey() {
  if (!existsSync(keyFile)) {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    mkdirSync(dirname(keyFile), { recursive: true });
    writeFileSync(
      keyFile,
      JSON.stringify({
        privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
        jwk: { ...publicKey.export({ format: 'jwk' }), kid: testKid, alg: 'RS256', use: 'sig' },
      }),
    );
  }
  const k = JSON.parse(readFileSync(keyFile, 'utf8'));
  return { privateKey: createPrivateKey(k.privatePem), jwk: k.jwk };
}

/** Raw HTTP request carrying `Upgrade: websocket` (fetch() forbids that header). Resolves to the status. */
export function rawUpgrade(base, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(base + path, {
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', ...headers },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
}

/** Write `.dev.vars` for `wrangler dev` (keeps unrelated lines). */
export function writeDevVars() {
  const { jwk } = loadTestKey();
  const keep = existsSync(devVarsFile)
    ? readFileSync(devVarsFile, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l && !/^(GOOGLE_CLIENT_ID|GOOGLE_JWKS_OVERRIDE)=/.test(l))
    : [];
  keep.push(`GOOGLE_CLIENT_ID=${testClientId}`);
  keep.push(`GOOGLE_JWKS_OVERRIDE=${JSON.stringify({ keys: [jwk] })}`);
  writeFileSync(devVarsFile, keep.join('\n') + '\n');
  return devVarsFile;
}

/**
 * Sign a Google-style ID token. `claims` override the defaults; `opts.key` signs with another key,
 * `opts.header` overrides header fields, `opts.alg` lets tests forge headers.
 */
export function signIdToken(claims = {}, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', kid: testKid, typ: 'JWT', ...(opts.header ?? {}) };
  const payload = {
    iss: testIssuer,
    aud: testClientId,
    sub: `sub-${Math.random().toString(36).slice(2)}`,
    iat: now,
    exp: now + 3600,
    ...claims,
  };
  const signingInput = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
  const key = opts.key ?? loadTestKey().privateKey;
  const sig = sign('RSA-SHA256', Buffer.from(signingInput), key);
  return `${signingInput}.${b64u(sig)}`;
}

// ---------------------------------------------------------------------------------------------

async function run() {
  const base = (process.env.BASE_URL ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
  let passed = 0;
  let failed = 0;
  const check = (name, cond, extra = '') => {
    if (cond) {
      passed++;
      console.log(`  ok   ${name}`);
    } else {
      failed++;
      console.log(`  FAIL ${name} ${extra}`);
    }
  };
  const call = async (method, path, { body, token, headers } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: res.status, json, text, headers: res.headers };
  };
  const google = (credential, username) =>
    call('POST', '/api/auth/google', { body: username === undefined ? { credential } : { credential, username } });

  const run = Date.now().toString(36);
  const name = `Smoke${run}`.slice(0, 20);

  console.log('health');
  const health = await call('GET', '/api/health');
  check('GET /api/health 200', health.status === 200 && health.json?.status === 'ok');

  console.log('first sign-in: needs_username');
  const sub1 = `sub-a-${run}`;
  let r = await google(signIdToken({ sub: sub1, name: 'Somchai Jaidee', given_name: name }));
  check('200 needs_username', r.status === 200 && r.json?.needs_username === true, r.text);
  check('suggestion derived from given_name', r.json?.suggested_username?.startsWith(name), r.text);
  check('no token issued yet', r.json?.token === undefined);
  r = await google(signIdToken({ sub: `sub-thai-${run}`, name: 'สมชาย' }));
  check('non-ascii name falls back to player####', /^player\d{4}$/.test(r.json?.suggested_username ?? ''), r.text);

  console.log('register with username');
  r = await google(signIdToken({ sub: sub1 }), 'ab');
  check('too-short username -> 400', r.status === 400, r.text);
  r = await google(signIdToken({ sub: sub1 }), 'bad name!');
  check('invalid chars -> 400', r.status === 400, r.text);
  const username = name;
  r = await google(signIdToken({ sub: sub1 }), username);
  check('201 {token,user}', r.status === 201 && r.json?.token?.length === 64 && r.json?.user?.username === username, r.text);
  const token1 = r.json?.token;
  const user1 = r.json?.user;
  check('user has defaults, no google_sub/email', user1?.rating === 1500 && user1?.rd === 350 && user1?.games_played === 0 && !('google_sub' in user1) && !('email' in user1), JSON.stringify(user1));

  console.log('me / logout');
  r = await call('GET', '/api/auth/me', { token: token1 });
  check('me 200 same user', r.status === 200 && r.json?.user?.id === user1?.id, r.text);
  r = await call('GET', '/api/auth/me');
  check('me without token 401', r.status === 401, r.text);
  r = await call('GET', '/api/auth/me', { token: 'f'.repeat(64) });
  check('me with unknown token 401', r.status === 401, r.text);

  console.log('known sub signs in again');
  r = await google(signIdToken({ sub: sub1 }));
  check('200 {token,user} (no username needed)', r.status === 200 && r.json?.token?.length === 64 && r.json?.user?.id === user1?.id, r.text);
  const token2 = r.json?.token;
  check('new session token differs', token2 && token2 !== token1);
  r = await google(signIdToken({ sub: sub1 }), 'ignored_name');
  check('known sub ignores supplied username (200, same user)', r.status === 200 && r.json?.user?.id === user1?.id, r.text);

  console.log('username conflict');
  r = await google(signIdToken({ sub: `sub-b-${run}` }), username.toUpperCase());
  check('case-insensitive duplicate -> 409', r.status === 409, r.text);
  r = await google(signIdToken({ sub: `sub-b-${run}`, given_name: name }));
  check('suggestion skips the taken name', r.status === 200 && r.json?.suggested_username?.toLowerCase() !== username.toLowerCase() && r.json?.suggested_username?.startsWith(name), r.text);

  console.log('rejected credentials');
  const { generateKeyPairSync: gen } = await import('node:crypto');
  const otherKey = gen('rsa', { modulusLength: 2048 }).privateKey;
  const now = Math.floor(Date.now() / 1000);
  const good = signIdToken({ sub: `sub-c-${run}` });
  const [h, p, s] = good.split('.');
  const tamperedPayload = b64u(JSON.stringify({ iss: testIssuer, aud: testClientId, sub: 'someone-else', exp: now + 3600 }));
  const cases = [
    ['bad signature (other key)', signIdToken({}, { key: otherKey })],
    ['tampered payload', `${h}.${tamperedPayload}.${s}`],
    ['expired', signIdToken({ exp: now - 3600 })],
    ['wrong audience', signIdToken({ aud: 'someone-elses-client' })],
    ['wrong issuer', signIdToken({ iss: 'https://evil.example' })],
    ['unknown kid', signIdToken({}, { header: { kid: 'nope' } })],
    ['alg none', signIdToken({}, { header: { alg: 'none' } })],
    ['alg HS256', signIdToken({}, { header: { alg: 'HS256' } })],
    ['garbage', 'not.a.jwt'],
    ['two parts', 'a.b'],
    ['empty', ''],
  ];
  for (const [label, cred] of cases) {
    r = await google(cred);
    check(`${label} -> 401`, r.status === 401, `${r.status} ${r.text}`);
  }
  r = await google(signIdToken({ exp: now - 30 }));
  check('expired within 60s skew still accepted', r.status === 200 && r.json?.needs_username === true, r.text);
  r = await call('POST', '/api/auth/google', { body: { nope: 1 } });
  check('missing credential -> 400', r.status === 400, r.text);
  r = await call('POST', '/api/auth/google', { headers: { 'Content-Type': 'application/json' } });
  check('empty body -> 400', r.status === 400, r.text);

  console.log('lobby / lists');
  r = await call('GET', '/api/lobby');
  check('lobby shape (guest)', r.status === 200 && Array.isArray(r.json?.rooms) && Array.isArray(r.json?.leaderboard) && Array.isArray(r.json?.recent_games) && r.json?.user === null, r.text);
  check('lobby leaderboard non-empty', r.json?.leaderboard?.length >= 1);
  r = await call('GET', '/api/lobby', { token: token1 });
  check('lobby with token returns user', r.status === 200 && r.json?.user?.id === user1?.id, r.text);
  r = await call('GET', '/api/lobby', { token: 'bad' });
  check('lobby with bad token -> user null (still 200)', r.status === 200 && r.json?.user === null, r.text);
  r = await call('GET', '/api/leaderboard?limit=1');
  check('leaderboard limit=1', r.status === 200 && r.json?.players?.length === 1, r.text);
  r = await call('GET', '/api/leaderboard?limit=0');
  check('leaderboard limit=0 clamps to 1', r.status === 200 && r.json?.players?.length === 1, r.text);
  r = await call('GET', '/api/leaderboard');
  check('leaderboard default ok', r.status === 200 && r.json?.players?.length >= 1);
  r = await call('GET', '/api/games');
  check('games ok', r.status === 200 && Array.isArray(r.json?.games), r.text);
  r = await call('GET', '/api/games/does-not-exist/pdn');
  check('unknown game pdn -> 404', r.status === 404, r.text);

  console.log('logout');
  r = await call('POST', '/api/auth/logout', { token: token1 });
  check('logout 200', r.status === 200 && r.json?.ok === true, r.text);
  r = await call('GET', '/api/auth/me', { token: token1 });
  check('me after logout -> 401', r.status === 401, r.text);
  r = await call('GET', '/api/auth/me', { token: token2 });
  check('other session of the same user still valid', r.status === 200, r.text);
  r = await call('POST', '/api/auth/logout');
  check('logout without token is a no-op 200', r.status === 200, r.text);

  console.log('rooms input validation (no Durable Object needed)');
  r = await call('POST', '/api/rooms', { body: { time_control: '7+7' } });
  check('unsupported time control -> 400', r.status === 400, r.text);
  r = await call('POST', '/api/rooms', { headers: { 'Content-Type': 'application/json' } });
  check('rooms: empty body -> 400', r.status === 400, r.text);

  console.log('websocket route guards');
  r = await call('GET', '/ws/room/abc');
  check('no Upgrade header -> 426', r.status === 426, r.text);
  const badId = await rawUpgrade(base, '/ws/room/bad%20id');
  check('malformed room id -> 404', badId === 404, `${badId}`);

  console.log('CORS');
  r = await call('OPTIONS', '/api/rooms', { headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  check('preflight 204 with allow-origin *', r.status === 204 && r.headers.get('access-control-allow-origin') === '*' && /authorization/i.test(r.headers.get('access-control-allow-headers') ?? ''), `${r.status}`);
  r = await call('GET', '/api/health');
  check('GET has allow-origin *', r.headers.get('access-control-allow-origin') === '*');
  r = await call('GET', '/api/nope');
  check('unknown api route -> 404 json', r.status === 404 && r.json?.error === 'Not found');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--setup')) {
    console.log(`wrote ${writeDevVars()} (GOOGLE_CLIENT_ID=${testClientId} + GOOGLE_JWKS_OVERRIDE)`);
  } else {
    run().catch((e) => {
      console.error(e);
      process.exit(1);
    });
  }
}

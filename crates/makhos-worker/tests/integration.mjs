// Self-contained integration suite for the Worker + Durable Objects + D1, run against a real
// `wrangler dev --local`. Everything goes through the public API (Google ID-token sign-in,
// `POST /api/rooms`, `/ws/room/:id`); nothing is inserted behind the Worker's back.
//
//   npm run test:integration                 # fast scenarios (~1-2 min after the wasm build)
//   npm run test:integration -- --slow       # + 3+2 flag-time scenarios (~3.5 min extra, run in parallel)
//   node tests/integration.mjs --only rated  # run scenarios whose name contains "rated"
//   node tests/integration.mjs --keep        # keep the temp dir (wrangler log, local state) afterwards
//
// What the runner does by itself (nothing to set up first):
//   1. generates a throw-away RSA key; its JWKS + a fake client id are handed to wrangler with
//      `--var` (GOOGLE_CLIENT_ID, GOOGLE_JWKS_OVERRIDE), so no `.dev.vars` is touched
//   2. makes sure `web/dist/index.html` exists (placeholder only if missing; removed again afterwards)
//   3. applies the D1 migrations to a FRESH local state dir in the OS temp dir (`--persist-to`)
//   4. starts `wrangler dev --local` on free ports, waits for `/api/health`
//   5. runs the scenarios, then kills the whole wrangler/workerd process tree (also on failure,
//      Ctrl+C, and on Windows), and deletes the temp dir
//
// Needs Node >= 22 (global WebSocket with undici's `headers` option), `worker-build` on PATH
// (wrangler's `[build]` command runs it), and `npm ci` done in this crate.

import assert from 'node:assert/strict';
import { generateKeyPairSync, createPrivateKey, sign } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const crateDir = join(here, '..');
const webDist = join(crateDir, '..', '..', 'web', 'dist');
const wranglerJs = join(crateDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

const args = process.argv.slice(2);
const SLOW = args.includes('--slow');
const KEEP = args.includes('--keep');
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const IDLE_MS = Number(process.env.IDLE_MS ?? 12_000);
const STARTUP_TIMEOUT_MS = Number(process.env.STARTUP_TIMEOUT_MS ?? 15 * 60_000);

const testClientId = 'test-client-id.apps.googleusercontent.com';
const testKid = 'limakhos-test-key-1';
const testIssuer = 'limakhos-test';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const isWin = process.platform === 'win32';

// ---------------------------------------------------------------------------------------------
// Test Google key + token signing
// ---------------------------------------------------------------------------------------------

const { privateKey: googleKey, publicKey: googlePub } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...googlePub.export({ format: 'jwk' }), kid: testKid, alg: 'RS256', use: 'sig' }] };

/** Sign a Google-style ID token. `opts.key` signs with another key, `opts.header` overrides header fields. */
function signIdToken(claims = {}, opts = {}) {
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
  const sig = sign('RSA-SHA256', Buffer.from(signingInput), opts.key ?? googleKey);
  return `${signingInput}.${b64u(sig)}`;
}

// ---------------------------------------------------------------------------------------------
// wrangler lifecycle
// ---------------------------------------------------------------------------------------------

let tmpRoot = null;
let wrangler = null; // { child, log, logPath }
let createdDist = null; // path of the placeholder dir we made, if any
let cleanedUp = false;

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

/** Kill wrangler and every child (workerd, the build) synchronously. Safe to call repeatedly. */
function killWranglerSync(force) {
  const child = wrangler?.child;
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  try {
    if (isWin) {
      spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM'); // detached => own process group
    }
  } catch {
    // already gone
  }
}

async function stopWrangler() {
  const child = wrangler?.child;
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  killWranglerSync(false);
  const timedOut = await Promise.race([exited.then(() => false), sleep(8000).then(() => true)]);
  if (timedOut) {
    killWranglerSync(true);
    await Promise.race([exited, sleep(3000)]);
  }
  if (!isWin) {
    try {
      process.kill(-child.pid, 'SIGKILL'); // sweep stragglers (workerd) left in the group
    } catch {
      // nothing left
    }
  }
}

/** Remove the temp dir and the placeholder web/dist; retries because workerd releases files late on Windows. */
async function removeTempDirs() {
  if (createdDist) rmSync(createdDist, { recursive: true, force: true });
  createdDist = null;
  if (!tmpRoot || KEEP) return;
  for (let attempt = 1; ; attempt++) {
    try {
      rmSync(tmpRoot, { recursive: true, force: true });
      return;
    } catch (e) {
      if (attempt >= 20) {
        console.warn(`[cleanup] could not remove ${tmpRoot}: ${e.code ?? e}`); // never fail the run over a temp dir
        return;
      }
      await sleep(500);
    }
  }
}

/** Last-resort synchronous cleanup for signals / unexpected exit. */
function cleanupSync() {
  if (cleanedUp) return;
  cleanedUp = true;
  killWranglerSync(true);
  if (createdDist) rmSync(createdDist, { recursive: true, force: true });
  if (tmpRoot && !KEEP) {
    try {
      rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
    } catch {
      // best effort
    }
  }
}

function logTail(n = 60) {
  try {
    return readFileSync(wrangler.logPath, 'utf8').split(/\r?\n/).slice(-n).join('\n');
  } catch {
    return '(no wrangler log)';
  }
}

function wranglerEnv() {
  return {
    ...process.env,
    CI: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    WRANGLER_SEND_METRICS: 'false',
    WRANGLER_LOG_PATH: join(tmpRoot, 'wrangler-logs'),
    // keep wrangler's own config/cache out of the developer's profile where possible
    CLOUDFLARE_API_TOKEN: '',
  };
}

function ensureWebDist() {
  const index = join(webDist, 'index.html');
  if (existsSync(index)) return;
  const dirExisted = existsSync(webDist);
  mkdirSync(webDist, { recursive: true });
  writeFileSync(index, '<!doctype html><title>limakhos integration placeholder</title>\n');
  createdDist = dirExisted ? index : webDist; // remove only what we made
  console.log(`[setup] web/dist/index.html missing: wrote a placeholder (removed again afterwards)`);
}

function applyMigrations(persistDir) {
  console.log('[setup] applying D1 migrations to a fresh local database');
  const r = spawnSync(
    process.execPath,
    [wranglerJs, 'd1', 'migrations', 'apply', 'limakhos', '--local', '--persist-to', persistDir],
    { cwd: crateDir, env: wranglerEnv(), encoding: 'utf8' },
  );
  if (r.status !== 0) {
    throw new Error(`d1 migrations apply failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  }
}

async function startWrangler(persistDir) {
  const port = await freePort();
  let inspector = await freePort();
  while (inspector === port) inspector = await freePort();
  const logPath = join(tmpRoot, 'wrangler.log');
  const logFd = openSync(logPath, 'w'); // the child inherits it; we close ours so the file can be deleted
  const wargs = [
    wranglerJs,
    'dev',
    '--local',
    '--ip',
    '127.0.0.1',
    '--port',
    String(port),
    '--inspector-port',
    String(inspector),
    '--persist-to',
    persistDir,
    '--show-interactive-dev-session=false',
    '--var',
    `GOOGLE_CLIENT_ID:${testClientId}`,
    '--var',
    `GOOGLE_JWKS_OVERRIDE:${JSON.stringify(jwks)}`,
  ];
  console.log(`[setup] starting wrangler dev on 127.0.0.1:${port} (first start compiles the wasm: minutes)`);
  const child = spawn(process.execPath, wargs, {
    cwd: crateDir,
    env: wranglerEnv(),
    stdio: ['ignore', logFd, logFd],
    detached: !isWin, // own process group so the whole tree can be signalled
    windowsHide: true,
  });
  closeSync(logFd);
  wrangler = { child, logPath, port };

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + STARTUP_TIMEOUT_MS;
  for (;;) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler exited early (code ${child.exitCode}):\n${logTail()}`);
    }
    if (Date.now() > deadline) throw new Error(`wrangler did not become healthy in time:\n${logTail()}`);
    try {
      const res = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(3000) });
      if (res.ok && (await res.json()).status === 'ok') break;
    } catch {
      // not up yet
    }
    await sleep(1000);
  }
  return base;
}

// ---------------------------------------------------------------------------------------------
// HTTP / WebSocket helpers (bound to BASE once wrangler is up)
// ---------------------------------------------------------------------------------------------

let BASE = '';

async function call(method, path, { body, token, headers } = {}) {
  const res = await fetch(BASE + path, {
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
  } catch {
    // not JSON
  }
  return { status: res.status, json, text, headers: res.headers };
}

const google = (credential, username) =>
  call('POST', '/api/auth/google', { body: username === undefined ? { credential } : { credential, username } });

/** Raw HTTP request carrying `Upgrade: websocket` (fetch() forbids that header). Resolves `{status, body}`. */
function rawUpgrade(path, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(BASE + path, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
        ...headers,
      },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve({ status: res.statusCode, body: '' });
    });
    req.on('response', (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const runId = Date.now().toString(36);
let userCounter = 0;

/** Create a user through the real sign-in flow (first sign-in with a username => 201). */
async function makeUser(prefix) {
  const n = ++userCounter;
  const sub = `sub-${prefix}-${runId}-${n}`;
  const name = `${prefix}${runId}${n}`.slice(0, 24);
  const r = await google(signIdToken({ sub, name: `Display ${prefix}` }), name);
  assert.equal(r.status, 201, `sign-up ${name}: ${r.text}`);
  assert.equal(r.json.user.username, name);
  return { sub, name, token: r.json.token, user: r.json.user };
}

async function createRoom(body, token) {
  const r = await call('POST', '/api/rooms', { body, token });
  assert.equal(r.status, 201, `POST /api/rooms ${JSON.stringify(body)} -> ${r.status} ${r.text}`);
  assert.equal(r.json.ws_path, `/ws/room/${r.json.room.id}`);
  return r.json;
}

const roomsList = async () => (await call('GET', '/api/rooms')).json.rooms;
const gamesList = async (limit = 100) => (await call('GET', `/api/games?limit=${limit}`)).json.games;
const leaderboard = async () => (await call('GET', '/api/leaderboard?limit=100')).json.players;
const me = async (token) => (await call('GET', '/api/auth/me', { token })).json.user;

/** Poll until `fn()` returns truthy (lobby bookkeeping is asynchronous: RoomDO notifies LobbyDO). */
async function eventually(fn, what, timeoutMs = 8000) {
  const end = Date.now() + timeoutMs;
  let last;
  for (;;) {
    last = await fn();
    if (last) return last;
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`);
    await sleep(150);
  }
}

class Client {
  constructor(label, ws) {
    this.label = label;
    this.ws = ws;
    this.msgs = [];
    this.waiters = [];
    this.closed = false;
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      this.msgs.push(m);
      this.waiters = this.waiters.filter((w) => !w(m));
    });
    ws.addEventListener('close', () => (this.closed = true));
  }

  /** Open `/ws/room/:id`. `token`, `name`, `role` are query params; `headers` are extra upgrade headers. */
  static open(label, roomId, { token, name, role, headers } = {}) {
    const q = new URLSearchParams();
    if (token) q.set('token', token);
    if (name) q.set('name', name);
    if (role) q.set('role', role);
    const url = `${BASE.replace(/^http/, 'ws')}/ws/room/${roomId}?${q}`;
    const ws = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
    const c = new Client(label, ws);
    return new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(c));
      ws.addEventListener('error', () => reject(new Error(`${label}: websocket error opening ${url}`)));
    });
  }

  send(obj) {
    this.ws.send(JSON.stringify(obj));
  }

  close() {
    try {
      this.ws.close(1000, 'bye');
    } catch {
      // already closed
    }
  }

  /** Next (or already received, unconsumed) message matching `pred`. */
  waitFor(pred, timeoutMs = 10_000, what = 'message') {
    const idx = this.msgs.findIndex(pred);
    if (idx >= 0) return Promise.resolve(this.msgs.splice(idx, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.label}: timeout waiting for ${what}`)), timeoutMs);
      this.waiters.push((m) => {
        if (!pred(m)) return false;
        clearTimeout(timer);
        const i = this.msgs.indexOf(m);
        if (i >= 0) this.msgs.splice(i, 1);
        resolve(m);
        return true;
      });
    });
  }

  type(t, timeoutMs) {
    return this.waitFor((m) => m.type === t, timeoutMs, `type=${t}`);
  }

  /** Next `state` message whose snapshot matches `pred`; resolves to the snapshot. */
  async state(pred = () => true, timeoutMs) {
    const m = await this.waitFor((m) => m.type === 'state' && pred(m.state), timeoutMs, 'matching state');
    return m.state;
  }

  drain() {
    this.msgs.length = 0;
  }
}

/** Open two clients, return both welcome messages: light first, then dark (room must be fresh). */
async function seatTwo(roomId, a, b) {
  const ca = await Client.open(a.label, roomId, a);
  const wa = await ca.type('welcome');
  const cb = await Client.open(b.label, roomId, b);
  const wb = await cb.type('welcome');
  return { ca, cb, wa, wb };
}

// ---------------------------------------------------------------------------------------------
// Scenario runner
// ---------------------------------------------------------------------------------------------

const results = []; // { name, ok, ms, error }
const soft = { passed: 0, failed: 0 };
let currentFailures = null;

/** Soft assertion: recorded, does not abort the scenario (used by the long auth scenario). */
function check(name, cond, extra = '') {
  if (cond) {
    soft.passed++;
    if (process.env.VERBOSE) console.log(`    ok   ${name}`);
  } else {
    soft.failed++;
    const line = `${name} ${extra}`.trim();
    currentFailures?.push(line);
    console.log(`    FAIL ${line}`);
  }
}

async function scenario(name, fn) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now();
  const failures = [];
  currentFailures = failures;
  let error = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  currentFailures = null;
  const ms = Date.now() - t0;
  const ok = !error && failures.length === 0;
  results.push({ name, ok, ms, error: error ? (error.stack ?? String(error)) : failures.join('; ') });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} (${(ms / 1000).toFixed(1)} s)`);
  if (!ok) console.log(`      ${error ? (error.stack ?? error) : failures.join('\n      ')}`);
}

// Same, but safe to run concurrently (no shared `currentFailures`).
async function scenarioParallel(name, fn) {
  if (only && !name.includes(only)) return;
  const t0 = Date.now();
  let error = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  const ms = Date.now() - t0;
  results.push({ name, ok: !error, ms, error: error ? (error.stack ?? String(error)) : '' });
  console.log(`${error ? 'FAIL' : 'PASS'}  ${name} (${(ms / 1000).toFixed(1)} s)`);
  if (error) console.log(`      ${error.stack ?? error}`);
}

// ---------------------------------------------------------------------------------------------
// Scenarios
// ---------------------------------------------------------------------------------------------

async function scenarioAuth() {
  const name = `Smoke${runId}`.slice(0, 20);

  const health = await call('GET', '/api/health');
  check('GET /api/health 200', health.status === 200 && health.json?.status === 'ok');

  // first sign-in: needs_username
  const sub1 = `sub-a-${runId}`;
  let r = await google(signIdToken({ sub: sub1, name: 'Somchai Jaidee', given_name: name }));
  check('first sign-in: 200 needs_username', r.status === 200 && r.json?.needs_username === true, r.text);
  check('suggestion derived from given_name', r.json?.suggested_username?.startsWith(name), r.text);
  check('no token issued yet', r.json?.token === undefined);
  r = await google(signIdToken({ sub: `sub-thai-${runId}`, name: 'สมชาย' }));
  check('non-ascii name falls back to player####', /^player\d{4}$/.test(r.json?.suggested_username ?? ''), r.text);

  // register with username
  r = await google(signIdToken({ sub: sub1 }), 'ab');
  check('too-short username -> 400', r.status === 400, r.text);
  r = await google(signIdToken({ sub: sub1 }), 'bad name!');
  check('invalid chars -> 400', r.status === 400, r.text);
  const username = name;
  r = await google(signIdToken({ sub: sub1 }), username);
  check('201 {token,user}', r.status === 201 && r.json?.token?.length === 64 && r.json?.user?.username === username, r.text);
  const token1 = r.json?.token;
  const user1 = r.json?.user;
  check(
    'user has defaults, no google_sub/email',
    user1?.rating === 1500 && user1?.rd === 350 && user1?.games_played === 0 && !('google_sub' in user1) && !('email' in user1),
    JSON.stringify(user1),
  );

  // me
  r = await call('GET', '/api/auth/me', { token: token1 });
  check('me 200 same user', r.status === 200 && r.json?.user?.id === user1?.id, r.text);
  r = await call('GET', '/api/auth/me');
  check('me without token 401', r.status === 401, r.text);
  r = await call('GET', '/api/auth/me', { token: 'f'.repeat(64) });
  check('me with unknown token 401', r.status === 401, r.text);

  // known sub signs in again
  r = await google(signIdToken({ sub: sub1 }));
  check('known sub: 200 {token,user} without username', r.status === 200 && r.json?.token?.length === 64 && r.json?.user?.id === user1?.id, r.text);
  const token2 = r.json?.token;
  check('new session token differs', token2 && token2 !== token1);
  r = await google(signIdToken({ sub: sub1 }), 'ignored_name');
  check('known sub ignores supplied username (200, same user)', r.status === 200 && r.json?.user?.id === user1?.id, r.text);

  // username conflict
  r = await google(signIdToken({ sub: `sub-b-${runId}` }), username.toUpperCase());
  check('case-insensitive duplicate -> 409', r.status === 409, r.text);
  r = await google(signIdToken({ sub: `sub-b-${runId}`, given_name: name }));
  check(
    'suggestion skips the taken name',
    r.status === 200 && r.json?.suggested_username?.toLowerCase() !== username.toLowerCase() && r.json?.suggested_username?.startsWith(name),
    r.text,
  );

  // rejected credentials
  const otherKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const now = Math.floor(Date.now() / 1000);
  const good = signIdToken({ sub: `sub-c-${runId}` });
  const [h, , s] = good.split('.');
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
    check(`rejected: ${label} -> 401`, r.status === 401, `${r.status} ${r.text}`);
  }
  r = await google(signIdToken({ exp: now - 30 }));
  check('expired within 60s skew still accepted', r.status === 200 && r.json?.needs_username === true, r.text);
  r = await call('POST', '/api/auth/google', { body: { nope: 1 } });
  check('missing credential -> 400', r.status === 400, r.text);
  r = await call('POST', '/api/auth/google', { headers: { 'Content-Type': 'application/json' } });
  check('empty body -> 400', r.status === 400, r.text);

  // list endpoints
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

  // logout
  r = await call('POST', '/api/auth/logout', { token: token1 });
  check('logout 200', r.status === 200 && r.json?.ok === true, r.text);
  r = await call('GET', '/api/auth/me', { token: token1 });
  check('me after logout -> 401', r.status === 401, r.text);
  r = await call('GET', '/api/auth/me', { token: token2 });
  check('other session of the same user still valid', r.status === 200, r.text);
  r = await call('POST', '/api/auth/logout');
  check('logout without token is a no-op 200', r.status === 200, r.text);

  // rooms input validation, websocket route guards, CORS
  r = await call('POST', '/api/rooms', { body: { time_control: '7+7' } });
  check('unsupported time control -> 400', r.status === 400, r.text);
  r = await call('POST', '/api/rooms', { headers: { 'Content-Type': 'application/json' } });
  check('rooms: empty body -> 400', r.status === 400, r.text);
  r = await call('GET', '/ws/room/abc');
  check('ws: no Upgrade header -> 426', r.status === 426, r.text);
  const badId = await rawUpgrade('/ws/room/bad%20id');
  check('ws: malformed room id -> 404', badId.status === 404, `${badId.status}`);
  r = await call('OPTIONS', '/api/rooms', {
    headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization,content-type' },
  });
  check(
    'CORS preflight 204 with allow-origin *',
    r.status === 204 && r.headers.get('access-control-allow-origin') === '*' && /authorization/i.test(r.headers.get('access-control-allow-headers') ?? ''),
    `${r.status}`,
  );
  r = await call('GET', '/api/health');
  check('CORS: GET has allow-origin *', r.headers.get('access-control-allow-origin') === '*');
  r = await call('GET', '/api/nope');
  check('unknown api route -> 404 json', r.status === 404 && r.json?.error === 'Not found');
}

async function scenarioLobbyShape() {
  const u = await makeUser('Lob');
  // a public waiting room so `rooms` is non-empty ("unlimited" pool is used by no other scenario)
  const open = await createRoom({ time_control: 'unlimited', mode: 'matchmake', private: false, rated: false, guest_name: 'LobbyGuest' });
  assert.equal(open.matched, false);

  const guest = await call('GET', '/api/lobby');
  assert.equal(guest.status, 200, guest.text);
  assert.deepEqual(Object.keys(guest.json).sort(), ['leaderboard', 'recent_games', 'rooms', 'user']);
  assert.ok(Array.isArray(guest.json.rooms) && Array.isArray(guest.json.leaderboard) && Array.isArray(guest.json.recent_games));
  assert.equal(guest.json.user, null, 'no token => user null');
  assert.ok(guest.json.rooms.some((r) => r.id === open.room.id), 'public waiting room listed');
  assert.ok(guest.json.leaderboard.some((p) => p.id === u.user.id), 'new user on leaderboard');
  assert.ok(!('google_sub' in guest.json.leaderboard[0]), 'no google_sub leaked');

  const authed = await call('GET', '/api/lobby', { token: u.token });
  assert.equal(authed.status, 200);
  assert.equal(authed.json.user?.id, u.user.id, 'valid token => user');
  assert.equal(authed.json.user.username, u.name);

  const bad = await call('GET', '/api/lobby', { token: 'bad' });
  assert.equal(bad.status, 200, 'bad token still 200');
  assert.equal(bad.json.user, null);

  // after logout the same token yields a guest view
  await call('POST', '/api/auth/logout', { token: u.token });
  assert.equal((await call('GET', '/api/lobby', { token: u.token })).json.user, null);
}

async function scenarioPrivateGame() {
  const A = await makeUser('Pa');
  const B = await makeUser('Pb');
  const before = { a: await me(A.token), b: await me(B.token) };

  // A creates a casual private room and asks for dark
  const created = await createRoom({ time_control: '5+3', private: true, rated: false, color: 'dark' }, A.token);
  const id = created.room.id;
  assert.equal(created.matched, false);
  assert.equal(created.assigned_color, 'dark');
  assert.equal(created.room.status, 'waiting');
  assert.equal(created.room.rated, false);
  assert.equal(created.room.dark.user_id, A.user.id);
  assert.equal(created.room.dark.name, A.name);
  assert.ok(!(await roomsList()).some((r) => r.id === id), 'private rooms are never listed (direct link only)');
  assert.ok(!(await call('GET', '/api/lobby')).json.rooms.some((r) => r.id === id), 'nor in /api/lobby');

  // B sits down first and takes light; A then reclaims the reserved dark seat by token
  const b = await Client.open('B', id, { token: B.token, name: 'ignored-for-users' });
  const wb = await b.type('welcome');
  assert.equal(wb.your_role, 'light');
  assert.equal(wb.your_name, B.name, 'signed-in users are named after their account');
  assert.equal(wb.state.status, 'waiting');
  const a = await Client.open('A', id, { token: A.token });
  const wa = await a.type('welcome');
  assert.equal(wa.your_role, 'dark');
  assert.equal(wa.state.status, 'active');
  assert.equal(wa.state.light.user_id, B.user.id);
  assert.equal(wa.state.dark.user_id, A.user.id);
  await b.state((s) => s.status === 'active');

  // spectator
  const sp = await Client.open('SP', id, { name: 'Obs', role: 'spectator' });
  assert.equal((await sp.type('welcome')).your_role, 'spectator');
  await b.state((s) => s.spectators === 1);
  await a.state((s) => s.spectators === 1);

  // errors
  sp.send({ type: 'move', move: '6-10' });
  assert.match((await sp.type('error')).message, /Spectators/);
  b.send({ type: 'move', move: '1-5' });
  assert.match((await b.type('error')).message, /Illegal/);
  a.send({ type: 'move', move: '27-23' });
  assert.match((await a.type('error')).message, /not your turn/);
  b.send({ type: 'offer_draw' });
  assert.match((await b.type('error')).message, /Art\. 15/);

  // moves are relayed to everybody with server clocks
  [a, b, sp].forEach((c) => c.drain());
  await sleep(1200);
  b.send({ type: 'move', move: '6-10' });
  for (const c of [a, b, sp]) {
    const m = await c.state((s) => s.notations.length === 1);
    assert.deepEqual(m.notations, ['6-10']);
    assert.equal(m.side_to_move, 'dark');
    assert.equal(m.last_move.to, 10);
    // light: 300000 - ~1.2 s + 3000 increment; dark untouched / now running
    assert.ok(m.clocks_ms.light > 300_000 && m.clocks_ms.light < 302_500, `light clock ${m.clocks_ms.light}`);
    assert.ok(m.clocks_ms.dark <= 300_000 && m.clocks_ms.dark > 299_000, `dark clock ${m.clocks_ms.dark}`);
    assert.ok(Math.abs(m.server_time_ms - Date.now()) < 5000, 'server_time_ms is wall clock');
  }
  a.send({ type: 'move', move: '27-23' });
  for (const c of [a, b, sp]) {
    const m = await c.state((s) => s.notations.length === 2);
    assert.deepEqual(m.notations, ['6-10', '27-23']);
    assert.equal(m.side_to_move, 'light');
  }

  b.send({ type: 'ping' });
  const pong = await b.type('pong');
  assert.ok(Math.abs(pong.server_time_ms - Date.now()) < 5000);

  // A (dark) resigns -> B (light) wins
  a.send({ type: 'resign' });
  for (const c of [a, b, sp]) {
    const m = await c.state((s) => s.status === 'finished');
    assert.equal(m.outcome.type, 'win');
    assert.equal(m.outcome.winner, 'light');
    assert.equal(m.outcome.reason, 'resignation');
    assert.equal(m.rating_changes, null, 'casual game: no rating changes');
    assert.deepEqual(m.legal_moves, []);
    assert.ok(m.pdn.includes('1. 6-10 27-23 1-0'), m.pdn);
  }
  b.send({ type: 'move', move: '10-14' });
  assert.match((await b.type('error')).message, /already over/);
  b.send({ type: 'sync' });
  assert.equal((await b.state()).status, 'finished');

  // archived: no longer listed as a room, present in /api/games and /api/games/:id/pdn
  await eventually(async () => !(await roomsList()).some((r) => r.id === id), 'finished room to leave the lobby list');
  const row = await eventually(async () => (await gamesList()).find((g) => g.id === id), 'game in /api/games');
  assert.equal(row.result, '1-0');
  assert.equal(row.reason, 'resignation');
  assert.equal(row.moves_count, 2);
  assert.equal(row.rated, false);
  assert.equal(row.light_user_id, B.user.id);
  assert.equal(row.dark_user_id, A.user.id);
  assert.equal(row.light_name, B.name);
  assert.equal(row.dark_name, A.name);
  assert.equal(row.time_control, '5+3');
  const pdn = await call('GET', `/api/games/${id}/pdn`);
  assert.equal(pdn.status, 200, pdn.text);
  assert.equal(pdn.json.summary.id, id);
  assert.ok(pdn.json.pdn.includes('1. 6-10 27-23 1-0'), pdn.json.pdn);
  assert.ok((await call('GET', '/api/lobby')).json.recent_games.some((g) => g.id === id), 'in lobby recent_games');

  // casual => ratings untouched; like makhos-server the win/loss counters still move
  const after = { a: await me(A.token), b: await me(B.token) };
  assert.equal(after.a.rating, before.a.rating);
  assert.equal(after.b.rating, before.b.rating);
  assert.equal(after.a.games_played, before.a.games_played + 1);
  assert.equal(after.b.games_played, before.b.games_played + 1);
  assert.equal(after.a.losses, before.a.losses + 1);
  assert.equal(after.b.wins, before.b.wins + 1);
  [a, b, sp].forEach((c) => c.close());
}

async function scenarioGuestGame() {
  // a guest asking for a rated room gets a casual one
  const created = await createRoom({ time_control: '5+3', private: true, rated: true, guest_name: 'Gus' });
  assert.equal(created.room.rated, false, 'guest cannot create a rated room (private)');
  const mm = await createRoom({ time_control: 'unlimited', mode: 'matchmake', private: false, rated: true, guest_name: 'Gus2' });
  assert.equal(mm.room.rated, false, 'guest cannot create a rated room (matchmaking)');
  const lbBefore = await leaderboard();

  const id = created.room.id;
  const { ca: g1, cb: g2, wa, wb } = await seatTwo(id, { label: 'G1', name: 'Gail' }, { label: 'G2', name: 'Gary' });
  assert.equal(wa.your_role, 'light');
  assert.equal(wa.your_name, 'Gail');
  assert.equal(wa.state.light.user_id, null);
  assert.equal(wb.your_role, 'dark');
  assert.equal(wb.state.status, 'active');
  assert.equal(wb.state.rated, false);
  g1.send({ type: 'move', move: '6-10' });
  await g2.state((s) => s.notations.length === 1);
  g2.send({ type: 'move', move: '27-23' });
  await g1.state((s) => s.notations.length === 2);
  g1.send({ type: 'resign' });
  const end = await g2.state((s) => s.status === 'finished');
  assert.equal(end.outcome.winner, 'dark');
  assert.equal(end.rating_changes, null);

  const row = await eventually(async () => (await gamesList()).find((g) => g.id === id), 'guest game archived');
  assert.equal(row.rated, false);
  assert.equal(row.light_user_id, null);
  assert.equal(row.dark_user_id, null);
  assert.equal(row.light_name, 'Gail');
  assert.equal(row.dark_name, 'Gary');
  assert.equal(row.result, '0-1');
  assert.equal((await call('GET', `/api/games/${id}/pdn`)).status, 200);
  assert.deepEqual(await leaderboard(), lbBefore, 'guest games change no ratings');
  [g1, g2].forEach((c) => c.close());
}

async function scenarioRatedPrivate() {
  const A = await makeUser('Ra');
  const B = await makeUser('Rb');
  let prev = { a: (await me(A.token)).rating, b: (await me(B.token)).rating };
  const a0 = await me(A.token);
  const b0 = await me(B.token);

  for (let g = 1; g <= 2; g++) {
    const created = await createRoom({ time_control: '5+3', private: true, rated: true, color: 'light' }, A.token);
    const id = created.room.id;
    assert.equal(created.room.rated, true);
    assert.equal(created.assigned_color, 'light');
    assert.equal(created.room.light.name, A.name);
    const a = await Client.open('A', id, { token: A.token });
    const wa = await a.type('welcome');
    assert.equal(wa.your_role, 'light');
    assert.equal(wa.your_name, A.name);
    const b = await Client.open('B', id, { token: B.token });
    assert.equal((await b.type('welcome')).your_role, 'dark');
    await a.state((s) => s.status === 'active');
    a.send({ type: 'move', move: '6-10' });
    await b.state((s) => s.notations.length === 1);
    b.send({ type: 'move', move: '27-23' });
    await a.state((s) => s.notations.length === 2);
    b.send({ type: 'resign' });
    const end = await a.state((s) => s.status === 'finished');
    assert.ok(end.rating_changes, 'rating_changes present');
    assert.equal(end.rating_changes.light_before, prev.a, `game ${g}: before == fresh D1 rating`);
    assert.equal(end.rating_changes.dark_before, prev.b);
    assert.ok(end.rating_changes.light_after > prev.a, 'winner gains');
    assert.ok(end.rating_changes.dark_after < prev.b, 'loser drops');
    assert.equal(end.light.rating, end.rating_changes.light_after);

    const lb = await leaderboard();
    const la = lb.find((p) => p.id === A.user.id);
    const lbB = lb.find((p) => p.id === B.user.id);
    assert.equal(la.rating, end.rating_changes.light_after);
    assert.equal(lbB.rating, end.rating_changes.dark_after);
    assert.equal(la.wins, a0.wins + g);
    assert.equal(lbB.losses, b0.losses + g);
    assert.equal(la.games_played, a0.games_played + g);
    assert.equal((await me(A.token)).rating, la.rating, '/api/auth/me matches leaderboard');
    assert.equal((await me(B.token)).rating, lbB.rating);
    const row = await eventually(async () => (await gamesList()).find((x) => x.id === id), 'rated game archived');
    assert.equal(row.rated, true);
    assert.equal(row.light_rating_before, prev.a);
    assert.equal(row.light_rating_after, la.rating);
    assert.equal(row.dark_rating_before, prev.b);
    assert.equal(row.dark_rating_after, lbB.rating);
    prev = { a: la.rating, b: lbB.rating };
    [a, b].forEach((c) => c.close());
  }
}

async function scenarioRatedGuestSpectates() {
  // A guest may never take a player seat of a rated room: they watch, and a signed-in user still
  // gets the free seat afterwards.
  const A = await makeUser('Rg');
  const B = await makeUser('Rh');
  const aBefore = await me(A.token);
  const bBefore = await me(B.token);
  const created = await createRoom({ time_control: '5+3', private: true, rated: true, color: 'light' }, A.token);
  const id = created.room.id;
  assert.equal(created.room.rated, true);
  const a = await Client.open('A', id, { token: A.token });
  await a.type('welcome');

  const g = await Client.open('G', id, { name: 'Randy' });
  const wg = await g.type('welcome');
  assert.equal(wg.your_role, 'spectator', 'guest cannot sit in a rated room');
  assert.equal(wg.state.dark, null, 'the dark seat stays free');
  assert.equal(wg.state.status, 'waiting');
  assert.equal(wg.state.spectators, 1);
  const g2 = await Client.open('G2', id, { name: 'Randy', role: 'player' });
  assert.equal((await g2.type('welcome')).your_role, 'spectator', 'asking for a seat does not help, with or without a name');
  g2.close();

  const b = await Client.open('B', id, { token: B.token });
  assert.equal((await b.type('welcome')).your_role, 'dark', 'a signed-in user takes the free seat');
  const started = await a.state((s) => s.status === 'active');
  assert.equal(started.dark.user_id, B.user.id);
  assert.equal(started.light.user_id, A.user.id);
  a.send({ type: 'move', move: '6-10' });
  await g.state((s) => s.notations.length === 1);
  g.send({ type: 'move', move: '27-23' });
  assert.match((await g.type('error')).message, /Spectators/, 'the guest cannot play');
  b.send({ type: 'resign' });
  const end = await g.state((s) => s.status === 'finished');
  assert.ok(end.rating_changes, 'the rated game between the two users is rated');
  await eventually(async () => (await gamesList()).find((x) => x.id === id), 'archived');
  assert.ok((await me(A.token)).rating > aBefore.rating, 'winner gained');
  assert.ok((await me(B.token)).rating < bBefore.rating, 'loser dropped');
  [a, b, g].forEach((c) => c.close());
}

async function scenarioConcurrentRatedGames() {
  // One user wins two rated games that end at the same moment: neither rating update may be lost.
  const A = await makeUser('Ca');
  const B = await makeUser('Cb');
  const C = await makeUser('Cc');
  const start = await me(A.token);
  async function seat(opponent) {
    const created = await createRoom({ time_control: '5+3', private: true, rated: true, color: 'light' }, A.token);
    const a = await Client.open('A', created.room.id, { token: A.token });
    await a.type('welcome');
    const o = await Client.open('O', created.room.id, { token: opponent.token });
    await o.type('welcome');
    await a.state((s) => s.status === 'active');
    return { id: created.room.id, a, o };
  }
  const g1 = await seat(B);
  const g2 = await seat(C);
  // Both opponents resign together (the DOs archive concurrently).
  g1.o.send({ type: 'resign' });
  g2.o.send({ type: 'resign' });
  const [e1, e2] = await Promise.all([
    g1.a.state((s) => s.status === 'finished'),
    g2.a.state((s) => s.status === 'finished'),
  ]);
  assert.ok(e1.rating_changes && e2.rating_changes, 'both games are rated');
  const [first, second] = e1.rating_changes.light_before === start.rating ? [e1, e2] : [e2, e1];
  assert.equal(first.rating_changes.light_before, start.rating);
  assert.equal(
    second.rating_changes.light_before,
    first.rating_changes.light_after,
    'the later game started from the earlier game\'s result: no lost update',
  );
  await eventually(async () => (await gamesList()).filter((g) => g.id === g1.id || g.id === g2.id).length === 2, 'both archived');
  const after = await me(A.token);
  assert.equal(after.rating, second.rating_changes.light_after);
  assert.equal(after.games_played, start.games_played + 2);
  assert.equal(after.wins, start.wins + 2);
  assert.equal((await me(B.token)).losses, 1);
  assert.equal((await me(C.token)).losses, 1);
  [g1.a, g1.o, g2.a, g2.o].forEach((c) => c.close());
}

async function scenarioLobbyListing() {
  // Pool nobody else uses: public 5+3 casual.
  const priv = await createRoom({ time_control: '5+3', private: true, rated: false, guest_name: 'Hidden' });
  const pub = await createRoom({ time_control: '5+3', mode: 'matchmake', private: false, rated: false, guest_name: 'Open1' });
  assert.equal(pub.matched, false);
  let rooms = await roomsList();
  assert.ok(rooms.some((r) => r.id === pub.room.id), 'public waiting room listed');
  assert.ok(!rooms.some((r) => r.id === priv.room.id), 'private room not listed');
  assert.ok(rooms.every((r) => r.private === false), 'only public rooms are ever listed');
  assert.ok(rooms.length <= 50, 'list is capped');
  assert.ok(!(await call('GET', '/api/lobby')).json.rooms.some((r) => r.id === priv.room.id));

  // The private room is still reachable by its link.
  const p1 = await Client.open('P1', priv.room.id, { name: 'Hidden' });
  assert.equal((await p1.type('welcome')).your_role, 'light');
  const p2 = await Client.open('P2', priv.room.id, { name: 'Friend' });
  assert.equal((await p2.type('welcome')).your_role, 'dark');
  await p1.state((s) => s.status === 'active');
  await sleep(500);
  assert.ok(!(await roomsList()).some((r) => r.id === priv.room.id), 'still unlisted while active');

  // An active public room stays listed (so it can be watched) until it finishes.
  const mm = await createRoom({ time_control: '5+3', mode: 'matchmake', private: false, rated: false, guest_name: 'Open2' });
  assert.equal(mm.room.id, pub.room.id);
  const a = await Client.open('A', pub.room.id, { name: 'Open1' });
  await a.type('welcome');
  const b = await Client.open('B', pub.room.id, { name: 'Open2' });
  await b.type('welcome');
  const active = await eventually(async () => (await roomsList()).find((r) => r.id === pub.room.id && r.status === 'active'), 'active public room listed');
  assert.equal(active.private, false);
  a.send({ type: 'resign' });
  await b.state((s) => s.status === 'finished');
  await eventually(async () => !(await roomsList()).some((r) => r.id === pub.room.id), 'finished room leaves the list');
  [p1, p2, a, b].forEach((c) => c.close());
}

async function scenarioWsInvalidToken() {
  const U = await makeUser('Wt');
  const room = await createRoom({ time_control: 'unlimited', private: true, rated: false });
  // unknown / forged token on a real room: 401, not a silent guest
  let r = await rawUpgrade(`/ws/room/${room.room.id}?token=${'f'.repeat(64)}`);
  assert.equal(r.status, 401, 'unresolvable token');
  assert.match(r.body, /"error"/);
  r = await rawUpgrade(`/ws/room/${room.room.id}`, { Authorization: `Bearer ${'e'.repeat(64)}` });
  assert.equal(r.status, 401, 'unresolvable Authorization token');
  // a token that stopped being valid (logout) is rejected the same way
  await call('POST', '/api/auth/logout', { token: U.token });
  r = await rawUpgrade(`/ws/room/${room.room.id}?token=${U.token}`);
  assert.equal(r.status, 401, 'logged-out token');
  // the rejected attempts did not seat anybody
  const guest = await Client.open('G', room.room.id, { name: 'Gina' });
  const w = await guest.type('welcome');
  assert.equal(w.your_role, 'light', 'the room is still empty');
  assert.equal(w.state.light.name, 'Gina');
  // no token at all remains a guest; a valid token still works
  const V = await makeUser('Wv');
  const v = await Client.open('V', room.room.id, { token: V.token });
  assert.equal((await v.type('welcome')).your_name, V.name);
  [guest, v].forEach((c) => c.close());
}

async function scenarioMalformedRoomIds() {
  // Only ids LobbyDO can generate (8 lowercase hex) reach a Durable Object; everything else is a
  // 404 from the Worker itself.
  for (const bad of ['abc', 'DEADBEEF', 'deadbeef0', 'deadbeeg', 'dead-eef', 'room_001', 'bad%20id', '..%2F..%2Fab', 'a'.repeat(65)]) {
    const r = await rawUpgrade(`/ws/room/${bad}?name=x`);
    assert.equal(r.status, 404, `${bad} -> ${r.status}`);
    assert.ok(r.body.includes('"error"'), r.body);
  }
  const u = await makeUser('Mr');
  const r = await rawUpgrade(`/ws/room/NOTVALID1?token=${u.token}`);
  assert.equal(r.status, 404, 'malformed id is 404 before any session lookup');
  // a well-formed but unknown id still reaches its (empty) Durable Object and is a 404 there
  assert.equal((await rawUpgrade('/ws/room/0123abcd')).status, 404);
}

async function scenarioMatchmakingGuests() {
  // guests: a fresh 3+2 / unrated pool (no other scenario uses it)
  const r1 = await createRoom({ time_control: '3+2', mode: 'matchmake', private: false, rated: false, guest_name: 'Mm1' });
  assert.equal(r1.matched, false);
  assert.equal(r1.assigned_color, 'light');
  const listed = (await roomsList()).find((r) => r.id === r1.room.id);
  assert.ok(listed && listed.light.name === 'Mm1' && !listed.dark, 'waiting room listed with the creator seated');
  const r2 = await createRoom({ time_control: '3+2', mode: 'matchmake', private: false, rated: false, guest_name: 'Mm2' });
  assert.equal(r2.matched, true);
  assert.equal(r2.room.id, r1.room.id);
  assert.equal(r2.assigned_color, 'dark');
  assert.equal(r2.room.dark.name, 'Mm2');
  const r3 = await createRoom({ time_control: '3+2', mode: 'matchmake', private: false, rated: false, guest_name: 'Mm3' });
  assert.notEqual(r3.room.id, r1.room.id, 'a full room is not joined by a third request');
  const a = await Client.open('Mm1', r1.room.id, { name: 'Mm1' });
  assert.equal((await a.type('welcome')).your_role, 'light');
  const b = await Client.open('Mm2', r1.room.id, { name: 'Mm2' });
  const wb = await b.type('welcome');
  assert.equal(wb.your_role, 'dark');
  assert.equal(wb.state.status, 'active');
  await eventually(async () => (await roomsList()).find((r) => r.id === r1.room.id)?.status === 'active', 'lobby sees Started');
  a.send({ type: 'resign' });
  await b.state((s) => s.status === 'finished');
  [a, b].forEach((c) => c.close());
}

async function scenarioMatchmakingRated() {
  const C = await makeUser('Mc');
  const D = await makeUser('Md');
  const c0 = await me(C.token);
  const d0 = await me(D.token);

  const u1 = await createRoom({ time_control: '12+5', mode: 'matchmake', private: false, rated: true }, C.token);
  assert.equal(u1.matched, false);
  assert.equal(u1.room.rated, true);
  const again = await createRoom({ time_control: '12+5', mode: 'matchmake', private: false, rated: true }, C.token);
  assert.equal(again.room.id, u1.room.id, 'never matched with oneself');
  assert.equal(again.matched, false);
  const casual = await createRoom({ time_control: '12+5', mode: 'matchmake', private: false, rated: false }, D.token);
  assert.notEqual(casual.room.id, u1.room.id, 'rated and casual pools are separate');
  assert.equal(casual.room.rated, false);
  const u2 = await createRoom({ time_control: '12+5', mode: 'matchmake', private: false, rated: true }, D.token);
  assert.equal(u2.room.id, u1.room.id, 'second rated request pairs with the first');
  assert.equal(u2.matched, true);
  assert.equal(u2.assigned_color, u1.assigned_color === 'light' ? 'dark' : 'light');
  assert.equal(u2.room.rated, true);

  const id = u1.room.id;
  const first = u1.assigned_color === 'light' ? C : D;
  const second = first === C ? D : C;
  const cf = await Client.open('first', id, { token: first.token });
  const wf = await cf.type('welcome');
  assert.equal(wf.your_role, u1.assigned_color);
  const cs = await Client.open('second', id, { token: second.token });
  const ws2 = await cs.type('welcome');
  assert.equal(ws2.your_role, u2.assigned_color);
  assert.equal(ws2.state.status, 'active');
  assert.equal(ws2.state.initial_ms, 12 * 60_000);

  const light = u1.assigned_color === 'light' ? cf : cs;
  const dark = light === cf ? cs : cf;
  const lightUser = light === cf ? first : second;
  const darkUser = lightUser === C ? D : C;
  light.send({ type: 'move', move: '6-10' });
  await dark.state((s) => s.notations.length === 1);
  dark.send({ type: 'move', move: '27-23' });
  await light.state((s) => s.notations.length === 2);
  dark.send({ type: 'resign' });
  const end = await light.state((s) => s.status === 'finished');
  assert.ok(end.rating_changes, 'rated matchmaking game reports rating changes');
  assert.equal(end.rating_changes.light_before, 1500);
  assert.ok(end.rating_changes.light_after > 1500 && end.rating_changes.dark_after < 1500);

  const lb = await eventually(async () => {
    const l = await leaderboard();
    const w = l.find((p) => p.id === lightUser.user.id);
    return w && w.games_played === 1 ? l : null;
  }, 'ratings to reach the leaderboard');
  const lw = lb.find((p) => p.id === lightUser.user.id);
  const ll = lb.find((p) => p.id === darkUser.user.id);
  assert.equal(lw.rating, end.rating_changes.light_after);
  assert.equal(ll.rating, end.rating_changes.dark_after);
  assert.equal(lw.wins, 1);
  assert.equal(ll.losses, 1);
  assert.equal((await me(lightUser.token)).rating, lw.rating, '/api/auth/me shows the new rating (winner)');
  assert.equal((await me(darkUser.token)).rating, ll.rating, '/api/auth/me shows the new rating (loser)');
  assert.equal((await call('GET', '/api/lobby', { token: darkUser.token })).json.user.rating, ll.rating, '/api/lobby user too');
  assert.ok(lw.rating !== (lightUser === C ? c0 : d0).rating && ll.rating !== (darkUser === C ? c0 : d0).rating);
  const row = await eventually(async () => (await gamesList()).find((g) => g.id === id), 'matched game archived');
  assert.equal(row.rated, true);
  assert.equal(row.time_control, '12+5');
  [cf, cs].forEach((c) => c.close());
}

async function scenarioUnknownRoom() {
  let r = await rawUpgrade('/ws/room/deadbeef?name=x');
  assert.equal(r.status, 404);
  assert.match(r.body, /not found/i);
  assert.ok(r.body.includes('"error"'), r.body);
  const u = await makeUser('Ur');
  r = await rawUpgrade(`/ws/room/deadbeef?token=${u.token}`);
  assert.equal(r.status, 404, 'unknown room is 404 for signed-in users too');
}

async function scenarioForgedHeader() {
  const A = await makeUser('Fa');
  const B = await makeUser('Fb');
  const forged = JSON.stringify({ ...A.user, username: 'Mallory' });

  // 1. a guest claiming to be A via the internal header
  const id = (await createRoom({ time_control: 'unlimited', private: true, rated: false })).room.id;
  const g = await Client.open('guest', id, { name: 'Eve', headers: { 'X-Limakhos-User': forged } });
  const wg = await g.type('welcome');
  assert.equal(wg.your_role, 'light');
  assert.equal(wg.your_name, 'Eve', 'forged header must not rename the guest');
  assert.equal(wg.state.light.user_id, null, 'forged header must not attach a user');
  assert.equal(wg.state.light.rating, null);

  // 2. B signed in properly but sends a header claiming A: B stays B
  const b = await Client.open('B', id, { token: B.token, headers: { 'x-limakhos-user': forged } });
  const wb = await b.type('welcome');
  assert.equal(wb.your_role, 'dark');
  assert.equal(wb.your_name, B.name);
  assert.equal(wb.state.dark.user_id, B.user.id);
  [g, b].forEach((c) => c.close());

  // 3. a guest forging A's header cannot take the seat reserved for A
  const reserved = await createRoom({ time_control: 'unlimited', private: true, rated: false, color: 'light' }, A.token);
  const g2 = await Client.open('guest2', reserved.room.id, { name: 'Eve2', headers: { 'X-Limakhos-User': forged } });
  const w2 = await g2.type('welcome');
  assert.notEqual(w2.your_role, 'light', 'reserved light seat stays free for its owner');
  const a = await Client.open('A', reserved.room.id, { token: A.token });
  assert.equal((await a.type('welcome')).your_role, 'light', 'the real owner gets the reserved seat');
  [g2, a].forEach((c) => c.close());
}

async function scenarioSeatReclaim() {
  // guest: by name
  const id = (await createRoom({ time_control: 'unlimited', private: true })).room.id;
  const a = await Client.open('A', id, { name: 'Anna' });
  assert.equal((await a.type('welcome')).your_role, 'light');
  const b = await Client.open('B', id, { name: 'Ben' });
  assert.equal((await b.type('welcome')).your_role, 'dark');
  await a.state((s) => s.status === 'active');
  a.close();
  const away = await b.state((s) => s.light.connected === false);
  assert.equal(away.status, 'active');
  const x = await Client.open('X', id, { name: 'Stranger' });
  assert.equal((await x.type('welcome')).your_role, 'spectator', 'a stranger cannot take the seat');
  const a2 = await Client.open('A2', id, { name: 'Anna' });
  const w = await a2.type('welcome');
  assert.equal(w.your_role, 'light');
  assert.equal(w.state.light.connected, true);
  await b.state((s) => s.light.connected === true);
  a2.send({ type: 'move', move: '6-10' });
  assert.deepEqual((await b.state((s) => s.notations.length === 1)).notations, ['6-10']);
  [a2, b, x].forEach((c) => c.close());

  // signed-in user: by account, whatever display name the client sends
  const U = await makeUser('Sr');
  const V = await makeUser('Ss');
  const rid = (await createRoom({ time_control: 'unlimited', private: true, rated: false, color: 'light' }, U.token)).room.id;
  const u1 = await Client.open('U1', rid, { token: U.token });
  assert.equal((await u1.type('welcome')).your_role, 'light');
  const v = await Client.open('V', rid, { token: V.token });
  assert.equal((await v.type('welcome')).your_role, 'dark');
  await u1.state((s) => s.status === 'active');
  u1.send({ type: 'move', move: '6-10' });
  await v.state((s) => s.notations.length === 1);
  u1.close();
  await v.state((s) => s.light.connected === false);
  const u2 = await Client.open('U2', rid, { token: U.token, name: 'SomeOtherName' });
  const wu = await u2.type('welcome');
  assert.equal(wu.your_role, 'light');
  assert.equal(wu.your_name, U.name);
  assert.deepEqual(wu.state.notations, ['6-10'], 'reconnect gets the full synced state');
  await v.state((s) => s.light.connected === true);
  [u2, v].forEach((c) => c.close());
}

async function scenarioEviction() {
  const id = (await createRoom({ time_control: 'unlimited', private: true })).room.id;
  const a = await Client.open('E1', id, { name: 'E1' });
  await a.type('welcome');
  const b = await Client.open('E2', id, { name: 'E2' });
  await b.type('welcome');
  await a.state((s) => s.status === 'active');
  a.send({ type: 'move', move: '6-10' });
  await b.state((s) => s.notations.length === 1);
  b.send({ type: 'move', move: '27-23' });
  await a.state((s) => s.notations.length === 2);
  await sleep(IDLE_MS); // hibernating sockets: the DO instance may be evicted meanwhile
  a.send({ type: 'move', move: '10-14' });
  const m = await b.state((s) => s.notations.length === 3);
  assert.deepEqual(m.notations, ['6-10', '27-23', '10-14']);
  assert.equal(m.light.connected && m.dark.connected, true);
  a.close();
  b.close();
  await sleep(500);
  const a2 = await Client.open('E1b', id, { name: 'E1' });
  const w = await a2.type('welcome');
  assert.equal(w.your_role, 'light');
  assert.deepEqual(w.state.notations, ['6-10', '27-23', '10-14'], 'full rebuild from DO storage');
  a2.close();
}

// ---- slow: blitz 3+2 is the shortest timed control, so flag scenarios need > 180 s -------------

const FLAG_WAIT_MS = 182_000;

async function seatBlitz(tag, { rated = false, tokens = null } = {}) {
  const created = await createRoom(
    { time_control: '3+2', private: true, rated, ...(tokens ? { color: 'light' } : {}) },
    tokens?.light.token,
  );
  const id = created.room.id;
  const l = await Client.open(`${tag}-L`, id, tokens ? { token: tokens.light.token } : { name: `${tag}L` });
  await l.type('welcome');
  const d = await Client.open(`${tag}-D`, id, tokens ? { token: tokens.dark.token } : { name: `${tag}D` });
  await d.type('welcome');
  await l.state((s) => s.status === 'active');
  return { id, l, d };
}

async function slowScenarios() {
  await Promise.all([
    scenarioParallel('flag: a move after flag time is rejected and the game ends on time', async () => {
      const { id, l, d } = await seatBlitz('F1');
      await sleep(FLAG_WAIT_MS);
      l.send({ type: 'move', move: '6-10' });
      assert.match((await l.type('error')).message, /ended on time/);
      const m = await d.state((s) => s.status === 'finished');
      assert.equal(m.outcome.winner, 'dark');
      assert.equal(m.outcome.reason, 'timeout');
      assert.equal(m.clocks_ms.light, 0);
      assert.deepEqual(m.notations, []);
      const row = await eventually(async () => (await gamesList()).find((g) => g.id === id), 'timeout game archived');
      assert.equal(row.reason, 'timeout');
      assert.equal(row.result, '0-1');
      [l, d].forEach((c) => c.close());
    }),
    scenarioParallel('flag: sync after flag time ends the game on time (broadcast to both)', async () => {
      const { l, d } = await seatBlitz('F2');
      await sleep(FLAG_WAIT_MS);
      d.send({ type: 'sync' });
      for (const c of [l, d]) {
        const m = await c.state((s) => s.status === 'finished');
        assert.equal(m.outcome.reason, 'timeout');
        assert.equal(m.outcome.winner, 'dark');
      }
      [l, d].forEach((c) => c.close());
    }),
    scenarioParallel('flag: alarm flags the side to move when a player seat has no connection', async () => {
      const { l, d } = await seatBlitz('F3');
      l.send({ type: 'move', move: '6-10' });
      await d.state((s) => s.notations.length === 1);
      d.close(); // dark (side to move) leaves: alarm at dark's flag time
      await l.state((s) => s.dark.connected === false);
      const t0 = Date.now();
      const m = await l.state((s) => s.status === 'finished', FLAG_WAIT_MS + 15_000);
      assert.equal(m.outcome.winner, 'light');
      assert.equal(m.outcome.reason, 'timeout');
      const waited = Date.now() - t0;
      assert.ok(waited > 120_000, `alarm fired after ${waited} ms`);
      l.close();
    }),
    scenarioParallel('flag: rated game lost on time updates both ratings', async () => {
      const A = await makeUser('Fl');
      const B = await makeUser('Fd');
      const { id, l, d } = await seatBlitz('F4', { rated: true, tokens: { light: A, dark: B } });
      await sleep(FLAG_WAIT_MS);
      d.send({ type: 'sync' });
      const end = await l.state((s) => s.status === 'finished');
      assert.equal(end.outcome.reason, 'timeout');
      assert.equal(end.outcome.winner, 'dark'); // light never moved
      assert.ok(end.rating_changes, 'rating_changes after a flag');
      assert.ok(end.rating_changes.dark_after > 1500 && end.rating_changes.light_after < 1500);
      const lb = await leaderboard();
      assert.equal(lb.find((p) => p.id === A.user.id).rating, end.rating_changes.light_after);
      assert.equal(lb.find((p) => p.id === B.user.id).rating, end.rating_changes.dark_after);
      const row = await eventually(async () => (await gamesList()).find((g) => g.id === id), 'archived');
      assert.equal(row.reason, 'timeout');
      assert.equal(row.rated, true);
      [l, d].forEach((c) => c.close());
    }),
  ]);
}

// ---------------------------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------------------------

async function main() {
  const t0 = Date.now();
  if (!existsSync(wranglerJs)) throw new Error('wrangler not installed: run `npm ci` in crates/makhos-worker');
  if (typeof WebSocket === 'undefined') throw new Error('Node >= 22 is required (global WebSocket)');

  tmpRoot = mkdtempSync(join(tmpdir(), 'limakhos-it-'));
  const persistDir = join(tmpRoot, 'state');
  mkdirSync(persistDir, { recursive: true });
  ensureWebDist();
  applyMigrations(persistDir);
  BASE = await startWrangler(persistDir);
  console.log(`[setup] ready after ${((Date.now() - t0) / 1000).toFixed(0)} s, running scenarios against ${BASE}${SLOW ? ' (including slow flag scenarios)' : ''}\n`);

  const tests = Date.now();
  const slow = SLOW ? slowScenarios() : Promise.resolve(); // flag scenarios wait ~3 min: run alongside the rest
  await scenario('auth: sign-in, sessions, rejected credentials, list endpoints, CORS, route guards', scenarioAuth);
  await scenario('lobby: /api/lobby shape with and without token', scenarioLobbyShape);
  await scenario('private game: relay, clocks, spectator, resign, archive, PDN', scenarioPrivateGame);
  await scenario('guest vs guest: unrated, guests cannot create rated rooms', scenarioGuestGame);
  await scenario('rated private game: ratings from fresh D1 values, two games in a row', scenarioRatedPrivate);
  await scenario('rated room: a guest can only spectate, a signed-in user takes the seat', scenarioRatedGuestSpectates);
  await scenario('concurrent rated games of one user: no rating update is lost', scenarioConcurrentRatedGames);
  await scenario('lobby list: private rooms hidden, active public rooms listed', scenarioLobbyListing);
  await scenario('websocket: an unresolvable token is a 401, not a guest', scenarioWsInvalidToken);
  await scenario('websocket: malformed room ids are 404 at the Worker', scenarioMalformedRoomIds);
  await scenario('matchmaking: guests pair into one room', scenarioMatchmakingGuests);
  await scenario('matchmaking: signed-in users pair (rated) and ratings move', scenarioMatchmakingRated);
  await scenario('unknown room websocket is a 404', scenarioUnknownRoom);
  await scenario('forged X-Limakhos-User header is ignored', scenarioForgedHeader);
  await scenario('seat reclaim after reconnect (guest by name, user by account)', scenarioSeatReclaim);
  await scenario('DO eviction: state is rebuilt from storage', scenarioEviction);
  await slow;
  const testMs = Date.now() - tests;

  const failed = results.filter((r) => !r.ok);
  console.log('\n' + '='.repeat(72));
  for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name} (${(r.ms / 1000).toFixed(1)} s)`);
  console.log('-'.repeat(72));
  console.log(
    `${results.length - failed.length}/${results.length} scenarios passed, ${failed.length} failed` +
      ` (auth soft checks: ${soft.passed} passed, ${soft.failed} failed)`,
  );
  console.log(`scenario time ${(testMs / 1000).toFixed(0)} s, total ${((Date.now() - t0) / 1000).toFixed(0)} s${SLOW ? '' : ' (slow flag scenarios skipped: pass --slow)'}`);
  if (failed.length && wrangler) console.log(`\n--- wrangler log tail ---\n${logTail(40)}`);
  return failed.length === 0 && results.length > 0;
}

for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    cleanupSync();
    process.exit(130);
  });
}
process.on('exit', cleanupSync);

let ok = false;
try {
  ok = await main();
} catch (e) {
  console.error(`\nintegration run aborted: ${e.stack ?? e}`);
}
await stopWrangler();
await removeTempDirs();
cleanedUp = true;
process.exit(ok ? 0 : 1);

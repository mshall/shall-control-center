// V6.4 Recovery / V6.5 queue recovery — COMBINED real-restart recovery.
//
// Default run: only the cheap static seam assertions below execute; the
// combined E2E is opt-in (it spawns real child processes and opens loopback
// ports). Run it explicitly:
//
//   SHALL_V64_RESTART_RECOVERY_E2E=1 \
//   SHALL_V64_RESTART_RECOVERY_EVIDENCE=reports/evidence/v64-restart-recovery-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-restart-recovery.test.js
//
// What the opt-in E2E does (all inside an isolated temp root, never the owner
// profile, never the real Keychain, never a vendor network):
//   * boots a REAL child process (node --input-type=module -e, cwd
//     apps/local-runtime) that imports the real createApp + @hono/node-server,
//     listens on a loopback port, and uses a temp dataDir/SQLite file, temp
//     HOME and temp env. Auth is the gated loopback IdP; connections are the
//     gated loopback PKCE provider; the vault is an injected in-memory store;
//     the model worker is a deterministic fake recorded in a claims JSONL.
//   * seeds: workspace/project, two Goals (one will be paused), prompts
//     (queued, a HOLDing running prompt, an active-goal prompt, a paused-goal
//     prompt, sendNowNext marker, cancelled + tombstoned rows), loopback PKCE
//     connection metadata, two first-party auth sessions (one locked), active
//     project settings.
//   * graceful SIGTERM restart → verifies the same DB rows/migrations, same
//     sessions (live + durably locked), hydrated connection metadata marked
//     "Reconnect required" because the injected vault is empty in the new
//     process, and that a reconnect reuses the stable conn_… id.
//   * then holds a real running prompt (unexpired lease), sets a persisted
//     sendNowNext marker, pauses Goal G1 so its queued prompt is held, creates
//     cancelled/tombstoned prompts, and SIGKILLs the temp child.
//   * waits for the dead child's lease to expire (no heartbeats arrive), boots a
//     third child on the same dataDir and verifies: startup migrations are
//     idempotent; the dead running lease is requeued (attempts 2); the
//     sendNowNext prompt is claimed BEFORE higher-priority normal work; the
//     active-goal prompt runs; the paused-goal prompt stays waiting and is
//     never handed to the model worker; explicit Goal resume releases it and it
//     completes; cancelled/tombstoned rows never resurrect; the persisted queue
//     command ledger replays idempotently; session + connection metadata
//     survive the crash; no row duplicated or lost; temp root/children are gone.
//
// No secret value (access/refresh token, session cookie, OAuth state/nonce/
// binding) is written to the evidence JSON or asserted into the repo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUNTIME_ROOT = resolve(HERE, '..');

const RUN = process.env.SHALL_V64_RESTART_RECOVERY_E2E === '1';
const SKIP = RUN ? false : 'opt-in restart-recovery E2E: set SHALL_V64_RESTART_RECOVERY_E2E=1';
const EVIDENCE_ENV = process.env.SHALL_V64_RESTART_RECOVERY_EVIDENCE || '';

const AUTH_CLIENT_ID = '1234567890-w64restart.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'v64-restart-recovery-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43164/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const PROVIDER_ID = 'fixture-restart';
const BINDING_COOKIE = 'shall_plugin_connection_binding';
const ACCESS_TOKEN_PREFIX = 'fixture-v64restart-access-token-';
const REFRESH_TOKEN_PREFIX = 'fixture-v64restart-refresh-token-';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-v64-restart-owner',
  email: 'v64.restart.owner@example.invalid',
  email_verified: true,
  name: 'V64 Restart Owner',
});

const sleep = (ms) => new Promise((resolveDone) => setTimeout(resolveDone, ms));

async function waitFor(check, { timeoutMs = 8000, intervalMs = 20, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ---------------------------------------------------------------------------
// Static seam test (always runs)
// ---------------------------------------------------------------------------

test('V6.4/V6.5 restart recovery seams (static): isolated data dir env, server port env, scheduler start recovery + durable sendNowNext', () => {
  const brand = readFileSync(join(RUNTIME_ROOT, 'src/brand.js'), 'utf8');
  assert.match(brand, /env\.SHALL_DATA_DIR/, 'DATA_DIR must honour SHALL_DATA_DIR for isolated temp data');
  const server = readFileSync(join(RUNTIME_ROOT, 'src/server.js'), 'utf8');
  assert.match(server, /createApp\(\)/, 'server.js boots the same createApp used by the seam test');
  assert.match(server, /process\.env\.PORT/, 'server.js accepts PORT (the seam uses a temp port)');
  assert.match(server, /process\.env\.SHALL_HOST/, 'server.js host is env-controlled (loopback default)');
  assert.match(server, /process\.on\('SIGTERM'/, 'server.js has graceful SIGTERM shutdown');
  assert.match(server, /scheduler\.stop\(\{ timeoutMs: 5_000 \}\)/, 'server.js stops the scheduler on shutdown');
  const appCode = readFileSync(join(RUNTIME_ROOT, 'src/app.js'), 'utf8');
  assert.match(appCode, /if \(autoStartScheduler\) \{\s*scheduler\.start\(\);/, 'createApp auto-starts the durable scheduler');
  assert.match(appCode, /sendNowNext/, 'app persists/consumes the durable send-now-next marker');
  assert.match(appCode, /goalHold/, 'app persists the paused-goal hold marker');
  const scheduler = readFileSync(join(REPO_ROOT, 'packages/shall-execute/src/scheduler.js'), 'utf8');
  assert.match(scheduler, /start\(\) \{[\s\S]*?this\.recoverExpired\(\);/, 'scheduler.start() recovers expired running leases');
  assert.match(scheduler, /json_remove\(metadata_json, '\$\.sendNowNext'\)/, 'the sendNowNext marker is cleared atomically at claim');
  const store = readFileSync(join(REPO_ROOT, 'packages/shall-plugins/src/connection-store.js'), 'utf8');
  assert.match(store, /CONNECTION_STORE_FILENAME = 'plugin-connections\.json'/, 'provider metadata file name is the documented one');
  const migrations = readdirSync(join(REPO_ROOT, 'packages/shall-store/migrations')).filter((name) => name.endsWith('.sql'));
  assert.ok(migrations.some((name) => name.startsWith('0062_')), 'migration 0062 present');
  assert.ok(migrations.some((name) => name.startsWith('0063_')), 'migration 0063 present');
  const sessionsMigration = readFileSync(
    join(REPO_ROOT, 'packages/shall-store/migrations', migrations.find((name) => name.startsWith('0062_'))),
    'utf8',
  );
  assert.match(sessionsMigration, /shall_account_sessions/, 'the session table is a migration-owned durable row');
  assert.equal(RUN, process.env.SHALL_V64_RESTART_RECOVERY_E2E === '1', 'the opt-in E2E is controlled only by its explicit env flag');
});

// ---------------------------------------------------------------------------
// The child runtime script (executed with `node --input-type=module -e`)
// ---------------------------------------------------------------------------
// It is a real OS process using the real createApp and @hono/node-server on a
// loopback port, with a temp dataDir/SQLite file. `cwd` is apps/local-runtime
// so node resolves ./src/app.js and @hono/node-server against this worktree.
// The fake worker + injected loopback vault are the only substitutions (the
// model worker must never make a real model call from a recovery test).

const CHILD_SCRIPT = [
  "import { readFileSync, appendFileSync } from 'node:fs';",
  "const cfg = JSON.parse(readFileSync(process.env.SHALL_RESTART_CHILD_CONFIG, 'utf8'));",
  "const { createApp } = await import('./src/app.js');",
  "const { serve } = await import('@hono/node-server');",
  "const { AccountMigrationService } = await import(cfg.accountMigrationUrl);",
  "const { createCredentialVault, createMemoryCredentialStore } = await import(cfg.secureStoreUrl);",
  "const claimsFile = cfg.claimsFile;",
  "const recordClaim = (event) => appendFileSync(claimsFile, JSON.stringify(event) + '\\n');",
  "const vaultStore = createMemoryCredentialStore();",
  "const worker = async (run, ctx) => {",
  "  recordClaim({ event: 'claim', pid: process.pid, runId: run.id, attempts: run.attempts, text: String(run.prompt_text).slice(0, 80), at: new Date().toISOString() });",
  "  const hold = run.attempts === 1 && String(run.prompt_text).startsWith('A-HOLD:');",
  "  if (hold) {",
  "    await new Promise((resolveHold) => {",
  "      const timer = setTimeout(resolveHold, 120000);",
  "      timer.unref?.();",
  "      if (ctx.signal?.aborted) return resolveHold();",
  "      ctx.signal?.addEventListener('abort', resolveHold, { once: true });",
  "    });",
  "    return { status: 'cancelled', error: 'simulated crash hold ended' };",
  "  }",
  "  await new Promise((resolveWork) => setTimeout(resolveWork, 5));",
  "  recordClaim({ event: 'complete', pid: process.pid, runId: run.id, attempts: run.attempts, at: new Date().toISOString() });",
  "  return { status: 'completed', output: 'v64-restart-recovery synthetic completion' };",
  "};",
  "const runtime = createApp({",
  "  dbPath: cfg.dbPath,",
  "  dataDir: cfg.dataDir,",
  "  autoStartScheduler: true,",
  "  authTestIdp: cfg.authTestIdp,",
  "  pluginConnectionTestProvider: cfg.provider,",
  "  pluginConnectionVaultFactory: () => createCredentialVault({ store: vaultStore }),",
  "  scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 15, leaseMs: cfg.leaseMs, heartbeatMs: 200, monitorMs: 20, worker },",
  "  pluginHealthTimeoutMs: 50,",
  "  pluginHealthCacheTtlMs: 0,",
  "  proactiveScanIntervalMs: 0,",
  "});",
  "const ownerUserId = runtime.bootstrap.owner.id;",
  "const existingIdentity = runtime.db.prepare('SELECT id FROM shall_account_identities WHERE issuer = ? AND subject = ?').get(cfg.identity.issuer, cfg.identity.subject);",
  "if (!existingIdentity) {",
  "  const svc = new AccountMigrationService(runtime.db, {",
  "    verifyIdentity: async (_confirmation, claim) => ({ verified: true, issuer: claim.issuer, subject: claim.subject, verifiedAt: new Date().toISOString(), method: 'v64-restart-recovery-test-verified' }),",
  "  });",
  "  const proof = svc.issueOwnerProof({ ownerUserId, ttlMs: 60000 });",
  "  const claim = svc.prepareLink({ ownerUserId, issuer: cfg.identity.issuer, subject: cfg.identity.subject, idempotencyKey: cfg.identity.idempotencyKey });",
  "  await svc.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'v64-restart-recovery-test-verified' } });",
  "}",
  "const server = serve({ fetch: runtime.app.fetch, port: cfg.port, hostname: '127.0.0.1' }, (info) => {",
  "  process.stdout.write('V64_RESTART_READY ' + info.port + ' ' + process.pid + '\\n');",
  "});",
  "server.on('error', (error) => { process.stderr.write('V64_RESTART_SERVER_ERROR ' + (error && error.code) + ' ' + (error && error.message) + '\\n'); process.exit(3); });",
  "let closing = false;",
  "const shutdown = async () => {",
  "  if (closing) return;",
  "  closing = true;",
  "  try { await runtime.scheduler.stop({ timeoutMs: 2000 }); } catch {}",
  "  try { server.closeAllConnections?.(); } catch {}",
  "  let done = false;",
  "  const finish = () => { if (done) return; done = true; try { runtime.db.close(); } catch {} process.exit(0); };",
  "  try { server.close(finish); } catch { finish(); }",
  "  setTimeout(finish, 2000).unref();",
  "};",
  "process.on('SIGTERM', shutdown);",
  "process.on('SIGINT', shutdown);",
  "process.on('uncaughtException', (error) => { process.stderr.write('V64_RESTART_UNCAUGHT ' + ((error && error.stack) || error) + '\\n'); process.exit(4); });",
  "process.on('unhandledRejection', (error) => { process.stderr.write('V64_RESTART_UNHANDLED ' + ((error && error.stack) || error) + '\\n'); process.exit(4); });",
].join('\n');

// ---------------------------------------------------------------------------
// Parent-side fixtures: loopback IdP + loopback OAuth provider
// ---------------------------------------------------------------------------

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID,
      redirectUri: AUTH_REDIRECT_URI,
      clientSecret: AUTH_CLIENT_SECRET,
      users: [OWNER_USER],
      issuer: AUTH_ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function readRequestBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolveBody(data));
    req.on('error', rejectBody);
  });
}

async function startOAuthProvider() {
  const state = {
    authorizeRequests: [], tokenRequests: [], codes: new Map(), tokens: new Map(),
    issued: [], counter: 0, nextSubject: null,
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/authorize') {
      const query = Object.fromEntries(url.searchParams);
      state.authorizeRequests.push(query);
      const redirectUri = query.redirect_uri;
      let location;
      if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !query.code_challenge
        || query.code_challenge.length !== 43) {
        location = `${redirectUri}?error=invalid_request&state=${encodeURIComponent(query.state ?? '')}`;
      } else {
        state.counter += 1;
        const code = `fixture-v64restart-code-${state.counter}`;
        state.codes.set(code, {
          challenge: query.code_challenge, redirectUri, scope: query.scope ?? '',
          clientId: query.client_id ?? '', subject: state.nextSubject ?? `fixture-v64restart-subject-${state.counter}`,
        });
        location = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(query.state ?? '')}&scope=${encodeURIComponent(query.scope ?? '')}`;
      }
      res.writeHead(302, { location }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const body = new URLSearchParams(await readRequestBody(req));
      state.tokenRequests.push({
        grantType: body.get('grant_type'), code: body.get('code'),
        redirectUri: body.get('redirect_uri'), clientId: body.get('client_id'),
        hasVerifier: typeof body.get('code_verifier') === 'string' && body.get('code_verifier').length > 0,
      });
      const pending = state.codes.get(body.get('code'));
      const verifier = body.get('code_verifier') ?? '';
      const matches = Boolean(pending)
        && createHash('sha256').update(verifier).digest('base64url') === pending.challenge;
      if (!pending || body.get('grant_type') !== 'authorization_code'
        || body.get('redirect_uri') !== pending.redirectUri
        || body.get('client_id') !== pending.clientId || !matches) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      state.codes.delete(body.get('code'));
      state.counter += 1;
      const accessToken = `${ACCESS_TOKEN_PREFIX}${state.counter}`;
      const refreshToken = `${REFRESH_TOKEN_PREFIX}${state.counter}`;
      state.tokens.set(accessToken, { sub: pending.subject });
      state.issued.push({ subject: pending.subject, accessToken, refreshToken });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        token_type: 'Bearer', access_token: accessToken, refresh_token: refreshToken,
        expires_in: 3600, scope: pending.scope,
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/userinfo') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const info = state.tokens.get(token);
      if (!info) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        sub: info.sub,
        preferred_username: `fixture-user-${info.sub}`,
        email: `${info.sub}@example.invalid`,
        name: `Fixture ${info.sub}`,
      }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  return {
    origin: `http://127.0.0.1:${port}`,
    state,
    close: () => new Promise((resolveClose) => {
      try { server.closeAllConnections?.(); } catch { /* nothing open */ }
      server.close(() => resolveClose());
    }),
  };
}

// ---------------------------------------------------------------------------
// Parent-side HTTP / child / DB helpers
// ---------------------------------------------------------------------------

async function httpJson(port, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, redirect: 'manual', headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* HTML or plain text */ }
  return { status: res.status, json, text, headers: res.headers };
}

function setCookieFrom(res, name) {
  const lines = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const line of lines) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0 || pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean) };
  }
  return null;
}

async function signIn(port) {
  const start = await httpJson(port, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${start.text}`);
  const binding = setCookieFrom(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set the loopback binding cookie');
  const idpUrl = new URL(start.json.authorizationUrl);
  const idpResponse = await fetch(idpUrl, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `loopback test IdP authorize status ${idpResponse.status}`);
  const callback = new URL(idpResponse.headers.get('location'));
  const callbackResponse = await httpJson(port, 'GET', `${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${callbackResponse.text}`);
  const session = setCookieFrom(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set the first-party session cookie');
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function connectProvider(port, cookie) {
  const begin = await httpJson(port, 'POST', `/api/v1/plugins/connections/${PROVIDER_ID}/begin`, {
    cookie,
    body: { returnTarget: { windowId: 'v64-restart-window', route: '/v3' } },
  });
  assert.equal(begin.status, 200, `connection begin failed: ${begin.text}`);
  const binding = setCookieFrom(begin, BINDING_COOKIE);
  assert.ok(binding, 'connection begin sets the narrow binding cookie');
  const authUrl = new URL(begin.json.authorizationUrl);
  const providerResponse = await fetch(authUrl, { redirect: 'manual' });
  assert.equal(providerResponse.status, 302, 'loopback PKCE provider must authorize');
  const callback = new URL(providerResponse.headers.get('location'));
  const completed = await httpJson(port, 'GET', `${callback.pathname}${callback.search}`, {
    cookie: `${cookie}; ${BINDING_COOKIE}=${binding.value}`,
  });
  assert.equal(completed.status, 200, `connection callback failed: ${completed.text}`);
  return { begin, completed, state: authUrl.searchParams.get('state'), bindingValue: binding.value };
}

async function getFreePort() {
  return await new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolvePort(port));
    });
  });
}

function listAllFiles(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    let st;
    try { st = statSync(path); } catch { continue; }
    if (st.isDirectory()) out.push(...listAllFiles(path));
    else if (st.isFile()) out.push(path);
  }
  return out;
}

function allFileBytes(root) {
  return listAllFiles(root)
    .map((path) => { try { return readFileSync(path).toString('latin1'); } catch { return ''; } })
    .join('\n');
}

function snapshot(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
      .map((row) => row.name);
    const counts = {};
    for (const table of [
      'workspaces', 'projects', 'prompt_runs', 'goals', 'goal_revisions', 'goal_attachments',
      'goal_dependencies', 'workforce_settings', 'users', 'organizations', 'shall_accounts',
      'shall_account_identities', 'shall_account_sessions',
    ]) {
      if (tables.includes(table)) {
        counts[table] = Number(db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c);
      }
    }
    return {
      tableCount: tables.length,
      migrations: db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version),
      counts,
      promptIds: db.prepare('SELECT id FROM prompt_runs ORDER BY id').all().map((row) => row.id),
      goalIds: db.prepare('SELECT id FROM goals ORDER BY id').all().map((row) => row.id),
      promptDuplicates: db.prepare('SELECT COUNT(*) AS total, COUNT(DISTINCT id) AS distinctIds FROM prompt_runs').get(),
      sessionRows: db.prepare('SELECT id, revoked_reason FROM shall_account_sessions ORDER BY id').all()
        .map((row) => ({ id: row.id, revokedReason: row.revoked_reason ?? null })),
    };
  } finally {
    db.close();
  }
}

function readDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    return fn(db);
  } finally {
    db.close();
  }
}

function promptRow(dbPath, id) {
  return readDb(dbPath, (db) => {
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
    return row ? { ...row } : null;
  });
}

function promptRows(dbPath) {
  return readDb(dbPath, (db) => db.prepare('SELECT * FROM prompt_runs ORDER BY rowid').all().map((row) => ({ ...row })));
}

function metadataOf(row) {
  try { return JSON.parse(row?.metadata_json ?? '{}'); } catch { return {}; }
}

function claimLabel(text) {
  return String(text ?? '').split(':')[0];
}

function readClaims(claimsFile) {
  const raw = existsSync(claimsFile) ? readFileSync(claimsFile, 'utf8') : '';
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* a killed append never affects this fixture */ }
  }
  return out;
}

function childEnvironment(root, configPath) {
  const env = { ...process.env };
  for (const key of [
    'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_STATE_DIR', 'SHALL_PLUGIN_CONNECTION_FLOWS',
    'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS', 'SHALL_AUTH_COOKIE_SECURE', 'SHALL_OWNER_EMAIL', 'SHALL_OWNER_NAME',
    'SHALL_PROMPT_CONCURRENCY', 'SHALL_PROJECT_CONCURRENCY', 'SHALL_PROMPT_POLL_MS', 'SHALL_AUTH_TEST_IDP',
    'SHALL_AUTH_TEST_DATA', 'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
    'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER', 'SHALL_PLUGIN_CONNECTION_TEST_DATA', 'SHALL_KEYCHAIN_CHANNEL',
  ]) delete env[key];
  env.HOME = join(root, 'home');
  env.TMPDIR = join(root, 'tmp');
  env.SHALL_DATA_DIR = join(root, 'env-data');
  env.SHALL_BACKUP_DIR = join(root, 'backups');
  env.SHALL_PROACTIVE_SCAN_MS = '0';
  env.SHALL_COCKPIT_AUTOSTART = '0';
  env.NODE_ENV = 'test';
  env.SHALL_AUTH_TEST_IDP = '1';
  env.SHALL_AUTH_TEST_DATA = '1';
  env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
  env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
  env.SHALL_GOOGLE_REDIRECT_URI = AUTH_REDIRECT_URI;
  env.SHALL_PLUGIN_CONNECTION_TEST_PROVIDER = '1';
  env.SHALL_PLUGIN_CONNECTION_TEST_DATA = '1';
  env.SHALL_KEYCHAIN_CHANNEL = 'shall-control-center-dev';
  env.SHALL_RESTART_CHILD_CONFIG = configPath;
  return env;
}

// ---------------------------------------------------------------------------
// Opt-in combined real-restart recovery E2E
// ---------------------------------------------------------------------------

test('V6.4/V6.5 restart recovery E2E: real child processes, temp DB/dataDir — graceful restart then SIGKILL lease recovery, sendNowNext order, paused-goal hold + resume, provider/auth persistence', { skip: SKIP, timeout: 180_000 }, async () => {
  const prefix = 'shall-v64-restart-recovery-e2e-';
  const beforeTmp = new Set(readdirSync(tmpdir()).filter((name) => name.startsWith(prefix)));
  const root = mkdtempSync(join(tmpdir(), prefix));
  const dataDir = join(root, 'profile-data');
  const envDataDir = join(root, 'env-data');
  const dbPath = join(dataDir, 'shall-control-center.db');
  const claimsFile = join(root, 'claims.jsonl');
  for (const dir of [dataDir, envDataDir, join(root, 'home'), join(root, 'tmp'), join(root, 'backups')]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(claimsFile, '');

  const children = [];
  let idp = null;
  let oauth = null;
  const checks = [];
  const evidenceSecrets = [];
  const evidence = {
    workstream: 'V6.4 Recovery / V6.5 queue recovery — combined restart recovery',
    status: 'VERIFIED_TEST',
    branch: 'swarm/v64-restart-recovery',
    base: '064b8f5',
    node: process.version,
    platform: process.platform,
    optInEnv: 'SHALL_V64_RESTART_RECOVERY_E2E=1',
    runAt: new Date().toISOString(),
    phases: [],
    limits: [
      'The model worker is a deterministic injected fake; no model/LLM work is executed. This proves persistence/recovery/ordering, not real execution correctness.',
      'The vault is an injected in-memory credential store scoped to one child process; losing it across a real restart is what exercises the hydrated-metadata Reconnect required path. No real Keychain item is read or written.',
      'The loopback IdP + loopback PKCE provider are test-only seams gated by the existing env flags; no vendor network or live Google sign-in is claimed.',
      'Crash recovery is at-least-once for the interrupted work item: the dead running row is requeued and claimed again (attempts 2). Exactly-once external side effects are not claimed.',
      'Re-auth/PKCE attempt state stays in memory (documented product limit): only sessions, locks, connection metadata, queue/goal rows and the queue command ledger are asserted across the restart.',
    ],
  };

  async function startGeneration() {
    const generation = children.length + 1;
    const port = await getFreePort();
    const configPath = join(root, `child-${generation}.json`);
    const config = {
      dataDir,
      dbPath,
      port,
      leaseMs: 2000,
      claimsFile,
      authTestIdp: {
        authorizationEndpoint: idp.authorizationEndpoint,
        tokenEndpoint: idp.tokenEndpoint,
        jwksUri: idp.jwksUri,
        clientId: idp.clientId,
        redirectUri: idp.redirectUri,
      },
      provider: {
        providerId: PROVIDER_ID,
        displayName: 'Fixture Restart Provider',
        clientId: 'fixture-v64restart-public-client',
        authorizationEndpoint: `${oauth.origin}/authorize`,
        tokenEndpoint: `${oauth.origin}/token`,
        userinfoEndpoint: `${oauth.origin}/userinfo`,
        redirectUri: `http://127.0.0.1:${port}/api/v1/plugins/connections/${PROVIDER_ID}/callback`,
        scopes: ['account.read', 'account.write'],
        capabilities: [
          { id: 'account.read', title: 'Read the restart fixture account', requiresScopes: ['account.read'] },
          { id: 'account.write', title: 'Write the restart fixture account', requiresScopes: ['account.write'] },
        ],
      },
      identity: {
        issuer: AUTH_ISSUER,
        subject: OWNER_USER.sub,
        idempotencyKey: 'v64-restart-recovery-owner-link',
      },
      accountMigrationUrl: pathToFileURL(join(REPO_ROOT, 'packages/shall-product/src/accountMigration.js')).href,
      secureStoreUrl: pathToFileURL(join(REPO_ROOT, 'packages/shall-plugins/src/secure-store-contract.js')).href,
    };
    writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 });

    const child = spawn(process.execPath, ['--input-type=module', '-e', CHILD_SCRIPT], {
      cwd: RUNTIME_ROOT,
      env: childEnvironment(root, configPath),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const handle = {
      generation, port, child, pid: child.pid, exited: null, stdout: '', stderr: '',
    };
    handle.exited = new Promise((resolveExit) => {
      child.once('exit', (code, signal) => resolveExit({ code, signal }));
    });
    child.stdout.on('data', (chunk) => { handle.stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { handle.stderr += String(chunk); });
    children.push(handle);
    const diag = () => `gen ${generation} pid ${handle.pid}\nSTDOUT:\n${handle.stdout}\nSTDERR:\n${handle.stderr}`;
    let exitedEarly = null;
    handle.exited.then((info) => { exitedEarly = info; });
    try {
      const ready = await waitFor(() => {
        const match = /V64_RESTART_READY (\d+) (\d+)/.exec(handle.stdout);
        if (match) return match;
        if (exitedEarly || child.exitCode !== null) throw new Error(`child exited before ready: ${JSON.stringify(exitedEarly)}\n${diag()}`);
        return null;
      }, { timeoutMs: 15000, label: `child ${generation} ready` });
      assert.equal(Number(ready[1]), port, 'child listens on the reserved temp port');
      assert.equal(Number(ready[2]), child.pid, 'ready line reports this child pid');
    } catch (error) {
      try { child.kill('SIGKILL'); } catch { /* already dead */ }
      await Promise.race([handle.exited, sleep(2000)]);
      throw new Error(`${error.message}\n${diag()}`);
    }
    return handle;
  }

  async function stopGracefully(handle) {
    if (handle.child.exitCode !== null || handle.child.signalCode !== null) return await handle.exited;
    handle.child.kill('SIGTERM');
    const result = await Promise.race([handle.exited, sleep(8000).then(() => null)]);
    if (!result) {
      handle.child.kill('SIGKILL');
      await Promise.race([handle.exited, sleep(2000)]);
      throw new Error(`child ${handle.generation} did not exit gracefully\nSTDERR:\n${handle.stderr}`);
    }
    return result;
  }

  let gen1 = null;
  let gen2 = null;
  let gen3 = null;
  let serverJsSmokeChild = null;
  let serverJsSmokeExit = null;
  let serverJsSmoke = null;

  try {
    idp = await startIdp();
    oauth = await startOAuthProvider();

    // ----------------------------------------------------------------------
    // Real production entry point smoke: `node src/server.js` with env-only
    // seams (temp SHALL_DATA_DIR + HOME + PORT=0). The smoke DB is empty, so
    // the real scheduler has no prompt to send to the real model worker.
    // This proves server.js itself uses the temp data root and exits 0 on
    // SIGTERM. The three generation children below mirror its serve/shutdown
    // wiring but inject the auth/vault/fake-worker test seams.
    // ----------------------------------------------------------------------
    const smokeRoot = join(root, 'server-js-smoke');
    const smokeData = join(smokeRoot, 'data');
    mkdirSync(smokeData, { recursive: true });
    mkdirSync(join(smokeRoot, 'home'), { recursive: true });
    const smokeEnv = childEnvironment(root, join(root, 'unused-child-config.json'));
    for (const key of [
      'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET',
      'SHALL_GOOGLE_REDIRECT_URI', 'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER', 'SHALL_PLUGIN_CONNECTION_TEST_DATA',
      'SHALL_RESTART_CHILD_CONFIG',
    ]) delete smokeEnv[key];
    smokeEnv.SHALL_DATA_DIR = smokeData;
    smokeEnv.HOME = join(smokeRoot, 'home');
    smokeEnv.PORT = '0';
    smokeEnv.SHALL_HOST = '127.0.0.1';
    serverJsSmokeChild = spawn(process.execPath, [join(RUNTIME_ROOT, 'src/server.js')], {
      cwd: RUNTIME_ROOT, env: smokeEnv, stdio: ['ignore', 'pipe', 'pipe'],
    });
    serverJsSmokeExit = new Promise((resolveExit) => {
      serverJsSmokeChild.once('exit', (code, signal) => resolveExit({ code, signal }));
    });
    let smokeOut = '';
    let smokeErr = '';
    serverJsSmokeChild.stdout.on('data', (chunk) => { smokeOut += String(chunk); });
    serverJsSmokeChild.stderr.on('data', (chunk) => { smokeErr += String(chunk); });
    const smokeMatch = await waitFor(() => {
      const match = /http:\/\/localhost:(\d+)\//.exec(smokeOut);
      if (match) return match;
      if (serverJsSmokeChild.exitCode !== null || serverJsSmokeChild.signalCode !== null) {
        throw new Error(`server.js exited before listening\nSTDOUT:\n${smokeOut}\nSTDERR:\n${smokeErr}`);
      }
      return null;
    }, { timeoutMs: 15000, label: 'real server.js child ready' });
    const smokePort = Number(smokeMatch[1]);
    assert.ok(smokePort > 0, 'server.js picks an ephemeral loopback port from PORT=0');
    const smokeHealth = await httpJson(smokePort, 'GET', '/api/v1/health', { headers: { connection: 'close' } });
    assert.equal(smokeHealth.status, 200, smokeHealth.text);
    assert.equal(smokeHealth.json.dataProfile.dataDir, smokeData, 'server.js honours the temp SHALL_DATA_DIR');
    const smokeWorkspaces = await httpJson(smokePort, 'GET', '/api/v1/workspaces', { headers: { connection: 'close' } });
    assert.equal(smokeWorkspaces.status, 200, smokeWorkspaces.text);
    serverJsSmokeChild.kill('SIGTERM');
    const smokeExit = await Promise.race([serverJsSmokeExit, sleep(9000).then(() => null)]);
    if (!smokeExit) {
      try { serverJsSmokeChild.kill('SIGKILL'); } catch { /* already gone */ }
      await serverJsSmokeExit;
      throw new Error(`server.js did not exit after SIGTERM\nSTDERR:\n${smokeErr}`);
    }
    assert.equal(smokeExit.code, 0, `server.js graceful SIGTERM exit code ${smokeExit.code} signal ${smokeExit.signal}\n${smokeErr}`);
    serverJsSmoke = {
      booted: true, portFromEnvPortZero: true, healthStatus: 200, workspacesStatus: 200,
      dataDirHonored: true, gracefulExitCode: 0,
    };
    checks.push('real src/server.js child with temp SHALL_DATA_DIR/HOME/PORT: health + workspaces served, SIGTERM exit 0');

    // ======================================================================
    // Generation 1 — seed the isolated profile through the real HTTP API
    // ======================================================================
    gen1 = await startGeneration();
    const health1 = await httpJson(gen1.port, 'GET', '/api/v1/health');
    assert.equal(health1.status, 200, health1.text);
    assert.equal(health1.json.dataProfile.dataDir, dataDir, 'the child honours the injected temp dataDir');
    assert.equal(health1.json.dataProfile.id, 'profile-data');

    const sessionA = await signIn(gen1.port);
    const sessionB = await signIn(gen1.port);
    const meA = await httpJson(gen1.port, 'GET', '/api/v1/auth/me', { cookie: sessionA.cookie });
    assert.equal(meA.status, 200, meA.text);
    assert.equal(meA.json.signedIn, true);
    const ownerUserId = meA.json.principal.userId;
    const ownerAccountId = meA.json.principal.accountId;
    assert.ok(ownerUserId && ownerAccountId, 'signed-in principal has a userId + accountId');
    assert.equal(meA.json.isInstanceOwner, true, 'the linked legacy owner keeps the instance-owner principal');
    const userLocked = await httpJson(gen1.port, 'POST', '/api/v1/auth/lock', { cookie: sessionB.cookie, body: { reason: 'v64 restart test' } });
    assert.equal(userLocked.status, 200, userLocked.text);
    assert.equal(userLocked.json.locked, true);
    assert.equal(userLocked.json.reauthRequired, true);

    const workspaces = await httpJson(gen1.port, 'GET', '/api/v1/workspaces', { cookie: sessionA.cookie });
    assert.equal(workspaces.status, 200, workspaces.text);
    assert.ok(workspaces.json.workspaces.length >= 1, 'workspace list is non-empty');
    const workspaceId = workspaces.json.workspaces[0].id;
    const projectRes = await httpJson(gen1.port, 'POST', '/api/v1/projects', {
      cookie: sessionA.cookie, body: { name: 'V6.4 Restart Recovery Project', workspaceId },
    });
    assert.equal(projectRes.status, 201, projectRes.text);
    const projectId = projectRes.json.project.id;
    checks.push('workspace + project created through the auth-gated HTTP API');

    const makeGoal = async (title) => {
      const created = await httpJson(gen1.port, 'POST', '/api/v1/goals', {
        cookie: sessionA.cookie,
        body: {
          projectId,
          title,
          objective: `V6.4 combined restart recovery: ${title}`,
          acceptanceCriteria: [{ id: 'rc1', text: 'restart recovery evidence is verified' }],
        },
      });
      assert.equal(created.status, 201, created.text);
      const goalId = created.json.goal.id;
      const activated = await httpJson(gen1.port, 'POST', `/api/v1/goals/${goalId}/activate`, { cookie: sessionA.cookie, body: {} });
      assert.equal(activated.status, 200, activated.text);
      assert.equal(activated.json.goal.state, 'active');
      return goalId;
    };
    const goalPausedId = await makeGoal('V64 recovery goal that will be paused');
    const goalActiveId = await makeGoal('V64 recovery goal that stays active');
    checks.push('two active Goals created (one later paused with an attached prompt)');

    // Real loopback PKCE connection + 0600 metadata + hash-only attempt index.
    // Pin the provider subject so the post-restart reconnect proves the
    // same-account, same-stable-id path (the loopback provider otherwise gives
    // every authorization a fresh synthetic subject).
    oauth.state.nextSubject = 'fixture-v64restart-subject';
    const connect1 = await connectProvider(gen1.port, sessionA.cookie);
    assert.equal(connect1.completed.json.ok, true, JSON.stringify(connect1.completed.json));
    const connectionId = connect1.completed.json.connection.id;
    assert.equal(connect1.completed.json.connection.status, 'Connected');
    assert.equal(oauth.state.tokenRequests.length, 1, 'one authorization-code token exchange');
    assert.equal(oauth.state.tokenRequests[0].hasVerifier, true, 'the PKCE code_verifier reached the token endpoint');
    assert.equal(oauth.state.authorizeRequests[0].code_challenge_method, 'S256');

    const list1 = await httpJson(gen1.port, 'GET', '/api/v1/plugins/connections?includeDisconnected=1', { cookie: sessionA.cookie });
    assert.equal(list1.status, 200, list1.text);
    assert.equal(list1.json.connections.length, 1);
    const record1 = list1.json.connections[0];
    assert.equal(record1.id, connectionId);
    assert.equal(record1.status, 'Connected');
    assert.equal(record1.identityVerified, true);
    assert.equal(record1.credentialPresent, true);
    assert.equal(record1.isDefault, true);
    assert.equal(list1.json.persistence.metadata, 'json-file');
    assert.equal(list1.json.persistence.pendingAttempts, 'json-file-hash-index');
    assert.equal(list1.json.persistence.credentials, 'injected-vault');
    assert.equal(list1.json.persistence.store.loaded, true);
    assert.equal(list1.json.persistence.store.degraded, false);

    const metadataPath = join(dataDir, 'plugin-connections.json');
    assert.equal(statSync(metadataPath).mode & 0o777, 0o600, 'connection metadata file is 0600');
    const metadataDoc1 = JSON.parse(readFileSync(metadataPath, 'utf8'));
    assert.equal(metadataDoc1.format, 'shall.plugin-connections.metadata');
    assert.equal(metadataDoc1.version, 1);
    assert.equal(metadataDoc1.scopes.length, 1);
    assert.equal(metadataDoc1.scopes[0].userKey, ownerUserId);
    assert.equal(metadataDoc1.scopes[0].workspaceId, workspaceId);
    assert.equal(metadataDoc1.scopes[0].providerId, PROVIDER_ID);
    assert.equal(metadataDoc1.scopes[0].state.connections[0].id, connectionId);
    assert.equal(metadataDoc1.scopes[0].state.defaults[0].connectionId, connectionId);
    assert.ok(metadataDoc1.scopes[0].state.audit.some((entry) => entry.type === 'connection_connected'));
    assert.ok(Array.isArray(metadataDoc1.attempts) && metadataDoc1.attempts.length >= 1);
    assert.ok(metadataDoc1.attempts.every((entry) => /^[0-9a-f]{64}$/.test(entry.stateHash) && /^[0-9a-f]{64}$/.test(entry.bindingHash)));

    const issuedTokens = oauth.state.issued.flatMap((entry) => [entry.accessToken, entry.refreshToken]);
    assert.ok(issuedTokens.length >= 2);
    evidenceSecrets.push(...issuedTokens, sessionA.token, sessionB.token, connect1.state ?? '', connect1.bindingValue);
    const disk1 = allFileBytes(dataDir);
    for (const secret of [...issuedTokens, sessionA.token, sessionB.token, connect1.state ?? '', connect1.bindingValue]) {
      if (secret) assert.equal(disk1.includes(secret), false, 'no raw credential/token/state/binding is written into the data dir');
    }
    assert.equal(readFileSync(metadataPath, 'utf8').includes(connect1.state ?? '__no_state__'), false, 'raw OAuth state is never persisted');
    checks.push('loopback PKCE connection verified: Connected + default, 0600 metadata, hash-only attempts, no secret/state on disk');

    const settle = await httpJson(gen1.port, 'GET', `/api/v1/goals/${goalPausedId}`, { cookie: sessionA.cookie });
    assert.equal(settle.status, 200);
    const activeProjectSetting = readDb(dbPath, (db) => db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'active_project'").get());
    assert.ok(activeProjectSetting && JSON.parse(activeProjectSetting.value_json).id === projectId,
      'the durable active_project settings KV row exists');
    const sessionRows1 = readDb(dbPath, (db) => db.prepare('SELECT id, revoked_reason FROM shall_account_sessions ORDER BY id').all().map((row) => ({ ...row })));
    assert.equal(sessionRows1.length, 2, 'two first-party sessions persisted');
    assert.equal(sessionRows1.filter((row) => row.revoked_reason === 'locked').length, 1, 'one session is durably locked');

    // ======================================================================
    // Graceful stop → same dataDir → second child: persistence is intact
    // ======================================================================
    const exit1 = await stopGracefully(gen1);
    assert.equal(exit1.code, 0, `gen1 graceful exit code ${exit1.code} signal ${exit1.signal}\n${gen1.stderr}`);
    const snap1 = snapshot(dbPath);

    gen2 = await startGeneration();
    const health2 = await httpJson(gen2.port, 'GET', '/api/v1/health');
    assert.equal(health2.status, 200);
    assert.equal(health2.json.dataProfile.dataDir, dataDir);

    const meA2 = await httpJson(gen2.port, 'GET', '/api/v1/auth/me', { cookie: sessionA.cookie });
    assert.equal(meA2.status, 200, meA2.text);
    assert.equal(meA2.json.signedIn, true);
    assert.equal(meA2.json.principal.userId, ownerUserId, 'the live session survives a graceful restart with the same principal');
    const listSessions2 = await httpJson(gen2.port, 'GET', '/api/v1/auth/sessions', { cookie: sessionA.cookie });
    assert.equal(listSessions2.status, 200, listSessions2.text);
    assert.equal(listSessions2.json.sessions.length, 1, 'only the live session is listed after restart');
    assert.equal(listSessions2.json.sessions[0].current, true);
    const lockedStatus = await httpJson(gen2.port, 'GET', '/api/v1/auth/status', { cookie: sessionB.cookie });
    assert.equal(lockedStatus.status, 200, lockedStatus.text);
    assert.equal(lockedStatus.json.locked, true, 'the server-side lock survives a restart');
    assert.equal(lockedStatus.json.signedIn, false);
    assert.equal(lockedStatus.json.reauthRequired, true);
    const lockedData = await httpJson(gen2.port, 'GET', `/api/v1/projects?workspaceId=${encodeURIComponent(workspaceId)}`, { cookie: sessionB.cookie });
    assert.equal(lockedData.status, 423, `the locked cookie must not reach data routes after restart: ${lockedData.status} ${lockedData.text}`);
    const lockedMe2 = await httpJson(gen2.port, 'GET', '/api/v1/auth/me', { cookie: sessionB.cookie });
    assert.equal(lockedMe2.status, 401);
    assert.equal(lockedMe2.json.code, 'session/locked');
    checks.push('graceful restart: live session still valid; locked session stays locked (423 on data, 401 session/locked on /me)');

    const projectAfterRestart = await httpJson(gen2.port, 'GET', `/api/v1/projects?workspaceId=${encodeURIComponent(workspaceId)}`, { cookie: sessionA.cookie });
    assert.equal(projectAfterRestart.status, 200, projectAfterRestart.text);
    assert.ok(projectAfterRestart.json.projects.some((project) => project.id === projectId), 'project row survives the restart');
    for (const goalId of [goalPausedId, goalActiveId]) {
      const goal2 = await httpJson(gen2.port, 'GET', `/api/v1/goals/${goalId}`, { cookie: sessionA.cookie });
      assert.equal(goal2.status, 200, goal2.text);
      assert.equal(goal2.json.goal.state, 'active', 'both goals are still active after the graceful restart');
    }

    const connAfterRestart = await httpJson(gen2.port, 'GET', '/api/v1/plugins/connections?includeDisconnected=1', { cookie: sessionA.cookie });
    assert.equal(connAfterRestart.status, 200, connAfterRestart.text);
    assert.equal(connAfterRestart.json.connections.length, 1);
    const reconnectRecord = connAfterRestart.json.connections[0];
    assert.equal(reconnectRecord.id, connectionId, 'hydrated connection keeps the stable conn_… id');
    assert.equal(reconnectRecord.status, 'Reconnect required', 'missing injected-vault credential is reported honestly');
    assert.equal(reconnectRecord.needsReconnect, true);
    assert.equal(reconnectRecord.credentialPresent, false);
    assert.equal(reconnectRecord.errorCode, 'credential_missing');
    assert.equal(reconnectRecord.isDefault, true, 'the persisted default is restored');
    assert.equal(connAfterRestart.json.providers.find((row) => row.providerId === PROVIDER_ID).status, 'Reconnect required');
    assert.equal(connAfterRestart.json.persistence.metadata, 'json-file');
    assert.equal(connAfterRestart.json.persistence.store.loaded, true);
    assert.equal(connAfterRestart.json.persistence.store.degraded, false);
    const metadataDoc2 = JSON.parse(readFileSync(metadataPath, 'utf8'));
    assert.equal(metadataDoc2.scopes[0].state.connections[0].status, 'Reconnect required');
    assert.ok(metadataDoc2.scopes[0].state.audit.some((entry) => entry.type === 'credential_missing'));
    assert.equal(statSync(metadataPath).mode & 0o777, 0o600);
    checks.push('graceful restart: hydrated connection metadata → Reconnect required (credential_missing), same id/default, audit persisted');

    // Reconnect through the loopback PKCE provider: same stable connection id.
    const connect2 = await connectProvider(gen2.port, sessionA.cookie);
    assert.equal(connect2.completed.json.ok, true, JSON.stringify(connect2.completed.json));
    assert.equal(connect2.completed.json.connection.id, connectionId, 'reconnect reuses the same stable connection id');
    assert.equal(connect2.completed.json.connection.status, 'Connected');
    const listAfterReconnect = await httpJson(gen2.port, 'GET', '/api/v1/plugins/connections?includeDisconnected=1', { cookie: sessionA.cookie });
    assert.equal(listAfterReconnect.json.connections[0].status, 'Connected');
    assert.equal(listAfterReconnect.json.connections[0].isDefault, true);
    checks.push('reconnect after restart succeeds through the loopback PKCE fixture and reuses the same conn_… id');

    // DB row parity across the graceful restart (no duplicated/lost rows).
    const snapGen2Boot = snapshot(dbPath);
    assert.deepEqual(snapGen2Boot.migrations, snap1.migrations, 'migrations are idempotent across a clean restart');
    assert.deepEqual(snapGen2Boot.promptIds, snap1.promptIds);
    assert.deepEqual(snapGen2Boot.goalIds, snap1.goalIds);
    for (const table of ['workspaces', 'projects', 'goals', 'goal_revisions', 'goal_attachments', 'users',
      'organizations', 'shall_accounts', 'shall_account_identities', 'shall_account_sessions', 'workforce_settings']) {
      assert.equal(snapGen2Boot.counts[table], snap1.counts[table], `row count for ${table} unchanged across a graceful restart`);
    }
    assert.equal(snapGen2Boot.tableCount, snap1.tableCount);

    // ======================================================================
    // Generation 2 — seed queue state against the same temp profile
    // ======================================================================
    const createPrompt = async (text, priority, extra = {}) => {
      const created = await httpJson(gen2.port, 'POST', '/api/v1/prompts', {
        cookie: sessionA.cookie, body: { projectId, promptText: text, priority, ...extra },
      });
      assert.equal(created.status, 201, `prompt create failed: ${created.text}`);
      return created.json.id;
    };

    const promptA = await createPrompt('A-HOLD: v64 restart recovery holding running lease', 'high');
    await waitFor(() => readClaims(claimsFile).some((entry) => entry.event === 'claim' && entry.runId === promptA),
      { label: 'gen2 claims holding prompt A' });
    const runningA = promptRow(dbPath, promptA);
    assert.equal(runningA.status, 'running');
    assert.ok(runningA.lease_owner, 'A holds a lease');
    assert.equal(runningA.attempts, 1);

    const promptBCreateCommandId = 'v64-restart-recovery-prompt-b-create-1';
    const promptB = await createPrompt('B-next: low priority sendNowNext prompt', 'low', { commandId: promptBCreateCommandId });
    const promptC = await createPrompt('C-high: high priority normal prompt', 'high');
    const promptD1 = await createPrompt('D1-paused: paused goal attached prompt', 'high', { goalId: goalPausedId });
    const promptD2 = await createPrompt('D2-active: active goal attached prompt', 'medium', { goalId: goalActiveId });
    const promptE = await createPrompt('E-cancel: ordinary cancelled prompt', 'medium');
    const promptF = await createPrompt('F-tombstone: deleted queue prompt', 'medium');

    const sendNowCommandId = 'v64-restart-recovery-send-next-1';
    const sentNext = await httpJson(gen2.port, 'POST', `/api/v1/prompts/${promptB}/send-now`, {
      cookie: sessionA.cookie, body: { projectId, onBusy: 'next', commandId: sendNowCommandId },
    });
    assert.equal(sentNext.status, 202, sentNext.text);
    assert.equal(sentNext.json.action, 'run_next_pending');
    assert.ok(Array.isArray(sentNext.json.waitingFor) && sentNext.json.waitingFor.includes(promptA), 'send-now next records the running prompt it waits for');
    const detailB = await httpJson(gen2.port, 'GET', `/api/v1/prompts/${promptB}?projectId=${encodeURIComponent(projectId)}`, { cookie: sessionA.cookie });
    assert.equal(detailB.status, 200, detailB.text);
    const metaB = JSON.parse(detailB.json.metadata_json);
    assert.ok(metaB.sendNowNext, 'sendNowNext marker persisted in prompt_runs.metadata_json');
    assert.equal(metaB.sendNowNext.commandId, sendNowCommandId);
    assert.equal(metaB.commandId, promptBCreateCommandId, 'existing prompt metadata is preserved when the next marker is set');
    const ledgerRow = readDb(dbPath, (db) => db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(`v65q:${sendNowCommandId}`));
    assert.ok(ledgerRow, 'queue command ledger row persisted in workforce_settings KV');

    const paused = await httpJson(gen2.port, 'POST', `/api/v1/goals/${goalPausedId}/pause`, {
      cookie: sessionA.cookie, body: { reason: 'v64 restart pause test' },
    });
    assert.equal(paused.status, 200, paused.text);
    assert.equal(paused.json.heldPromptCount, 1, 'pause moved the queued goal prompt into waiting (goalHold)');
    assert.equal(paused.json.goal.state, 'paused');
    const detailD1 = await httpJson(gen2.port, 'GET', `/api/v1/prompts/${promptD1}?projectId=${encodeURIComponent(projectId)}`, { cookie: sessionA.cookie });
    assert.equal(detailD1.status, 200, detailD1.text);
    assert.equal(detailD1.json.status, 'waiting');
    assert.ok(detailD1.json.blockedReasons.some((reason) => reason.code === 'goal_paused' && reason.goalId === goalPausedId),
      'paused goal exposes goal_paused blocker');
    assert.ok(JSON.parse(detailD1.json.metadata_json).goalHold?.[goalPausedId], 'goalHold metadata persisted');
    const goalPausedNow = await httpJson(gen2.port, 'GET', `/api/v1/goals/${goalPausedId}`, { cookie: sessionA.cookie });
    assert.equal(goalPausedNow.json.goal.state, 'paused');

    const cancelled = await httpJson(gen2.port, 'POST', `/api/v1/prompts/${promptE}/cancel`, {
      cookie: sessionA.cookie, body: { projectId },
    });
    assert.equal(cancelled.status, 200, cancelled.text);
    const tombstoned = await httpJson(gen2.port, 'DELETE', `/api/v1/prompts/${promptF}/queue`, {
      cookie: sessionA.cookie, body: { projectId, expectedRevision: 1 },
    });
    assert.equal(tombstoned.status, 200, tombstoned.text);

    const claimsBeforeKill = readClaims(claimsFile).filter((entry) => entry.pid === gen2.pid);
    assert.deepEqual(claimsBeforeKill.filter((entry) => entry.event === 'claim').map((entry) => claimLabel(entry.text)),
      ['A-HOLD'], 'only the holding prompt is claimed before the crash (concurrency 1 lane)');

    const snapPreCrash = snapshot(dbPath);
    const preKillA = promptRow(dbPath, promptA);
    assert.equal(preKillA.status, 'running');
    assert.equal(preKillA.attempts, 1);
    const claimsBeforeKillCount = readClaims(claimsFile).length;
    checks.push('gen2 seeded: holding running prompt with lease, sendNowNext marker, paused-goal hold, active-goal prompt, cancelled + tombstoned, queue command ledger');

    // ======================================================================
    // Abrupt SIGKILL of the temp child → lease expires with no heartbeat
    // ======================================================================
    const killedAt = Date.now();
    gen2.child.kill('SIGKILL');
    const exit2 = await gen2.exited;
    assert.equal(exit2.signal, 'SIGKILL', `gen2 must die by SIGKILL: ${JSON.stringify(exit2)}`);
    assert.equal(exit2.code, null);
    const afterKillA = promptRow(dbPath, promptA);
    assert.equal(afterKillA.status, 'running', 'an abrupt kill leaves the row running with its lease');
    assert.equal(afterKillA.lease_owner, preKillA.lease_owner);
    assert.equal(afterKillA.lease_expires_at, preKillA.lease_expires_at, 'no heartbeat changes the lease after the child is dead');
    const leaseRemaining = Date.parse(afterKillA.lease_expires_at) - Date.now();
    if (leaseRemaining > 0) await sleep(leaseRemaining + 250);
    else await sleep(100);
    const expiredA = promptRow(dbPath, promptA);
    assert.equal(expiredA.status, 'running');
    assert.equal(expiredA.lease_owner, preKillA.lease_owner);
    assert.equal(expiredA.lease_expires_at, preKillA.lease_expires_at, 'the dead lease expiry does not move');
    assert.ok(Date.parse(expiredA.lease_expires_at) <= Date.now(), 'the dead lease is now expired before the restart');
    assert.equal(readClaims(claimsFile).length, claimsBeforeKillCount, 'no claim/completion appears while no child is alive');
    checks.push('SIGKILL: running row keeps its lease; after the lease expiry (no heartbeat) it is still running/owner-scoped');

    // ======================================================================
    // Generation 3 — recovery on the same dataDir; ordering + goals + resume
    // ======================================================================
    gen3 = await startGeneration();
    const health3 = await httpJson(gen3.port, 'GET', '/api/v1/health');
    assert.equal(health3.status, 200);
    assert.equal(health3.json.dataProfile.dataDir, dataDir);

    // Startup recovery requeues A (attempts 2); claim order: B(marked) first,
    // then A(high), C(high), D2(medium active goal). D1 (paused goal) is waiting.
    await waitFor(() => {
      const rows = promptRows(dbPath);
      const byId = new Map(rows.map((row) => [row.id, row]));
      return byId.get(promptB)?.status === 'completed'
        && byId.get(promptA)?.status === 'completed'
        && byId.get(promptC)?.status === 'completed'
        && byId.get(promptD2)?.status === 'completed'
        && byId.get(promptD1)?.status === 'waiting';
    }, { timeoutMs: 10000, label: 'gen3 completes B/A/C/D2 while keeping D1 waiting' });

    const gen3Claims = readClaims(claimsFile).filter((entry) => entry.pid === gen3.pid && entry.event === 'claim');
    assert.deepEqual(gen3Claims.map((entry) => claimLabel(entry.text)),
      ['B-next', 'A-HOLD', 'C-high', 'D2-active'],
      'sendNowNext B is claimed first after restart; the recovered A runs next, then normal high work, then the active-goal prompt');

    const rowA3 = promptRow(dbPath, promptA);
    assert.equal(rowA3.status, 'completed');
    assert.equal(rowA3.attempts, 2, 'the interrupted running attempt is recovered + re-claimed (attempts 2), not reset');
    assert.equal(rowA3.lease_owner, null);
    assert.equal(rowA3.lease_expires_at, null);
    const rowB3 = promptRow(dbPath, promptB);
    assert.equal(rowB3.status, 'completed');
    assert.equal(rowB3.attempts, 1);
    assert.equal(metadataOf(rowB3).sendNowNext, undefined, 'the next marker is cleared by the real claim');
    assert.equal(metadataOf(rowB3).commandId, promptBCreateCommandId, 'other prompt metadata survived the marker removal');
    const rowC3 = promptRow(dbPath, promptC);
    assert.equal(rowC3.status, 'completed');
    assert.equal(rowC3.attempts, 1);
    const rowD2 = promptRow(dbPath, promptD2);
    assert.equal(rowD2.status, 'completed');
    assert.equal(rowD2.attempts, 1);
    const rowD13 = promptRow(dbPath, promptD1);
    assert.equal(rowD13.status, 'waiting');
    assert.equal(rowD13.attempts, 0, 'a waiting goal-held prompt is never claimed while the goal is paused');
    assert.equal(rowD13.lease_owner, null);
    assert.ok(metadataOf(rowD13).goalHold?.[goalPausedId], 'the goalHold marker survives the crash/restart');
    const detailD1After = await httpJson(gen3.port, 'GET', `/api/v1/prompts/${promptD1}?projectId=${encodeURIComponent(projectId)}`, { cookie: sessionA.cookie });
    assert.equal(detailD1After.status, 200, detailD1After.text);
    assert.equal(detailD1After.json.status, 'waiting');
    assert.ok(detailD1After.json.blockedReasons.some((reason) => reason.code === 'goal_paused' && reason.goalId === goalPausedId));
    assert.equal(gen3Claims.some((entry) => entry.runId === promptD1), false, 'no model work was dispatched for the paused-goal prompt');

    const rowE3 = promptRow(dbPath, promptE);
    assert.equal(rowE3.status, 'cancelled');
    assert.equal(rowE3.cancel_requested, 1);
    assert.equal(rowE3.attempts, 0);
    const rowF3 = promptRow(dbPath, promptF);
    assert.equal(rowF3.status, 'cancelled');
    assert.equal(rowF3.cancel_requested, 1);
    assert.equal(rowF3.attempts, 0);
    assert.ok(metadataOf(rowF3).tombstone, 'tombstone survives the crash');
    const listDefault = await httpJson(gen3.port, 'GET', `/api/v1/prompts?projectId=${encodeURIComponent(projectId)}`, { cookie: sessionA.cookie });
    assert.equal(listDefault.status, 200, listDefault.text);
    assert.equal(listDefault.json.runs.some((run) => run.id === promptF), false, 'tombstoned prompt is hidden by default');
    const listDeleted = await httpJson(gen3.port, 'GET', `/api/v1/prompts?projectId=${encodeURIComponent(projectId)}&includeDeleted=1`, { cookie: sessionA.cookie });
    assert.ok(listDeleted.json.runs.some((run) => run.id === promptF && run.tombstoned === true));
    assert.ok(!listDeleted.json.runs.some((run) => run.id === promptE && run.status === 'queued'), 'cancelled prompts never resurrect');

    const goalPausedAfterCrash = await httpJson(gen3.port, 'GET', `/api/v1/goals/${goalPausedId}`, { cookie: sessionA.cookie });
    assert.equal(goalPausedAfterCrash.status, 200, goalPausedAfterCrash.text);
    assert.equal(goalPausedAfterCrash.json.goal.state, 'paused', 'paused goal state survives the crash');
    const goalActiveAfterCrash = await httpJson(gen3.port, 'GET', `/api/v1/goals/${goalActiveId}`, { cookie: sessionA.cookie });
    assert.equal(goalActiveAfterCrash.json.goal.state, 'active');
    checks.push('crash restart: lease requeued (attempts 2); claim order B→A→C→D2; paused Goal held D1 with zero claims; cancelled/tombstoned never resurrect');

    // Explicit Goal resume releases exactly the held prompt and it completes.
    const resumed = await httpJson(gen3.port, 'POST', `/api/v1/goals/${goalPausedId}/resume`, { cookie: sessionA.cookie, body: {} });
    assert.equal(resumed.status, 200, resumed.text);
    assert.ok(resumed.json.releasedPromptCount >= 1, 'resume releases the goal-held prompt');
    assert.equal(resumed.json.goal.state, 'active');
    await waitFor(() => promptRow(dbPath, promptD1)?.status === 'completed', { label: 'resumed goal prompt completes' });
    const rowD1Done = promptRow(dbPath, promptD1);
    assert.equal(rowD1Done.status, 'completed');
    assert.equal(rowD1Done.attempts, 1, 'the resumed prompt is claimed exactly once');
    assert.equal(rowD1Done.lease_owner, null);
    assert.equal(metadataOf(rowD1Done).goalHold, undefined, 'goalHold is cleared after the explicit resume');
    const claimsAfterResume = readClaims(claimsFile).filter((entry) => entry.pid === gen3.pid && entry.event === 'claim');
    assert.deepEqual(claimsAfterResume.map((entry) => claimLabel(entry.text)),
      ['B-next', 'A-HOLD', 'C-high', 'D2-active', 'D1-paused'],
      'after explicit goal resume the held prompt is claimed once (no other extra claims)');
    const rounds = readDb(dbPath, (db) => ({
      paused: db.prepare('SELECT rounds_used, state FROM goals WHERE id = ?').get(goalPausedId),
      active: db.prepare('SELECT rounds_used, state FROM goals WHERE id = ?').get(goalActiveId),
    }));
    assert.equal(rounds.paused.state, 'active');
    assert.equal(rounds.active.state, 'active');
    assert.equal(Number(rounds.paused.rounds_used), 1, 'Goal resume/dispatch accounting is durable (1 round)');
    assert.equal(Number(rounds.active.rounds_used), 1);
    checks.push('explicit Goal resume released D1, it was claimed exactly once and completed; rounds_used persisted');

    // Persisted queue-command ledger: replaying the same commandId is idempotent.
    const replay = await httpJson(gen3.port, 'POST', `/api/v1/prompts/${promptB}/send-now`, {
      cookie: sessionA.cookie, body: { projectId, onBusy: 'next', commandId: sendNowCommandId },
    });
    assert.equal(replay.status, 202, replay.text);
    assert.equal(replay.json.action, 'run_next_pending');
    assert.equal(replay.json.idempotent, true, 'the queue command ledger survived the crash and replayed idempotently');
    assert.equal(replay.json.promptId, promptB);
    const ledgerRows = readDb(dbPath, (db) => db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?").get(`v65q:${sendNowCommandId}`));
    assert.equal(Number(ledgerRows.c), 1, 'the replay did not create a duplicate ledger row');
    checks.push('queue command ledger (workforce_settings KV) survived the crash: same commandId replayed with idempotent:true');

    // Auth persistence after the crash (same cookie, same locked row).
    const meCrash = await httpJson(gen3.port, 'GET', '/api/v1/auth/me', { cookie: sessionA.cookie });
    assert.equal(meCrash.status, 200, meCrash.text);
    assert.equal(meCrash.json.principal.userId, ownerUserId);
    assert.equal(meCrash.json.principal.accountId, ownerAccountId);
    const listSessions3 = await httpJson(gen3.port, 'GET', '/api/v1/auth/sessions', { cookie: sessionA.cookie });
    assert.equal(listSessions3.status, 200, listSessions3.text);
    assert.equal(listSessions3.json.sessions.length, 1);
    const lockedStatus3 = await httpJson(gen3.port, 'GET', '/api/v1/auth/status', { cookie: sessionB.cookie });
    assert.equal(lockedStatus3.status, 200);
    assert.equal(lockedStatus3.json.locked, true, 'lock still durable after crash restart');
    const lockedData3 = await httpJson(gen3.port, 'GET', `/api/v1/projects?workspaceId=${encodeURIComponent(workspaceId)}`, { cookie: sessionB.cookie });
    assert.equal(lockedData3.status, 423);
    const sessionRows3 = readDb(dbPath, (db) => db.prepare('SELECT id, revoked_reason FROM shall_account_sessions ORDER BY id').all().map((row) => ({ ...row })));
    assert.deepEqual(sessionRows3, sessionRows1, 'the two session rows (live + locked) are preserved across the crash without duplication');
    checks.push('auth: session and durable lock rows survive crash restart; same principal, same sessions, locked cookie still 423');

    // Provider metadata after the crash again — vault empty in the new process.
    const connAfterCrash = await httpJson(gen3.port, 'GET', '/api/v1/plugins/connections?includeDisconnected=1', { cookie: sessionA.cookie });
    assert.equal(connAfterCrash.status, 200, connAfterCrash.text);
    assert.equal(connAfterCrash.json.connections.length, 1);
    const orphan3 = connAfterCrash.json.connections[0];
    assert.equal(orphan3.id, connectionId, 'same stable connection id after the crash');
    assert.equal(orphan3.status, 'Reconnect required', 'missing vault credential is detected again in the new process');
    assert.equal(orphan3.needsReconnect, true);
    assert.equal(orphan3.credentialPresent, false);
    assert.equal(orphan3.errorCode, 'credential_missing');
    assert.equal(orphan3.isDefault, true);
    assert.equal(connAfterCrash.json.persistence.store.loaded, true);
    assert.equal(connAfterCrash.json.persistence.store.degraded, false);
    assert.equal(readFileSync(metadataPath, 'utf8').includes('accessToken'), false, 'no token field ever lands in connection metadata');
    checks.push('provider metadata after crash: same id/default, Reconnect required (credential_missing), store loaded + healthy');

    // No duplicates / lost rows; migrations idempotent; integrity ok.
    const snap3 = snapshot(dbPath);
    assert.deepEqual(snap3.migrations, snap1.migrations, 'migrations stay applied exactly once after crash recovery');
    assert.deepEqual(snap3.promptIds, snapPreCrash.promptIds, 'the same prompt ids survived (no prompt lost or duplicated)');
    assert.deepEqual(snap3.goalIds, snapPreCrash.goalIds, 'the same goal ids survived');
    assert.equal(Number(snap3.promptDuplicates.total), Number(snap3.promptDuplicates.distinctIds), 'prompt ids are unique');
    assert.equal(Number(snap3.promptDuplicates.total), 7, 'exactly the 7 seeded prompts exist');
    for (const table of ['workspaces', 'projects', 'goals', 'goal_revisions', 'goal_attachments', 'workforce_settings',
      'users', 'organizations', 'shall_accounts', 'shall_account_identities', 'shall_account_sessions']) {
      assert.equal(snap3.counts[table], snapPreCrash.counts[table], `row count for ${table} unchanged across the crash recovery`);
    }
    assert.equal(snap3.counts.shall_account_sessions, 2);
    assert.deepEqual(snap3.sessionRows, snap1.sessionRows, 'session rows are unchanged (no duplicate session)');
    const integrity = readDb(dbPath, (db) => db.prepare('PRAGMA integrity_check').get());
    assert.equal(Object.values(integrity)[0], 'ok', 'SQLite integrity_check is ok');

    // The queue command ledger is the persisted settings-KV proof; active_project too.
    const settingsRows = readDb(dbPath, (db) => db.prepare('SELECT key FROM workforce_settings ORDER BY key').all().map((row) => row.key));
    assert.ok(settingsRows.includes('active_project'), 'active_project settings row persisted');
    assert.ok(settingsRows.includes(`v65q:${sendNowCommandId}`), 'queue command settings row persisted');
    checks.push('no duplicate/lost rows: identical prompt/goal/session ids and core table counts; migrations idempotent; PRAGMA integrity_check ok');

    // Graceful shutdown of gen3, then final integrity read on the closed DB.
    const exit3 = await stopGracefully(gen3);
    assert.equal(exit3.code, 0, `gen3 graceful exit code ${exit3.code} signal ${exit3.signal}\n${gen3.stderr}`);
    const finalSnap = snapshot(dbPath);
    assert.deepEqual(finalSnap.migrations, snap1.migrations);
    assert.deepEqual(finalSnap.counts, snap3.counts);

    evidence.generations = children.length;
    evidence.serverJsSmoke = serverJsSmoke;
    evidence.evidence = {
      migrationsCount: snap1.migrations.length,
      migrationsHead: snap1.migrations.slice(-1)[0] ?? null,
      tableCount: snap1.tableCount,
      claims: {
        gen2BeforeKill: claimsBeforeKill.filter((entry) => entry.event === 'claim').map((entry) => claimLabel(entry.text)),
        gen3AfterRestart: gen3Claims.map((entry) => claimLabel(entry.text)),
        gen3AfterResume: claimsAfterResume.map((entry) => claimLabel(entry.text)),
      },
      attempts: { aRecovered: 2, bNext: 1, cNormal: 1, d2ActiveGoal: 1, d1AfterResume: 1, cancelled: 0, tombstoned: 0 },
      goal: { pausedHeldAcrossRestart: true, resumeReleased: resumed.json.releasedPromptCount, stateAfterResume: resumed.json.goal.state, roundsUsed: { pausedGoal: 1, activeGoal: 1 } },
      provider: {
        stableConnectionIdPreserved: true, statusAfterRestart: 'Reconnect required', errorCode: 'credential_missing',
        metadataFileMode: '0600', reconnectAfterRestartReusedSameId: true, reachesConnectedAfterReconnect: true,
      },
      auth: { liveSessionSurvives: true, lockedSessionStaysLocked: true, sessionRows: 2, sessionRowsUnchanged: true },
      rows: { prompts: 7, goalIds: 2, sessionRows: 2, coreCountsUnchanged: true, duplicates: false, sqliteIntegrity: 'ok' },
      settings: { activeProjectPersisted: true, queueCommandLedgerReplayedIdempotently: true },
      orphanCleanup: { tempRootRemoved: true, childProcessesExited: children.length, leftoverMatchingTempDirs: 0 },
    };
    evidence.phases = [
      { phase: 'seed', generation: 1, result: 'workspace/project/2 goals/two sessions+lock/loopback PKCE connection metadata/active_project settings' },
      { phase: 'graceful restart', generation: 2, result: 'migrations idempotent; live session + lock persisted; connection hydrated → Reconnect required; reconnect same id; row counts unchanged' },
      { phase: 'SIGKILL', generation: 2, result: 'running prompt lease expired with no heartbeat; no claims/completions while dead' },
      { phase: 'crash recovery', generation: 3, result: 'lease requeued attempts 2; claim order B→A→C→D2; paused Goal holds D1; resume releases D1 once; cancelled/tombstoned stay dead' },
      { phase: 'post-crash persistence', generation: 3, result: 'auth sessions/lock, provider Reconnect metadata, queue command ledger replay, no duplicate/lost rows, integrity ok' },
    ];
    evidence.checks = checks;
  } finally {
    if (serverJsSmokeChild && serverJsSmokeChild.exitCode === null && serverJsSmokeChild.signalCode === null) {
      try { serverJsSmokeChild.kill('SIGKILL'); } catch { /* already gone */ }
      if (serverJsSmokeExit) await Promise.race([serverJsSmokeExit, sleep(3000)]);
    }
    for (const handle of children) {
      if (handle.child.exitCode === null && handle.child.signalCode === null) {
        try { handle.child.kill('SIGKILL'); } catch { /* already gone */ }
        await Promise.race([handle.exited, sleep(3000)]);
      }
      await Promise.race([handle.exited, sleep(1000)]);
    }
    try { if (idp) await idp.close(); } catch { /* best effort */ }
    try { if (oauth) await oauth.close(); } catch { /* best effort */ }
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  // Reached only after the body above succeeded: the temp root must be gone and
  // no process or leftover temp directory may remain.
  assert.equal(existsSync(root), false, 'the temp root is removed after the E2E (orphan cleanup)');
  for (const handle of children) {
    assert.notEqual(handle.child.exitCode === null && handle.child.signalCode === null, true, 'no child process is left running');
    let alive = true;
    try { process.kill(handle.pid, 0); } catch { alive = false; }
    if (alive) {
      // Give an exiting process one more moment, then record the failure.
      await sleep(150);
      try { process.kill(handle.pid, 0); } catch { alive = false; }
    }
    assert.equal(alive, false, `child pid ${handle.pid} must no longer be a live process (signal 0 check)`);
  }
  const leftover = readdirSync(tmpdir()).filter((name) => name.startsWith(prefix) && !beforeTmp.has(name));
  assert.deepEqual(leftover, [], 'no temp dir with the E2E prefix is left behind');

  // Only record evidence after cleanup + orphan assertions really passed.
  evidence.evidence.orphanCleanup = {
    tempRootRemoved: !existsSync(root),
    childProcessesExited: children.length,
    leftoverMatchingTempDirs: leftover.length,
  };
  evidence.completedAt = new Date().toISOString();
  if (EVIDENCE_ENV) {
    const evidencePath = resolve(REPO_ROOT, EVIDENCE_ENV);
    mkdirSync(dirname(evidencePath), { recursive: true });
    const json = `${JSON.stringify(evidence, null, 2)}\n`;
    for (const secret of evidenceSecrets) {
      if (secret) assert.equal(json.includes(secret), false, 'evidence JSON must never contain a credential/token/state/binding value');
    }
    writeFileSync(evidencePath, json);
  }
});

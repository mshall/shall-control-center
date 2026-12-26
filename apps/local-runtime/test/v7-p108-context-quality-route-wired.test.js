// V7.1 P1-08 / SW-438 — OWNER-ONLY Context Quality route WIRED into the real
// local-runtime app.
//
// Black-box against the real createApp runtime: a temp SQLite FILE through all
// migrations, a temp dataDir, the gated loopback test IdP with a verified
// owner and a real signed-in non-owner, and real ContextManager state written
// through the existing HTTP routes. The only socket is the loopback test IdP;
// no provider, external network, browser or owner data is used.
//
// It also proves the in-memory runtime branch: dbPath ':memory:' loads the
// same persisted row through the already-open SELECT-only handle.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { contextStableStringify } from '../../../packages/shall-product/src/contextManager.js';
import { CONTEXT_QUALITY_SCHEMA } from '../../../packages/shall-product/src/contextQuality.js';
import { assessContextQualityFromSqlite } from '../src/contextQualityAdapter.js';
import {
  CONTEXT_QUALITY_REQUIREMENT_SOURCE,
  loadContextQualityRequirements,
} from '../src/contextQualityRequirements.js';
import { V7_CONTEXT_STATE_KEY } from '../src/v7ContextBackup.js';
import {
  CONTEXT_QUALITY_ROUTE_ERROR_CODES,
  CONTEXT_QUALITY_ROUTE_LIMITATIONS,
  CONTEXT_QUALITY_ROUTE_PATH,
  CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA,
  CONTEXT_QUALITY_ROUTE_VERSION,
} from '../src/contextQualityRoute.js';
import { createV7ContextQualityReader } from '../src/v7ContextQualityWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const SENTINEL = 'W438_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED';
const PRIVATE_EMAIL = 'w438-private-owner@example.invalid';
const PRIVATE_NAME = 'W438 PRIVATE OWNER NAME';
const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W438';
const ATTACK_WORKSPACE = 'ATTACKER_WORKSPACE_ID_W438';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W438/private.db';

const CLIENT_ID = '1234567890-w438test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w438', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4381', email: 'w438-owner@example.invalid', email_verified: true,
  name: 'W438 Owner', picture: 'https://example.invalid/w438-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-4382', email: 'w438-second@example.invalid', email_verified: true,
  name: 'W438 Second', picture: 'https://example.invalid/w438-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w438-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w438-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w438-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime per test: temp SQLite FILE (or ':memory:'), temp
 * dataDir, autoStartScheduler:false, the gated loopback IdP, a verified owner
 * session and an optional real signed-in non-owner account in the tenant.
 */
async function withRuntime(run, { nonowner = false, dbPath = null } = {}) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w438-p108-'));
    const clock = { now: NOW };
    const runtimeDbPath = dbPath ?? join(dir, 'runtime.sqlite');
    runtime = createApp({
      dbPath: runtimeDbPath, dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    let second = null;
    if (nonowner) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w438_second', ?, 'W438 Second Org')")
        .run(ownerRow.tenant_id);
      db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w438_second', ?, ?, 'W438 Second', 'org_owner', 'active')")
        .run(ownerRow.tenant_id, SECOND_USER.email);
      db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w438_second', 'u_w438_second', 'org_owner')").run();
      db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w438_second', 'o_w438_second', 'W438 Second Workspace')").run();
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w438_second' });
      second = await signIn(app, { params: { test_user: '1' } });
    }

    const ownerApi = clientFor(app, owner.cookie);
    const secondApi = second ? clientFor(app, second.cookie) : null;
    const anonymousApi = clientFor(app, null);
    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      dbPath: runtimeDbPath, owner, ownerApi, second, secondApi, anonymousApi,
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started or already stopped */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

function ok(response, label = 'request') {
  assert.ok(response.status >= 200 && response.status < 300,
    `${label}: expected 2xx, got ${response.status} ${String(response.text).slice(0, 700)}`);
  return response.body;
}

function stateRow(runtime) {
  const row = runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?')
    .get(V7_CONTEXT_STATE_KEY);
  return row ? { valueJson: row.value_json, updatedAt: row.updated_at } : null;
}

function workforceSnapshot(runtime) {
  return runtime.db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

async function seedContext(runtime, owner, clock) {
  const { app, bootstrap } = runtime;
  const project = ok(await appRequest(app, 'POST', '/api/v1/projects', {
    workspaceId: bootstrap.workspaceId, name: 'W438 synthetic context quality project',
  }, owner.cookie), 'create project').project;
  const create = async (id, over) => {
    const body = {
      id, layer: 'project_knowledge', category: 'decision', scope: { projectId: project.id },
      approved: true, pinned: false, ...over,
    };
    const result = ok(await appRequest(app, 'POST', '/api/v1/v7/context/entries', body, owner.cookie),
      `create context entry ${id}`);
    assert.equal(result.entry.id, id);
  };
  await create('ctx-outdated', {
    topic: 'outdated-topic', title: `${SENTINEL}_TITLE`, content: `${SENTINEL}_BODY`,
    reviewAt: iso(clock.now - 2 * DAY), reviewIntervalDays: 30,
  });
  await create('ctx-missing-topic', {
    title: 'W438 missing topic title', content: 'W438 missing topic body',
  });
  return project;
}

async function appRequest(app, method, path, body, cookie) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  const init = { method, headers };
  if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, body: json, text, headers: res.headers };
}

// ===========================================================================
// T1 — real owner GET: real report/provenance/limitations/correctionRoutes
// ===========================================================================
test('W438 owner GET is wired: real persisted state -> real report, provenance, limitations and correction routes; no content leak and no write in the context state row', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const beforeRow = stateRow(runtime);
    const beforeWorkforce = workforceSnapshot(runtime);
    assert.ok(beforeRow, 'real persisted v7.context.state.v1 row exists');

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 200, `owner GET failed: ${res.text.slice(0, 500)}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-type')?.includes('application/json'));
    const body = res.body;
    assert.deepEqual(Object.keys(body).sort(), [
      'actor', 'adapter', 'autoApply', 'correctionRoutes', 'limitations', 'provenance',
      'readOnly', 'report', 'route', 'schema', 'version',
    ]);
    assert.equal(body.schema, CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA);
    assert.equal(body.version, CONTEXT_QUALITY_ROUTE_VERSION);
    assert.deepEqual(body.route, { method: 'GET', path: CONTEXT_QUALITY_ROUTE_PATH });
    assert.equal(body.readOnly, true);
    assert.equal(body.autoApply, false);
    assert.deepEqual(body.limitations, CONTEXT_QUALITY_ROUTE_LIMITATIONS);
    assert.equal(body.actor.source, 'verified_session');
    assert.ok(typeof body.actor.userId === 'string' && body.actor.userId.length > 0);
    assert.ok(typeof body.actor.accountId === 'string' && body.actor.accountId.length > 0);
    assert.equal(body.adapter.schema, 'shall.contextQualityAdapter.v1');
    assert.equal(body.adapter.version, 1);
    assert.equal(body.report.schema, CONTEXT_QUALITY_SCHEMA);
    assert.equal(body.provenance.schema, 'shall.contextQualityAdapter.provenance.v1');
    assert.equal(body.provenance.state.digestVerified, true);

    // The response is exactly the real adapter bundle for the persisted state
    // plus the persisted requirement observation and the injected app clock
    // (T0), not a fabricated or clock-less report.
    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.total, 0, 'this fixture seeds no prompt requirement');
    const direct = assessContextQualityFromSqlite(dbPath, {
      currentRequirements: observation.requirements,
      requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: clock.now });
    assert.deepEqual(body.report, direct.report);
    assert.deepEqual(body.provenance, direct.provenance);
    assert.deepEqual(body.correctionRoutes, direct.correctionRoutes);
    assert.equal(body.provenance.requirements.observed, true, 'the wired reader observed the requirement table');
    assert.equal(body.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.equal(body.provenance.requirements.total, 0);
    assert.ok(body.report.corrections.length > 0, 'seed produces real corrections');
    assert.equal(body.correctionRoutes.length, body.report.corrections.length);
    assert.ok(body.correctionRoutes.some((hint) => hint.action === 'review' && hint.reason === 'review_overdue'));
    assert.ok(body.correctionRoutes.every((hint) => hint.requiresOwnerAction === true && hint.autoApply === false));
    assert.equal(JSON.stringify(body).includes('W438_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED'), false,
      'raw context content must never reach the report');
    assert.equal(res.text.includes('W438_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED'), false);
    assert.equal(res.text.includes(PRIVATE_EMAIL), false);
    assert.equal(res.text.includes(PRIVATE_NAME), false);

    // Read-only: own state row and every workforce_settings row are unchanged.
    assert.deepEqual(stateRow(runtime), beforeRow, 'context state row bytes/updated_at must not change');
    assert.deepEqual(workforceSnapshot(runtime), beforeWorkforce, 'no settings row (history) was added or changed');
  });
});

// ===========================================================================
// T2 — auth gate: signed-out 401, signed-in non-owner 403, owner 200
// ===========================================================================
test('W438 auth gate: signed-out 401 auth/not-signed-in, real signed-in non-owner 403 authz/route-not-wired, owner 200', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, secondApi, anonymousApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const before = stateRow(runtime);

    const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    assert.equal(anon.body.report, undefined);
    assert.equal(anon.body.provenance, undefined);

    assert.ok(secondApi, 'a real signed-in non-owner session exists');
    const denied = await secondApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, 'authz/route-not-wired');
    assert.equal(denied.body.report, undefined);
    assert.equal(denied.text.includes('corrections'), false);

    const anonPost = await anonymousApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(anonPost.status, 401);
    const deniedPost = await secondApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(deniedPost.status, 403);
    assert.equal(deniedPost.body.code, 'authz/route-not-wired');

    assert.deepEqual(stateRow(runtime), before, 'rejected callers write nothing');
    const allowed = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(allowed.status, 200);
    assert.ok(allowed.body.report);
    assert.deepEqual(stateRow(runtime), before, 'owner quality read writes nothing');
  }, { nonowner: true });
});

// ===========================================================================
// T3 — owner non-GET -> 405 from the handler (central gate must not 404/403)
// ===========================================================================
test('W438 owner non-GET methods are 405 with allow: GET and no report; request path/owner/workspace fields are ignored', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const before = stateRow(runtime);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, CONTEXT_QUALITY_ROUTE_PATH, {
        databasePath: ATTACK_PATH, ownerId: ATTACK_OWNER, workspaceId: ATTACK_WORKSPACE,
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.body.report, undefined);
      assert.equal(res.body.provenance, undefined);
      assert.equal(res.body.correctionRoutes, undefined);
      assert.equal(res.text.includes(ATTACK_PATH), false);
      assert.equal(res.text.includes(ATTACK_OWNER), false);
    }
    const head = await ownerApi.call('HEAD', CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(head.status, 405, 'HEAD is not an allowed method');
    assert.equal(head.headers.get('allow'), 'GET');

    assert.deepEqual(stateRow(runtime), before, '405 responses write nothing');

    // Self-asserted identity headers are refused by the existing w58 guard.
    const identityHeader = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-owner-id': ATTACK_OWNER, 'x-workspace-id': ATTACK_WORKSPACE,
    });
    assert.equal(identityHeader.status, 400);
    assert.equal(identityHeader.body.code, 'principal/self-asserted-identity');
    assert.equal(identityHeader.body.report, undefined);
    assert.equal(identityHeader.body.provenance, undefined);

    // Request-supplied owner/workspace/path/clock fields are never inputs.
    const spoof = await ownerApi.call(
      'GET',
      `${CONTEXT_QUALITY_ROUTE_PATH}?ownerId=${ATTACK_OWNER}&workspaceId=${ATTACK_WORKSPACE}`
        + `&databasePath=${encodeURIComponent(ATTACK_PATH)}&now=1999-01-01T00:00:00.000Z`,
      undefined,
      { 'x-database-path': ATTACK_PATH },
    );
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.equal(spoof.text.includes(ATTACK_OWNER), false);
    assert.equal(spoof.text.includes(ATTACK_WORKSPACE), false);
    assert.equal(spoof.text.includes(ATTACK_PATH), false);
    assert.notEqual(spoof.body.actor.userId, ATTACK_OWNER);
    assert.notEqual(spoof.body.actor.accountId, ATTACK_OWNER);
    const plain = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.deepEqual(spoof.body.report, plain.body.report, 'request fields do not change the report');
    assert.deepEqual(spoof.body.correctionRoutes, plain.body.correctionRoutes);
    assert.deepEqual(stateRow(runtime), before, 'spoofed input write nothing');
  });
});

// ===========================================================================
// T4 — persisted state corruption fails closed with structured 503
// ===========================================================================
test('W438 corrupt persisted state fails closed: malformed JSON and digest mismatch -> 503 state_corrupt, missing state -> 503 state_unavailable; no repair write', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);
    const update = (value) => runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(value, V7_CONTEXT_STATE_KEY);

    update('{not-valid-json');
    const malformedBefore = stateRow(runtime);
    const malformed = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(malformed.status, 503);
    assert.equal(malformed.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(malformed.body.report, undefined);
    assert.equal(malformed.body.provenance, undefined);
    assert.equal(malformed.body.correctionRoutes, undefined);
    assert.equal(malformed.headers.get('cache-control'), 'no-store');
    assert.equal(malformed.text.includes('not-valid-json'), false);
    assert.equal(malformed.text.includes('sqlite'), false);
    assert.deepEqual(stateRow(runtime), malformedBefore, 'a corrupt state must not be "repaired"');

    const tampered = JSON.parse(original.valueJson);
    tampered.digest = sha256('w438-tampered-state-digest');
    assert.notEqual(tampered.digest, original.valueJson.match(/"digest":"([0-9a-f]+)"/)?.[1]);
    update(JSON.stringify(tampered));
    const digestBefore = stateRow(runtime);
    const mismatch = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(mismatch.status, 503);
    assert.equal(mismatch.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(mismatch.body.report, undefined);
    assert.deepEqual(stateRow(runtime), digestBefore);

    runtime.db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(V7_CONTEXT_STATE_KEY);
    const missing = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(missing.status, 503);
    assert.equal(missing.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateUnavailable);
    assert.equal(missing.body.report, undefined);
    assert.equal(missing.text.includes('v7.context.state.v1'), false, 'internal state key is not echoed');

    // Restoring valid persisted state makes the same route healthy again.
    runtime.db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(V7_CONTEXT_STATE_KEY, original.valueJson, original.updatedAt);
    const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(restored.status, 200);
    assert.ok(restored.body.report);
  });
});

// ===========================================================================
// T4b — SW-444: every corrupt persisted state shape is 503 state_corrupt
// ===========================================================================
test('W444 corrupt persisted state fails closed as 503 state_corrupt, never 500: malformed digest, invalid entry, duplicate id, invalid scope; auth 401 and owner non-GET 405 are unchanged', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, anonymousApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);
    const update = (value) => runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(value, V7_CONTEXT_STATE_KEY);

    const expectCorrupt = async (label) => {
      const before = stateRow(runtime);
      const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
      assert.equal(res.status, 503, `${label}: expected 503, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, `${label}: code`);
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error'], `${label}: fixed error shape`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.body.report, undefined);
      assert.deepEqual(stateRow(runtime), before, `${label}: corrupt state must not be repaired`);
      return res;
    };
    const cloneOriginal = () => JSON.parse(original.valueJson);
    const resign = (value) => {
      value.digest = sha256(contextStableStringify(value.managerState));
      return value;
    };

    // A malformed stored digest (not 64 lowercase hex) was 500 internal_error
    // before SW-444; it is corrupt persisted state.
    const malformedDigest = cloneOriginal();
    malformedDigest.digest = 'W444-not-a-64-hex-digest';
    update(JSON.stringify(malformedDigest));
    const malformedRes = await expectCorrupt('malformed digest');
    assert.equal(malformedRes.text.includes('W444-not-a-64-hex-digest'), false);
    assert.equal(malformedRes.text.includes('digest'), false);

    // Valid canonical digest over a persisted state the pure assessor rejects.
    const invalidEntry = cloneOriginal();
    invalidEntry.managerState.entries[0].status = 'W444-not-a-status';
    update(JSON.stringify(resign(invalidEntry)));
    const invalidEntryRes = await expectCorrupt('invalid entry status');
    assert.equal(invalidEntryRes.text.includes('W444-not-a-status'), false);

    const duplicateEntry = cloneOriginal();
    duplicateEntry.managerState.entries[1].id = duplicateEntry.managerState.entries[0].id;
    update(JSON.stringify(resign(duplicateEntry)));
    await expectCorrupt('duplicate entry id');

    const invalidScope = cloneOriginal();
    invalidScope.managerState.entries[0].scope = {};
    update(JSON.stringify(resign(invalidScope)));
    await expectCorrupt('invalid scope');

    // Auth/method checks still precede any read while the state is corrupt.
    const anonymous = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, 'auth/not-signed-in');
    assert.equal(anonymous.body.report, undefined);
    assert.equal(anonymous.body.code === CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, false);
    const ownerPost = await ownerApi.call('POST', CONTEXT_QUALITY_ROUTE_PATH, {});
    assert.equal(ownerPost.status, 405);
    assert.equal(ownerPost.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.methodNotAllowed);
    assert.equal(ownerPost.headers.get('allow'), 'GET');
    assert.equal(ownerPost.body.report, undefined);

    // Restoring the original persisted state makes the same route healthy again.
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(original.valueJson, V7_CONTEXT_STATE_KEY);
    const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assert.ok(restored.body.report);
  });
});

// ===========================================================================
// T5 — in-memory runtime uses the same persisted state via SELECT-only handle
// ===========================================================================
test('W438 in-memory runtime (:memory:) reads the real context state through the memory adapter branch; owner 200, non-owner 403, state unchanged', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, secondApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const before = stateRow(runtime);
    assert.ok(before);

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.autoApply, false);
    assert.equal(res.body.provenance.state.digestVerified, true);
    assert.deepEqual(res.body.limitations, CONTEXT_QUALITY_ROUTE_LIMITATIONS);
    assert.ok(res.body.report.corrections.length > 0);
    assert.equal(res.body.correctionRoutes.length, res.body.report.corrections.length);
    assert.equal(res.text.includes('W438_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED'), false);
    assert.deepEqual(stateRow(runtime), before, 'memory GET writes nothing');

    const denied = await secondApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.report, undefined);
  }, { dbPath: ':memory:', nonowner: true });
});

// ===========================================================================
// T6 — the helper's file reader is strictly read-only (no WAL/file byte change)
// ===========================================================================
test('W438 the wired reader opens the SQLite file read-only: repeated reads leave db and wal bytes unchanged', async () => {
  await withRuntime(async ({ runtime, owner, dbPath, clock }) => {
    await seedContext(runtime, owner, clock);
    runtime.db.close();
    const beforeDb = sha256(readFileSync(dbPath));
    const walPath = `${dbPath}-wal`;
    const walBytes = () => {
      if (!existsSync(walPath)) return null;
      const bytes = readFileSync(walPath);
      return bytes.length === 0 ? null : sha256(bytes);
    };
    const beforeWal = walBytes();
    const reader = createV7ContextQualityReader({
      databasePath: dbPath, db: null, now: () => clock.now,
    });
    const first = reader();
    const second = reader();
    assert.deepEqual(second, first, 'repeated read-only loads are stable');
    assert.equal(first.report.corrections.length > 0, true);
    assert.equal(sha256(readFileSync(dbPath)), beforeDb, 'database file bytes must be unchanged');
    assert.equal(walBytes(), beforeWal, 'wal data bytes must be unchanged');
  });
});

// ===========================================================================
// T7 — scope + wiring guard (app.js line budget and no request-derived inputs)
// ===========================================================================
test('W438 wiring is minimal and additive: app.js stays under budget, registers once, and derives only server values', () => {
  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.ok(lines < 16382, `app.js line budget: ${lines} < 16382`);
  assert.equal((appSource.match(/registerV7ContextQualityRoute\(app/g) ?? []).length, 1,
    'the Context Quality route is registered exactly once');
  assert.ok(appSource.includes("from './v7ContextQualityWiring.js'"));
  assert.ok(appSource.includes('registerV7ContextQualityRoute(app, { databasePath, db, now: v7NowFn, isOwner: authIsInstanceOwner })'));

  const helper = readFileSync(join(HERE, '../src/v7ContextQualityWiring.js'), 'utf8');
  const helperCode = helper.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(helper.includes("databasePath === ':memory:'"));
  assert.ok(helper.includes('loadPersistedContextState(db)'));
  assert.ok(helper.includes('openContextQualitySqliteReadOnly(databasePath)'));
  assert.ok(helper.includes('loadContextQualityRequirements(db)'));
  assert.ok(helper.includes('clock: now'));
  assert.equal(helperCode.includes('Date.now'), false, 'the wiring never invents a clock');
  assert.equal(/c\.req\b|requestRecord|\.req\.query|\.req\.header/.test(helperCode), false,
    'the wiring never reads request fields');
  assert.equal(/writeFile|appendFile|mkdirSync|renameSync|unlinkSync|createWriteStream/.test(helperCode), false);
  assert.equal(readFileSync(join(HERE, '../src/v3-client.js'), 'utf8').includes('v3-v7-context-quality-refresh'), true,
    'the owner-only on-demand Context Quality UI is wired after SW-457');
});

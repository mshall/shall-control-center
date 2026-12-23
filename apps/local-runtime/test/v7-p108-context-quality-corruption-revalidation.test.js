// V7.1 P1-08 / SW-451 / R05 — INDEPENDENT re-validation of the SW-444
// corrupt-state classification fix on the real wired owner-only Context
// Quality route (GET /api/v1/v7/context/quality) and of the SW-446 findings
// F1/F2/F3.
//
// This file is self-contained and independent of the SW-444, SW-446 and SW-438
// tests. Each test boots its own real runtime: a temp SQLite FILE through all
// migrations, a temp dataDir, the gated loopback test IdP, a verified instance
// owner and a real signed-in non-owner OBSERVER. Context entries are created
// only through the real HTTP routes, and a prompt requirement through the real
// prompt-requirements route. Every route assertion goes through the real
// createApp route via in-process `app.request()`.
//
// Scope: NEW test file only (plus the NEW handoff + NEW evidence JSON).
// No source, doc, migration, dependency or lockfile is modified.
// The only socket is the loopback test IdP; no provider, external network,
// browser, real owner data or secret is used. Every value is synthetic.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  readFileSync, rmSync, mkdtempSync, symlinkSync, unlinkSync, writeFileSync, existsSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { contextStableStringify } from '../../../packages/shall-product/src/contextManager.js';
import {
  assessContextQualityFromSqlite,
  buildContextQualityBundle,
  loadPersistedContextState,
} from '../src/contextQualityAdapter.js';
import { promptCurrentRequirements } from '../src/contextPrompt.js';
import { V7_CONTEXT_STATE_KEY } from '../src/v7ContextBackup.js';
import {
  CONTEXT_QUALITY_ROUTE_ERROR_CODES,
  CONTEXT_QUALITY_ROUTE_LIMITATIONS,
  CONTEXT_QUALITY_ROUTE_PATH,
  CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA,
  CONTEXT_QUALITY_ROUTE_VERSION,
} from '../src/contextQualityRoute.js';
import { createV7ContextQualityReader } from '../src/v7ContextQualityWiring.js';
import {
  CONTEXT_QUALITY_REQUIREMENT_SOURCE,
  loadContextQualityRequirements,
} from '../src/contextQualityRequirements.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

// Synthetic sentinels: none of these may ever appear in a response or artifact.
const SENTINEL = 'W451_SENTINEL_RAW_CONTEXT_BODY_MUST_NOT_BE_ECHOED';
const SENTINEL_TITLE = 'W451_SENTINEL_RAW_CONTEXT_TITLE_MUST_NOT_BE_ECHOED';
const REQUIREMENT_TEXT = 'W451_SENTINEL_REQUIREMENT_WORDING_MUST_NOT_BE_ECHOED';
const PRIVATE_EMAIL = 'w451-private-owner@example.invalid';
const PRIVATE_NAME = 'W451 PRIVATE OWNER NAME';
const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W451';
const ATTACK_WORKSPACE = 'ATTACKER_WORKSPACE_ID_W451';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W451/private.db';
const MALFORMED_SQLITE_MARKER = 'W451_MALFORMED_NOT_A_SQLITE_MARKER';
const MALFORMED_JSON = '{not-valid-json-W451';
const NOT_HEX_DIGEST = 'W451-not-a-64-hex-digest';
const NOT_A_STATUS = 'W451-not-an-entry-status';

const CLIENT_ID = '1234567890-w451test.apps.googleusercontent.com';
// Synthetic, non-live loopback test IdP secret assembled from parts (never a real secret).
const CLIENT_SECRET = ['w451', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43171/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4511', email: PRIVATE_EMAIL, email_verified: true,
  name: PRIVATE_NAME, picture: 'https://example.invalid/w451-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-observer-4512', email: 'w451-observer@example.invalid', email_verified: true,
  name: 'W451 Observer', picture: 'https://example.invalid/w451-observer.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});
const OBSERVER_USER_ID = 'u_w451_observer';
const OBSERVER_ORG_ID = 'o_w451_observer';
const OBSERVER_WORKSPACE_ID = 'w_w451_observer';

// The fixed corruption response contract from contextQualityRoute.js.
const STATE_CORRUPT_BODY = Object.freeze({
  error: 'context quality is unavailable: persisted context state failed validation',
  code: 'context_quality_route/state_corrupt',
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
  return { cookie: `shall_web_session=${session}`, token: session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w451-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w451-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w451-synthetic-test-identity' },
  });
}

/**
 * Fresh temp runtime per test: temp SQLite FILE (or ':memory:'), temp dataDir,
 * autoStartScheduler:false, the gated loopback IdP, a verified owner session
 * and (optionally) a real signed-in OBSERVER account in the same tenant.
 *
 * `symlinkDb` makes the runtime database path a symlink to a real SQLite file
 * so the malformed-SQLite test can retarget the path AFTER boot: the running
 * app keeps its open connection to the original inode (auth keeps working)
 * while the adapter's new read-only open resolves to the malformed file.
 */
async function withRuntime(run, { observer = false, dbPath = null, symlinkDb = false } = {}) {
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w451-p108-'));
    const clock = { now: NOW };
    let runtimeDbPath;
    if (dbPath === ':memory:') {
      runtimeDbPath = ':memory:';
    } else if (dbPath) {
      runtimeDbPath = dbPath;
    } else if (symlinkDb) {
      const realPath = join(dir, 'real-runtime.sqlite');
      runtimeDbPath = join(dir, 'runtime.sqlite');
      symlinkSync(realPath, runtimeDbPath);
    } else {
      runtimeDbPath = join(dir, 'runtime.sqlite');
    }
    runtime = createApp({
      dbPath: runtimeDbPath, dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    let observerSession = null;
    if (observer) {
      const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
      db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w451_observer', ?, 'W451 Observer Org')")
        .run(ownerRow.tenant_id);
      db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, 'W451 Observer', 'org_owner', 'active')")
        .run(OBSERVER_USER_ID, ownerRow.tenant_id, SECOND_USER.email);
      db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w451_observer', ?, 'org_owner')")
        .run(OBSERVER_USER_ID);
      db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w451_observer', 'o_w451_observer', 'W451 Observer Workspace')")
        .run();
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: OBSERVER_USER_ID });
      // Downgrade to a real read-only observer after identity linking (the link
      // flow requires a legacy org_owner). Update legacy + normalized roles.
      db.prepare("UPDATE users SET role = 'observer' WHERE id = ?").run(OBSERVER_USER_ID);
      db.prepare("UPDATE org_members SET org_role = 'observer' WHERE user_id = ?").run(OBSERVER_USER_ID);
      const account = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(OBSERVER_USER_ID);
      const memberships = db.prepare('SELECT id FROM shall_account_memberships WHERE account_id = ?').all(account.id);
      for (const membership of memberships) {
        db.prepare("UPDATE shall_account_membership_roles SET role = 'observer' WHERE membership_id = ?")
          .run(membership.id);
      }
      observerSession = await signIn(app, { params: { test_user: '1' } });
    }

    const ownerApi = clientFor(app, owner.cookie);
    const observerApi = observerSession ? clientFor(app, observerSession.cookie) : null;
    const anonymousApi = clientFor(app, null);
    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      dbPath: runtimeDbPath, owner, ownerApi, observerSession, observerApi, anonymousApi,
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

function stateRow(runtime) {
  const row = runtime.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?')
    .get(V7_CONTEXT_STATE_KEY);
  return row ? { valueJson: row.value_json, updatedAt: row.updated_at } : null;
}

function workforceSnapshot(runtime) {
  return runtime.db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

/** Whole-table row fingerprint (every table, every column). */
function tableSnapshot(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const out = {};
  for (const name of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    const normalized = rows.map((row) => JSON.stringify(row)).sort();
    out[name] = { rows: rows.length, digest: sha256(normalized.join('\n')) };
  }
  return out;
}

/** Account-session rows minus the auth gate's documented idle heartbeat columns. */
function sessionRowsWithoutHeartbeat(db) {
  return db.prepare('SELECT * FROM shall_account_sessions ORDER BY id').all().map((row) => {
    const copy = { ...row };
    delete copy.last_seen_at;
    delete copy.idle_expires_at;
    return JSON.stringify(copy);
  }).sort();
}

/**
 * Assert every table except shall_account_sessions is unchanged and the
 * session rows only differ in the documented auth-gate heartbeat columns.
 */
function assertNoRouteWrite(beforeTables, beforeSessions, currentDb, label) {
  const afterTables = tableSnapshot(currentDb);
  assert.deepEqual(Object.keys(afterTables), Object.keys(beforeTables), `${label}: table set`);
  for (const name of Object.keys(beforeTables)) {
    if (name === 'shall_account_sessions') continue;
    assert.deepEqual(afterTables[name], beforeTables[name],
      `${label}: table ${name} must be unchanged by the route`);
  }
  assert.deepEqual(sessionRowsWithoutHeartbeat(currentDb), beforeSessions,
    `${label}: only shall_account_sessions.last_seen_at/idle_expires_at may change (auth gate heartbeat)`);
}

function captureBaseline(runtime) {
  return {
    tables: tableSnapshot(runtime.db),
    sessions: sessionRowsWithoutHeartbeat(runtime.db),
    state: stateRow(runtime),
    workforce: workforceSnapshot(runtime),
  };
}

function assertNoWritesSince(runtime, baseline, label) {
  assert.deepEqual(stateRow(runtime), baseline.state, `${label}: state row must be byte-identical`);
  assert.deepEqual(workforceSnapshot(runtime), baseline.workforce,
    `${label}: every workforce_settings row must be unchanged`);
  assertNoRouteWrite(baseline.tables, baseline.sessions, runtime.db, label);
}

async function seedContext(runtime, owner, clock) {
  const { app, bootstrap } = runtime;
  const project = ok(await appRequest(app, 'POST', '/api/v1/projects', {
    workspaceId: bootstrap.workspaceId, name: 'W451 synthetic context quality project',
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
  await create('ctx-w451-outdated', {
    topic: 'outdated-topic', title: `${SENTINEL_TITLE}_OUTDATED`, content: `${SENTINEL}_OUTDATED_BODY`,
    reviewAt: iso(clock.now - 2 * DAY), reviewIntervalDays: 30,
  });
  await create('ctx-w451-missing-topic', {
    title: 'W451 missing topic title', content: 'W451 missing topic body',
  });
  await create('ctx-w451-r1-memory', {
    topic: 'R1', title: `${SENTINEL_TITLE}_R1`, content: `${SENTINEL}_R1_MEMORY_CONFLICT`,
  });
  return project;
}

async function seedRequirement(runtime, owner, clock, project) {
  const { app, db } = runtime;
  const prompt = ok(await appRequest(app, 'POST', '/api/v1/prompts', {
    projectId: project.id, promptText: 'W451 current requirement validation', mode: 'plan',
  }, owner.cookie), 'create prompt');
  assert.equal(typeof prompt.id, 'string');
  const added = await appRequest(app, 'POST', `/api/v1/prompts/${prompt.id}/requirements`, {
    projectId: project.id, requirements: [{ key: 'R1', wording: REQUIREMENT_TEXT }],
  }, owner.cookie);
  assert.equal(added.status, 201, `add requirement failed: ${added.text.slice(0, 500)}`);
  assert.equal(added.body.requirements.length, 1);
  const current = promptCurrentRequirements(db, {
    promptRunId: prompt.id, projectId: project.id, nowIso: iso(clock.now), authorized: true,
  });
  assert.equal(current.length, 1);
  assert.equal(current[0].authorized, true);
  assert.equal(current[0].topic, 'R1');
  assert.equal(current[0].text, REQUIREMENT_TEXT);
  return { prompt, requirement: added.body.requirements[0], current };
}

/**
 * Scenario 1 — intact persisted state: real owner GET 200 with the adapter
 * bundle, auth/method precedence and the negative control that a legitimate
 * owner context write still produces a healthy 200 report (not 503).
 */
test('W451 negative control: intact state owner GET 200 (11-key allowlist, adapter parity, hints, no-store, no writes); signed-out 401, real observer 403, owner POST 405; a legitimate real context write still returns a fresh 200 report', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, observerApi, anonymousApi, clock, dbPath, dir }) => {
    await seedContext(runtime, owner, clock);
    const baseline = captureBaseline(runtime);

    const plain = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(plain.status, 200, plain.text.slice(0, 500));
    assert.equal(plain.headers.get('cache-control'), 'no-store');
    assert.deepEqual(Object.keys(plain.body).sort(), [
      'actor', 'adapter', 'autoApply', 'correctionRoutes', 'limitations', 'provenance',
      'readOnly', 'report', 'route', 'schema', 'version',
    ]);
    assert.equal(plain.body.schema, CONTEXT_QUALITY_ROUTE_RESPONSE_SCHEMA);
    assert.equal(plain.body.version, CONTEXT_QUALITY_ROUTE_VERSION);
    assert.deepEqual(plain.body.route, { method: 'GET', path: CONTEXT_QUALITY_ROUTE_PATH });
    assert.equal(plain.body.readOnly, true);
    assert.equal(plain.body.autoApply, false);
    assert.deepEqual(plain.body.limitations, CONTEXT_QUALITY_ROUTE_LIMITATIONS);
    assert.equal(plain.body.actor.source, 'verified_session');
    assert.equal(plain.body.actor.userId, runtime.bootstrap.owner.id);
    assert.equal(plain.body.adapter.schema, 'shall.contextQualityAdapter.v1');
    assert.equal(plain.body.provenance.state.digestVerified, true);
    assert.match(plain.body.report.digest, /^sha256:[0-9a-f]{64}$/);

    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.total, 0);
    const direct = assessContextQualityFromSqlite(dbPath, {
      currentRequirements: observation.requirements,
      requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: clock.now });
    assert.deepEqual(plain.body.report, direct.report);
    assert.deepEqual(plain.body.provenance, direct.provenance);
    assert.deepEqual(plain.body.correctionRoutes, direct.correctionRoutes);
    assert.equal(plain.body.provenance.requirements.observed, true);
    assert.equal(plain.body.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.ok(plain.body.report.corrections.length >= 2);
    assert.equal(plain.body.correctionRoutes.length, plain.body.report.corrections.length);
    const reasons = new Set(plain.body.correctionRoutes.map((hint) => hint.reason));
    assert.ok(reasons.has('review_overdue'));
    assert.ok(reasons.has('missing_topic'));
    for (const hint of plain.body.correctionRoutes) {
      assert.equal(hint.requiresOwnerAction, true);
      assert.equal(hint.autoApply, false);
    }
    for (const marker of [
      SENTINEL, SENTINEL_TITLE, REQUIREMENT_TEXT, ATTACK_PATH, PRIVATE_EMAIL, PRIVATE_NAME,
      CLIENT_SECRET, CLIENT_ID, dir, dbPath,
    ]) {
      assert.equal(plain.text.includes(marker), false, `response must not contain ${marker}`);
    }
    assertNoWritesSince(runtime, baseline, 'owner 200 read');

    // Auth/method precedence controls with intact state.
    const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    assert.equal(anon.headers.get('cache-control'), 'no-store');
    assert.equal(anon.body.report, undefined);
    const observerGet = await observerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(observerGet.status, 403);
    assert.equal(observerGet.body.code, 'authz/route-not-wired');
    assert.equal(observerGet.body.report, undefined);
    const observerPost = await observerApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(observerPost.status, 403);
    assert.equal(observerPost.body.code, 'authz/route-not-wired');
    const anonPost = await anonymousApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(anonPost.status, 401);
    const ownerPost = await ownerApi.call('POST', CONTEXT_QUALITY_ROUTE_PATH, {
      ownerId: ATTACK_OWNER, databasePath: ATTACK_PATH,
    });
    assert.equal(ownerPost.status, 405);
    assert.equal(ownerPost.body.code, 'context_quality_route/method_not_allowed');
    assert.equal(ownerPost.headers.get('allow'), 'GET');
    assert.deepEqual(Object.keys(ownerPost.body).sort(), ['code', 'error']);
    assert.equal(ownerPost.text.includes(ATTACK_OWNER), false);
    assert.equal(ownerPost.text.includes(ATTACK_PATH), false);
    assertNoWritesSince(runtime, baseline, 'auth 401/403 and owner 405 controls');

    // The observer is a real signed-in observer, not an unauthenticated caller.
    const me = await observerApi.get('/api/v1/auth/me');
    assert.equal(me.status, 200, me.text.slice(0, 300));
    assert.equal(me.body.signedIn, true);
    assert.equal(me.body.isInstanceOwner, false);
    assert.equal(me.body.principal.userId, OBSERVER_USER_ID);
    assert.ok(me.body.principal.roles.includes('observer'));
    const ownerMe = await ownerApi.get('/api/v1/auth/me');
    assert.equal(ownerMe.status, 200);
    assert.equal(ownerMe.body.isInstanceOwner, true);

    // Legitimate state change through the real owner HTTP API (new entry,
    // digest recomputed by the ContextManager) must still be a healthy 200.
    const project = runtime.db.prepare('SELECT id FROM projects ORDER BY created_at DESC LIMIT 1').get();
    const created = await appRequest(runtime.app, 'POST', '/api/v1/v7/context/entries', {
      id: 'ctx-w451-legitimate', layer: 'project_knowledge', category: 'decision',
      scope: { projectId: project.id }, approved: true, pinned: false,
      title: 'W451 legitimate entry', content: 'W451 legitimate entry body',
    }, owner.cookie);
    assert.ok([200, 201].includes(created.status), created.text.slice(0, 300));
    const afterLegit = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(afterLegit.status, 200, afterLegit.text.slice(0, 300));
    assert.notEqual(afterLegit.body.report.digest, plain.body.report.digest,
      'legitimate changed state yields a fresh report, not 503');
    assert.equal(afterLegit.body.report.summary.entries, plain.body.report.summary.entries + 1);
    assert.equal(afterLegit.headers.get('cache-control'), 'no-store');
  }, { observer: true });
});

/**
 * Scenario 2 — the persisted-state corruption matrix. Each shape is applied
 * to the real state row; the adapter error code is checked, then the real
 * owner GET must be exactly 503 state_corrupt with the fixed body. The state
 * row bytes must be unchanged (no repair write), every non-session table and
 * all settings rows identical, signed-out stays 401, owner POST stays 405,
 * and restoring the exact original row returns 200.
 */
test('W451 corrupt state matrix: malformed JSON, non-64-hex digest, valid-hex wrong digest, invalid entry status, duplicate id and unknown scope (rehashed) all -> owner GET 503 state_corrupt exact fixed body, no path/report leak, state row bytes unchanged, 401/405 precedence, restore 200', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, anonymousApi, clock, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);
    const originalDoc = JSON.parse(original.valueJson);
    assert.match(originalDoc.digest, /^[0-9a-f]{64}$/);
    assert.ok(Array.isArray(originalDoc.managerState.entries));
    assert.ok(originalDoc.managerState.entries.length >= 2, 'two entries are needed for duplicate id');
    const baseline = captureBaseline(runtime);
    const healthy = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(healthy.status, 200, healthy.text.slice(0, 300));
    const baselineBody = healthy.body;

    const restoreOriginal = () => {
      runtime.db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?')
        .run(original.valueJson, original.updatedAt, V7_CONTEXT_STATE_KEY);
    };
    const update = (value) => runtime.db.prepare(
      'UPDATE workforce_settings SET value_json = ? WHERE key = ?',
    ).run(value, V7_CONTEXT_STATE_KEY);
    const clone = () => JSON.parse(original.valueJson);
    const resign = (value) => {
      value.digest = sha256(contextStableStringify(value.managerState));
      return value;
    };

    // Each shape: label, how to build the tampered state JSON, and the exact
    // adapter error code the route must classify as state_corrupt.
    const shapes = [
      {
        label: 'malformed JSON',
        adapterCode: 'context_quality/state_invalid_json',
        tamper: () => MALFORMED_JSON,
      },
      {
        label: 'non-64-hex digest (SW-446 F1)',
        adapterCode: 'context_quality/invalid_state_digest',
        tamper: () => {
          const doc = clone();
          doc.digest = NOT_HEX_DIGEST;
          return JSON.stringify(doc);
        },
      },
      {
        label: 'valid-hex wrong digest',
        adapterCode: 'context_quality/state_digest_mismatch',
        tamper: () => {
          const doc = clone();
          doc.digest = sha256('w451-tampered-state-digest');
          assert.match(doc.digest, /^[0-9a-f]{64}$/);
          assert.notEqual(doc.digest, originalDoc.digest);
          return JSON.stringify(doc);
        },
      },
      {
        label: 'invalid entry status (canonical digest rehashed)',
        adapterCode: 'contextQuality/invalid-entry',
        tamper: () => {
          const doc = clone();
          doc.managerState.entries[0].status = NOT_A_STATUS;
          return JSON.stringify(resign(doc));
        },
      },
      {
        label: 'duplicate entry id (canonical digest rehashed)',
        adapterCode: 'contextQuality/duplicate-entry-id',
        tamper: () => {
          const doc = clone();
          doc.managerState.entries[1].id = doc.managerState.entries[0].id;
          return JSON.stringify(resign(doc));
        },
      },
      {
        label: 'unknown/invalid entry scope (canonical digest rehashed)',
        adapterCode: 'contextQuality/invalid-scope',
        tamper: () => {
          const doc = clone();
          doc.managerState.entries[0].scope = null;
          return JSON.stringify(resign(doc));
        },
      },
    ];

    for (const shape of shapes) {
      update(shape.tamper());
      const tamperedRow = stateRow(runtime);
      assert.notEqual(tamperedRow.valueJson, original.valueJson, `${shape.label}: row really changed`);

      // The adapter emits the distinct typed code for this shape (so the
      // route classification is what is under test, not a generic failure).
      let adapterCode = null;
      try {
        assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
      } catch (error) {
        adapterCode = error?.code ?? null;
      }
      assert.equal(adapterCode, shape.adapterCode, `${shape.label}: adapter error code`);

      // Snapshot AFTER the tamper write, BEFORE the route request.
      const beforeTables = tableSnapshot(runtime.db);
      const beforeSessions = sessionRowsWithoutHeartbeat(runtime.db);
      const beforeRow = stateRow(runtime);
      const beforeWorkforce = workforceSnapshot(runtime);
      const beforeHash = sha256(beforeRow.valueJson);

      const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
      assert.equal(res.status, 503, `${shape.label}: expected 503, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.ok(res.headers.get('content-type')?.includes('application/json'));
      assert.deepEqual(res.body, STATE_CORRUPT_BODY, `${shape.label}: exact fixed corrupt body`);
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error'], `${shape.label}: only code+error`);
      assert.equal(res.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt);
      assert.equal(res.body.report, undefined);
      assert.equal(res.body.provenance, undefined);
      assert.equal(res.body.correctionRoutes, undefined);
      assert.equal(res.body.limitations, undefined);
      for (const marker of [
        SENTINEL, SENTINEL_TITLE, NOT_HEX_DIGEST, NOT_A_STATUS, MALFORMED_JSON,
        'w451-tampered-state-digest', 'workforce_settings', V7_CONTEXT_STATE_KEY,
        'not a database', 'SQLITE_ERROR', 'managerState', 'entries',
        'digest', 'sqlite', 'W451-not', PRIVATE_EMAIL, PRIVATE_NAME, CLIENT_SECRET,
      ]) {
        assert.equal(res.text.includes(marker), false,
          `${shape.label}: corrupt response must not contain ${marker}`);
      }
      assert.equal(res.text.includes(dbPath), false);

      // No repair write / no side effect: the state row bytes and updated_at
      // are identical, every workforce_settings row is identical, and every
      // non-session table's full row digest is identical.
      assert.deepEqual(stateRow(runtime), beforeRow,
        `${shape.label}: state row bytes/updated_at must be identical after the corrupt GET`);
      assert.equal(sha256(stateRow(runtime).valueJson), beforeHash,
        `${shape.label}: persisted state bytes must not be repaired or rewritten`);
      assert.deepEqual(workforceSnapshot(runtime), beforeWorkforce,
        `${shape.label}: no workforce_settings row added or changed`);
      assertNoRouteWrite(beforeTables, beforeSessions, runtime.db, shape.label);

      // Auth and method checks still precede the corrupt read.
      const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
      assert.equal(anon.status, 401, `${shape.label}: signed-out GET stays 401`);
      assert.equal(anon.body.code, 'auth/not-signed-in');
      assert.equal(anon.body.code === CONTEXT_QUALITY_ROUTE_ERROR_CODES.stateCorrupt, false);
      assert.equal(anon.body.report, undefined);
      const post = await ownerApi.call('POST', CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
      assert.equal(post.status, 405, `${shape.label}: owner POST stays 405`);
      assert.equal(post.body.code, 'context_quality_route/method_not_allowed');
      assert.equal(post.headers.get('allow'), 'GET');
      assert.equal(post.body.report, undefined);
      assert.deepEqual(stateRow(runtime), beforeRow,
        `${shape.label}: 401/405 must not modify corrupt state either`);

      // Restoring the exact original row makes the same route healthy again.
      restoreOriginal();
      const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
      assert.equal(restored.status, 200, `${shape.label}: restore must yield 200: ${restored.text.slice(0, 300)}`);
      assert.deepEqual(restored.body.report, baselineBody.report, `${shape.label}: restored report is the baseline report`);
      assert.deepEqual(restored.body.provenance, baselineBody.provenance);
      assert.deepEqual(restored.body.correctionRoutes, baselineBody.correctionRoutes);
      assert.deepEqual(restored.body.actor, baselineBody.actor);
      assert.equal(restored.headers.get('cache-control'), 'no-store');
      assert.equal(restored.body.report.currentRequirements.length, 0);
    }

    // Baseline sanity after the whole matrix: exact original baseline report
    // is reproducible and the persisted row is the original one.
    restoreOriginal();
    assert.deepEqual(stateRow(runtime), original);
    const final = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(final.status, 200);
    assert.deepEqual(final.body.report, baselineBody.report);
  }, { observer: true });
});

/**
 * Scenario 3 — SW-446 F1 is fixed: the malformed digest shape specifically
 * emits context_quality/invalid_state_digest, is in STATE_CORRUPT_CODES, and
 * returns 503 state_corrupt (never 500 internal_error), with the same exact
 * fail-closed body, no echo, no write, and restore 200.
 */
test('W451 F1 fixed: non-64-hex persisted digest emits context_quality/invalid_state_digest, STATE_CORRUPT_CODES includes it, owner GET -> 503 state_corrupt (not 500 internal_error), exact fixed body, no digest echo, no write, restore 200', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const healthy = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(healthy.status, 200, healthy.text.slice(0, 300));
    const baselineReport = healthy.body.report;
    const original = stateRow(runtime);
    assert.ok(original);
    const doc = JSON.parse(original.valueJson);
    doc.digest = NOT_HEX_DIGEST;
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(doc), V7_CONTEXT_STATE_KEY);
    const before = stateRow(runtime);

    let adapterCode = null;
    try {
      assessContextQualityFromSqlite(dbPath, {}, { now: clock.now });
    } catch (error) {
      adapterCode = error?.code ?? null;
    }
    assert.equal(adapterCode, 'context_quality/invalid_state_digest');

    // The SW-444 whitelist really contains the code on this base.
    const routeSource = readFileSync(join(HERE, '../src/contextQualityRoute.js'), 'utf8');
    const whitelist = routeSource.match(/const STATE_CORRUPT_CODES = new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(whitelist, 'STATE_CORRUPT_CODES must exist in contextQualityRoute.js');
    for (const code of [
      'context_quality/state_invalid_json', 'context_quality/state_digest_mismatch',
      'context_quality/invalid_state_digest', 'context_quality/unsupported_state_schema',
      'context_quality/invalid_state', 'contextQuality/invalid-entry',
      'contextQuality/duplicate-entry-id', 'contextQuality/invalid-scope',
    ]) {
      assert.ok(whitelist[1].includes(`'${code}'`), `STATE_CORRUPT_CODES must include ${code}`);
    }
    assert.equal(routeSource.includes('SQLITE_CORRUPTION_MESSAGE'), true,
      'the SW-444 SQLite driver-message classification exists');
    assert.equal(routeSource.includes('/not a database|database disk image is malformed|malformed database schema|file is encrypted/i'),
      true, 'the SQLite corruption message regex exists');
    // The three persisted-entry codes are no longer configuration codes.
    const config = routeSource.match(/const CONFIGURATION_CODES = new Set\(\[([\s\S]*?)\]\)/);
    assert.ok(config);
    for (const code of ['contextQuality/invalid-entry', 'contextQuality/duplicate-entry-id', 'contextQuality/invalid-scope']) {
      assert.equal(config[1].includes(code), false, `${code} must not be a configuration code`);
    }

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 503, `malformed digest must be 503, got ${res.status} ${res.text.slice(0, 200)}`);
    assert.notEqual(res.status, 500, 'the pre-w444 500 internal_error must be gone');
    assert.equal(res.body.code, 'context_quality_route/state_corrupt');
    assert.notEqual(res.body.code, 'context_quality_route/internal_error');
    assert.deepEqual(res.body, STATE_CORRUPT_BODY);
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.text.includes(NOT_HEX_DIGEST), false, 'stored digest is never echoed');
    assert.equal(res.text.includes('digest'), false);
    assert.equal(res.body.report, undefined);
    assert.deepEqual(stateRow(runtime), before, 'no repair write on the invalid digest path');

    // Restore the exact original state -> 200.
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?')
      .run(original.valueJson, original.updatedAt, V7_CONTEXT_STATE_KEY);
    const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assert.deepEqual(restored.body.report, baselineReport);
  });
});

/**
 * Scenario 4 — malformed SQLite file. The runtime's database path is a
 * symlink to a real SQLite file; after boot/seeding the symlink is retargeted
 * to a garbage non-SQLite file. The running app keeps its open handle to the
 * original inode (auth still resolves) while the adapter's fresh read-only
 * open resolves to the malformed file -> 503 state_corrupt.
 */
test('W451 malformed SQLite file: retargeted runtime DB path (not a database) -> owner GET 503 state_corrupt exact fixed body, no path/driver-text leak, corrupt file bytes unchanged, 401/403/405 still precede the read, retarget back restores 200', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, observerApi, anonymousApi, clock, dir, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);

    const runtimeDbPath = dbPath;
    const realDbPath = join(dir, 'real-runtime.sqlite');
    assert.equal(existsSync(realDbPath), true, 'real sqlite target exists');
    const baseline = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(baseline.status, 200, baseline.text.slice(0, 300));
    const baselineReport = baseline.body.report;

    // A garbage file that is definitely not a SQLite database.
    const garbagePath = join(dir, 'malformed-not-a-database.bin');
    const garbage = Buffer.concat([
      Buffer.from(`${MALFORMED_SQLITE_MARKER} W451 malformed sqlite file `),
      Buffer.alloc(8192, 0x41),
    ]);
    writeFileSync(garbagePath, garbage);
    const garbageHash = sha256(garbage);

    // Retarget the symlink AFTER boot: the existing app connection is bound
    // to the original inode; the adapter opens the path fresh on each read.
    unlinkSync(runtimeDbPath);
    symlinkSync(garbagePath, runtimeDbPath);

    const beforeTables = tableSnapshot(runtime.db);
    const beforeSessions = sessionRowsWithoutHeartbeat(runtime.db);
    const beforeRow = stateRow(runtime);

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 503, `malformed sqlite must be 503, got ${res.status} ${res.text.slice(0, 300)}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(res.body, STATE_CORRUPT_BODY, 'malformed sqlite must be state_corrupt');
    assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
    for (const marker of [
      'not a database', 'SQLITE', 'malformed', MALFORMED_SQLITE_MARKER,
      dir, runtimeDbPath, garbagePath, 'runtime.sqlite', 'workforce_settings',
      SENTINEL, SENTINEL_TITLE, PRIVATE_EMAIL, PRIVATE_NAME, CLIENT_SECRET,
    ]) {
      assert.equal(res.text.includes(marker), false, `malformed sqlite response must not contain ${marker}`);
    }
    assert.deepEqual(stateRow(runtime), beforeRow, 'state row bytes unchanged');
    assert.equal(sha256(readFileSync(garbagePath)), garbageHash,
      'the malformed SQLite file bytes must remain byte-identical after the request');
    assertNoRouteWrite(beforeTables, beforeSessions, runtime.db, 'malformed SQLite owner GET');

    // Auth/method checks still work through the original open connection.
    const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    assert.equal(anon.body.report, undefined);
    const observerGet = await observerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(observerGet.status, 403);
    assert.equal(observerGet.body.code, 'authz/route-not-wired');
    const ownerPost = await ownerApi.call('POST', CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(ownerPost.status, 405);
    assert.equal(ownerPost.body.code, 'context_quality_route/method_not_allowed');
    assert.equal(ownerPost.headers.get('allow'), 'GET');
    assert.equal(sha256(readFileSync(garbagePath)), garbageHash,
      '401/403/405 must not touch the malformed SQLite file either');

    // Retarget back to the original SQLite file -> healthy 200 again.
    unlinkSync(runtimeDbPath);
    symlinkSync(realDbPath, runtimeDbPath);
    const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assert.deepEqual(restored.body.report, baselineReport);
    assert.deepEqual(stateRow(runtime), original);
  }, { observer: true, symlinkDb: true });
});

/**
 * Scenario 5 — SW-566-F1 was fixed by SW-569: the wired route now observes the
 * real persisted prompt requirement. The requirement keeps its persisted
 * project scope, contributes only a contentHash, and its same-topic/same-scope
 * memory is reported as overridden by the current requirement.
 */
test('W566-F1 fixed by W569: a real persisted prompt requirement is observed (1 current, project-scoped, contentHash only), provenance totals it, and its same-project/same-topic memory is reported as overridden', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath }) => {
    const project = await seedContext(runtime, owner, clock);
    const { current } = await seedRequirement(runtime, owner, clock, project);
    assert.equal(current.length, 1);

    const before = stateRow(runtime);
    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.body.report.currentRequirements.length, 1);
    assert.equal(res.body.report.currentRequirements[0].id, current[0].id);
    assert.deepEqual(res.body.report.currentRequirements[0].scope, { projectId: project.id });
    assert.equal(res.body.report.currentRequirements[0].source.ref, `prompt_requirement:${current[0].id}`);
    assert.equal('text' in res.body.report.currentRequirements[0], false);
    assert.deepEqual(res.body.report.ignoredRequirements, []);
    assert.equal(res.body.provenance.requirements.total, 1);
    assert.equal(res.body.provenance.requirements.observed, true);
    assert.equal(res.body.provenance.requirements.source, CONTEXT_QUALITY_REQUIREMENT_SOURCE);
    assert.equal(res.body.report.contradictions.length, 1);
    assert.equal(res.body.report.contradictions[0].kind, 'current_requirement_overrides_memory');
    assert.equal(res.body.report.contradictions[0].winnerId, current[0].id);
    assert.ok(res.body.report.corrections.some((item) =>
      item.reason === 'overridden_by_current_requirement' && item.entryId === 'ctx-w451-r1-memory'));
    assert.equal(res.text.includes(REQUIREMENT_TEXT), false,
      'requirement wording must never reach the route response');
    assert.deepEqual(stateRow(runtime), before, 'owner GET writes nothing');

    const loaded = loadPersistedContextState(runtime.db);
    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.total, 1);
    const direct = buildContextQualityBundle(loaded.document, {
      currentRequirements: observation.requirements,
      requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: clock.now });
    assert.deepEqual(res.body.report, direct.report);
    assert.deepEqual(res.body.provenance, direct.provenance);
    assert.deepEqual(res.body.correctionRoutes, direct.correctionRoutes);

    // The wiring now composes the persisted requirement observation.
    const wiring = readFileSync(join(HERE, '../src/v7ContextQualityWiring.js'), 'utf8');
    assert.ok(wiring.includes('loadContextQualityRequirements(db)'));
    assert.ok(wiring.includes('contextQualityRequirementInputs(requirementObservation)'));
    assert.equal(wiring.includes('assessContextQualityFromSqlite(databasePath, {}, options)'), false);
  });
});

/**
 * Scenario 6 — SW-446 F3 header wording / behavior: only x-owner-id alone is
 * rejected by the w58 guard (400); x-workspace-id alone is accepted (200) but
 * completely ignored; sending both is 400. The w446 findings record this
 * accurately. The original w438 handoff sentence still groups both headers.
 */
test('W451 F3 header wording: x-owner-id alone -> 400 principal/self-asserted-identity; x-workspace-id alone -> 200 with report/provenance/hints/actor deep-equal to plain GET and value never echoed; both -> 400; w446 doc records the accurate wording', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const plain = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(plain.status, 200, plain.text.slice(0, 300));
    const before = stateRow(runtime);

    const ownerHeader = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-owner-id': ATTACK_OWNER,
    });
    assert.equal(ownerHeader.status, 400);
    assert.equal(ownerHeader.body.code, 'principal/self-asserted-identity');
    assert.equal(ownerHeader.body.report, undefined);
    assert.equal(ownerHeader.body.provenance, undefined);

    // F3: x-workspace-id is NOT in SELF_ASSERTED_IDENTITY_HEADERS. Alone it
    // yields 200 — but it is ignored: no field reaches the zero-argument read.
    const workspaceHeader = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-workspace-id': ATTACK_WORKSPACE,
    });
    assert.equal(workspaceHeader.status, 200, workspaceHeader.text.slice(0, 300));
    assert.deepEqual(workspaceHeader.body.report, plain.body.report);
    assert.deepEqual(workspaceHeader.body.provenance, plain.body.provenance);
    assert.deepEqual(workspaceHeader.body.correctionRoutes, plain.body.correctionRoutes);
    assert.deepEqual(workspaceHeader.body.actor, plain.body.actor);
    assert.equal(workspaceHeader.text.includes(ATTACK_WORKSPACE), false);

    // Both headers together: the w58 guard sees x-owner-id and rejects.
    const both = await ownerApi.call('GET', CONTEXT_QUALITY_ROUTE_PATH, undefined, {
      'x-owner-id': ATTACK_OWNER,
      'x-workspace-id': ATTACK_WORKSPACE,
    });
    assert.equal(both.status, 400);
    assert.equal(both.body.code, 'principal/self-asserted-identity');
    assert.equal(both.body.report, undefined);

    assert.deepEqual(stateRow(runtime), before, 'none of the header probes writes state');

    const w446Doc = readFileSync(
      join(HERE, '../../../docs/implementation/workstreams/v71-p108-context-quality-route-validation.md'), 'utf8');
    assert.ok(w446Doc.includes('F3'), 'w446 findings keep the F3 record');
    assert.ok(w446Doc.includes('`x-workspace-id` alone → 200'),
      'w446 findings state the accurate x-workspace-id-alone -> 200 behavior');
    assert.ok(w446Doc.includes('`x-owner-id` alone → 400'),
      'w446 findings state x-owner-id-alone -> 400');
  });
});

/**
 * Scenario 7 — in-memory runtime (:memory:) reads through the SELECT-only
 * already-open handle: owner 200 with the real bundle, observer 403, signed-
 * out 401, owner POST 405; the same six corrupt shapes still fail closed as
 * 503 state_corrupt, and restore returns 200.
 */
test('W451 memory mode: dbPath :memory: owner GET 200 equals the in-memory adapter bundle, auth 401/403/405 hold; malformed JSON, non-64-hex digest, wrong digest, invalid status, duplicate id and unknown scope all -> 503 state_corrupt with unchanged state row; restore 200', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, observerApi, anonymousApi, clock }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    assert.ok(original);

    const res = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.readOnly, true);
    assert.equal(res.body.autoApply, false);
    assert.equal(res.body.provenance.state.digestVerified, true);
    assert.deepEqual(res.body.limitations, CONTEXT_QUALITY_ROUTE_LIMITATIONS);
    assert.ok(res.body.report.corrections.length >= 2);
    assert.equal(res.body.correctionRoutes.length, res.body.report.corrections.length);
    assert.deepEqual(stateRow(runtime), original);

    const loaded = loadPersistedContextState(runtime.db);
    const observation = loadContextQualityRequirements(runtime.db);
    assert.equal(observation.total, 0);
    const direct = buildContextQualityBundle(loaded.document, {
      currentRequirements: observation.requirements,
      requirementSource: CONTEXT_QUALITY_REQUIREMENT_SOURCE,
    }, { now: clock.now });
    assert.deepEqual(res.body.report, direct.report);
    assert.deepEqual(res.body.provenance, direct.provenance);
    assert.deepEqual(res.body.correctionRoutes, direct.correctionRoutes);
    for (const marker of [SENTINEL, SENTINEL_TITLE, PRIVATE_EMAIL, PRIVATE_NAME, CLIENT_SECRET]) {
      assert.equal(res.text.includes(marker), false, `memory response must not contain ${marker}`);
    }

    const denied = await observerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, CONTEXT_QUALITY_ROUTE_ERROR_CODES.notOwner);
    assert.equal(denied.body.report, undefined);
    const anon = await anonymousApi.get(CONTEXT_QUALITY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    const post = await ownerApi.post(CONTEXT_QUALITY_ROUTE_PATH, { ownerId: ATTACK_OWNER });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET');
    assert.deepEqual(stateRow(runtime), original);

    const update = (value) => runtime.db.prepare(
      'UPDATE workforce_settings SET value_json = ? WHERE key = ?',
    ).run(value, V7_CONTEXT_STATE_KEY);
    const clone = () => JSON.parse(original.valueJson);
    const resign = (value) => {
      value.digest = sha256(contextStableStringify(value.managerState));
      return value;
    };
    const shapes = [
      ['malformed JSON', () => MALFORMED_JSON],
      ['non-64-hex digest', () => {
        const doc = clone(); doc.digest = NOT_HEX_DIGEST; return JSON.stringify(doc);
      }],
      ['valid-hex wrong digest', () => {
        const doc = clone(); doc.digest = sha256('w451-memory-tampered-digest'); return JSON.stringify(doc);
      }],
      ['invalid entry status', () => {
        const doc = clone(); doc.managerState.entries[0].status = NOT_A_STATUS; return JSON.stringify(resign(doc));
      }],
      ['duplicate entry id', () => {
        const doc = clone(); doc.managerState.entries[1].id = doc.managerState.entries[0].id;
        return JSON.stringify(resign(doc));
      }],
      ['unknown scope', () => {
        const doc = clone(); doc.managerState.entries[0].scope = 42; return JSON.stringify(resign(doc));
      }],
    ];
    for (const [label, tamper] of shapes) {
      update(tamper());
      const tampered = stateRow(runtime);
      const corrupt = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
      assert.equal(corrupt.status, 503, `${label}: memory corrupt GET must be 503, got ${corrupt.status}`);
      assert.deepEqual(corrupt.body, STATE_CORRUPT_BODY, `${label}: exact fixed body`);
      assert.equal(corrupt.headers.get('cache-control'), 'no-store');
      assert.deepEqual(stateRow(runtime), tampered, `${label}: memory state row must not be repaired`);
      assert.equal(corrupt.text.includes(NOT_A_STATUS), false);
      assert.equal(corrupt.text.includes(NOT_HEX_DIGEST), false);
      runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
        .run(original.valueJson, V7_CONTEXT_STATE_KEY);
      const restored = await ownerApi.get(CONTEXT_QUALITY_ROUTE_PATH);
      assert.equal(restored.status, 200, `${label}: memory restore must yield 200`);
    }
    assert.deepEqual(stateRow(runtime), original);
  }, { dbPath: ':memory:', observer: true });
});

/**
 * Scenario 8 — malformed SQLite / corrupt state reads are demonstrably
 * read-only at the byte level: with the app connection closed (no auth
 * heartbeat noise) two direct wired-reader calls throw the typed adapter
 * error and leave the SQLite file and any non-empty WAL byte-identical.
 */
test('W451 corrupt reads are byte read-only: after closing the app DB, two wired-reader calls on a corrupt state row throw the typed adapter code and leave SQLite file + WAL bytes identical; malformed SQLite file bytes also stay identical across direct reads', async () => {
  await withRuntime(async ({ runtime, owner, ownerApi, clock, dbPath }) => {
    await seedContext(runtime, owner, clock);
    const original = stateRow(runtime);
    const doc = JSON.parse(original.valueJson);
    doc.digest = NOT_HEX_DIGEST;
    runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(doc), V7_CONTEXT_STATE_KEY);
    const tampered = stateRow(runtime);
    assert.ok(tampered);

    runtime.db.close();
    const walPath = `${dbPath}-wal`;
    const fileDigest = (path) => (existsSync(path) && readFileSync(path).length > 0
      ? sha256(readFileSync(path)) : null);
    const beforeDb = sha256(readFileSync(dbPath));
    const beforeWal = fileDigest(walPath);

    const reader = createV7ContextQualityReader({ databasePath: dbPath, db: null, now: () => clock.now });
    let firstCode = null;
    try { reader(); } catch (error) { firstCode = error?.code ?? null; }
    let secondCode = null;
    try { reader(); } catch (error) { secondCode = error?.code ?? null; }
    assert.equal(firstCode, 'context_quality/invalid_state_digest');
    assert.equal(secondCode, 'context_quality/invalid_state_digest');
    assert.equal(sha256(readFileSync(dbPath)), beforeDb, 'SQLite file bytes unchanged after corrupt reads');
    assert.equal(fileDigest(walPath), beforeWal, 'WAL bytes unchanged after corrupt reads');

    // Reopen to verify the state row is still the tampered bytes (no repair).
    const reopened = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const row = reopened.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?')
        .get(V7_CONTEXT_STATE_KEY);
      assert.equal(row.value_json, tampered.valueJson);
      assert.equal(row.updated_at, tampered.updatedAt);
    } finally {
      reopened.close();
    }

    // Direct malformed-SQLite read: typed error, file bytes unchanged.
    const garbagePath = join(dirname(dbPath), 'w451-direct-malformed.bin');
    writeFileSync(garbagePath, Buffer.concat([
      Buffer.from(`${MALFORMED_SQLITE_MARKER} direct malformed sqlite `), Buffer.alloc(4096, 0x42),
    ]));
    const beforeGarbage = sha256(readFileSync(garbagePath));
    let malformedCode = null;
    try { assessContextQualityFromSqlite(garbagePath, {}, { now: clock.now }); } catch (error) { malformedCode = error?.code ?? null; }
    assert.ok(
      malformedCode === 'context_quality/sqlite_open_failed' || malformedCode === 'context_quality/sqlite_read_failed',
      `malformed sqlite must surface a typed sqlite open/read failure, got ${malformedCode}`);
    assert.equal(sha256(readFileSync(garbagePath)), beforeGarbage,
      'malformed SQLite file bytes unchanged after a direct adapter read');
  });
});

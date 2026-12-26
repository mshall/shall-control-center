// V7.1 P1-08 / SW-458 — independent validation of the project-health route
// WIRED into the real local-runtime app (SW-445 wiring, w431 handler, w447 audit).
//
// Validation only: no source file is edited by this test. It is a black-box
// exercise of the real createApp runtime: a temp SQLite FILE through all 67
// real migrations (or ':memory:'), a temp dataDir, the gated loopback test IdP
// and real first-party sessions for the instance owner, a same-org observer,
// a same-tenant non-member (other-org owner) and a foreign-tenant owner. The
// only socket is the loopback test IdP; there is no external network, provider,
// browser, real owner data or secret.
//
// SW-474 refreshed the F1-F4 defect probes after w455 (merged) hardened the
// route: they now assert the fixed contract; the remaining cases are unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  PROJECT_HEALTH_SCHEMA,
  PROJECT_HEALTH_VERSION,
  digestProjectHealth,
} from '../../../packages/shall-product/src/projectHealth.js';
import {
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_VERSION,
  assessProjectHealthFromSqlite,
  buildProjectHealthBundle,
  loadProjectHealthSources,
} from '../src/projectHealthAdapter.js';
import {
  PROJECT_HEALTH_ROUTE_ERROR_CODES,
  PROJECT_HEALTH_ROUTE_LIMITATIONS,
  PROJECT_HEALTH_ROUTE_PATH,
  PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA,
  PROJECT_HEALTH_ROUTE_VERSION,
  createProjectHealthRouteHandler,
} from '../src/projectHealthRoute.js';
import { createV7ProjectHealthReader } from '../src/v7ProjectHealthWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W458';
const ATTACK_PROJECT = 'ATTACKER_PROJECT_ID_W458';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W458/private.db';

const CLIENT_ID = '1234567890-w458test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w458', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4581', email: 'w458-owner@example.invalid', email_verified: true,
  name: 'W458 Owner', picture: 'https://example.invalid/w458-owner.png',
});
const OBSERVER_USER = Object.freeze({
  sub: 'google-sub-observer-4582', email: 'w458-observer@example.invalid', email_verified: true,
  name: 'W458 Observer', picture: 'https://example.invalid/w458-observer.png',
});
const NONMEMBER_USER = Object.freeze({
  sub: 'google-sub-nonmember-4583', email: 'w458-nonmember@example.invalid', email_verified: true,
  name: 'W458 Nonmember', picture: 'https://example.invalid/w458-nonmember.png',
});
const FOREIGN_USER = Object.freeze({
  sub: 'google-sub-foreign-4584', email: 'w458-foreign@example.invalid', email_verified: true,
  name: 'W458 Foreign', picture: 'https://example.invalid/w458-foreign.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const healthPath = (projectId) => `/api/v1/v7/projects/${encodeURIComponent(projectId)}/health`;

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

/**
 * SW-474 instrumentation (no source edit): temporarily observe
 * `DatabaseSync.prototype.prepare` and count a *second* SQLite handle opened on
 * the temp runtime file (the wired adapter's read-only reader connection; the
 * runtime handle is `runtime.db`). The first `prepare` on that handle is enough
 * to observe the adapter ran. The prototype is restored afterwards. This only
 * observes; the real adapter/reader still does the reading.
 */
async function withReadOnlyOpenCount(runtime, dbPath, run) {
  const require = createRequire(import.meta.url);
  const sqlite = require('node:sqlite');
  const proto = sqlite.DatabaseSync.prototype;
  const originalPrepare = proto.prepare;
  const seen = new WeakSet();
  let handles = 0;
  let canonicalDbPath = null;
  try { canonicalDbPath = realpathSync(dbPath); } catch { /* keep null */ }
  proto.prepare = function (...args) {
    if (this !== runtime.db && !seen.has(this)) {
      let location = null;
      try { location = typeof this.location === 'function' ? this.location() : null; } catch { /* ignore */ }
      if (location === dbPath || (canonicalDbPath !== null && location === canonicalDbPath)) {
        seen.add(this);
        handles += 1;
      }
    }
    return originalPrepare.apply(this, args);
  };
  try {
    const value = await run();
    return { value, handles };
  } finally {
    proto.prepare = originalPrepare;
  }
}

/**
 * Observe one real wired request: count the handler's project authorization
 * (`principalAuthz.check`, the route's authorizeProject) and the central
 * gate's direct `principalAuthz.authorize` call, plus read-only reader opens.
 * `check()` delegates to `authorize()` internally; `insideCheck` keeps those
 * delegated calls from being counted as gate calls.
 */
async function observeWiredHealth(runtime, dbPath, request) {
  const authz = runtime.principalAuthz;
  const originalCheck = authz.check;
  const originalAuthorize = authz.authorize;
  let handlerAuthorizeCalls = 0;
  let gateAuthorizeCalls = 0;
  let insideCheck = 0;
  authz.check = function (...args) {
    handlerAuthorizeCalls += 1;
    insideCheck += 1;
    try {
      return originalCheck.apply(this, args);
    } finally {
      insideCheck -= 1;
    }
  };
  authz.authorize = function (...args) {
    if (insideCheck === 0) gateAuthorizeCalls += 1;
    return originalAuthorize.apply(this, args);
  };
  try {
    const { value: response, handles: readerOpens } = await withReadOnlyOpenCount(runtime, dbPath, request);
    return { response, handlerAuthorizeCalls, gateAuthorizeCalls, readerOpens };
  } finally {
    authz.check = originalCheck;
    authz.authorize = originalAuthorize;
  }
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
      verifiedAt: new Date().toISOString(), method: 'w458-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w458-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w458-synthetic-test-identity' },
  });
}

/** Replace the normalized membership roles for a linked user. */
function setMembershipRoles(db, userId, roles) {
  const account = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(userId);
  assert.ok(account, `account row exists for ${userId}`);
  const memberships = db.prepare('SELECT id FROM shall_account_memberships WHERE account_id = ?').all(account.id);
  assert.equal(memberships.length, 1, `${userId} has one membership`);
  db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(memberships[0].id);
  for (const role of roles) {
    db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
      .run(memberships[0].id, role, new Date().toISOString());
  }
}

/**
 * Whole-table snapshot (every non-internal table, rows count+SHA) with ONLY
 * the pre-existing auth session heartbeat columns removed. `resolveSession`
 * always slides `shall_account_sessions.last_seen_at` / `idle_expires_at`
 * before the central gate runs; those two columns are the only write allowed.
 */
function tableRows(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const out = {};
  for (const name of tables) {
    out[name] = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
  }
  return out;
}

function stripSessionHeartbeat(rows) {
  const out = {};
  for (const [name, list] of Object.entries(rows)) {
    out[name] = list.map((row) => {
      if (name !== 'shall_account_sessions') return { ...row };
      const { last_seen_at: _last, idle_expires_at: _idle, ...rest } = row;
      return rest;
    });
  }
  return out;
}

function canonicalTableSnapshot(db) {
  const stripped = stripSessionHeartbeat(tableRows(db));
  const out = {};
  for (const [name, list] of Object.entries(stripped)) {
    const encoded = list.map((row) => JSON.stringify(row, Object.keys(row).sort())).sort();
    out[name] = { count: encoded.length, sha256: sha256(encoded.join('\n')) };
  }
  return out;
}

function dirFileHashes(dir) {
  const out = {};
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isFile()) out[name] = sha256(readFileSync(path));
  }
  return out;
}

function dirListing(dir) {
  return readdirSync(dir).sort();
}

/** Durable WAL data bytes; an absent or zero-length WAL is no data. */
function walDataHash(dbPath) {
  const wal = `${dbPath}-wal`;
  if (!existsSync(wal)) return null;
  const bytes = readFileSync(wal);
  return bytes.length === 0 ? null : sha256(bytes);
}

/**
 * Fresh temp runtime per test: temp SQLite FILE (or ':memory:'), temp dataDir,
 * autoStartScheduler:false, the gated loopback IdP, and four real sessions:
 * instance owner, an observer in the owner's org (read granted), a same-tenant
 * other-organization owner (non-member) and an other-tenant org owner (foreign).
 */
async function withRuntime(run, { dbPath = null } = {}) {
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
      users: [OWNER_USER, OBSERVER_USER, NONMEMBER_USER, FOREIGN_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w458-p108-wired-'));
    const clock = { now: NOW };
    const runtimeDbPath = dbPath ?? join(dir, 'runtime.sqlite');
    runtime = createApp({
      dbPath: runtimeDbPath, dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
    const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;

    // Observer: a real legacy org_owner link target, then demoted to `observer`
    // (a built-in read role) in the owner's organization.
    const observerId = 'u_w458_observer';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(observerId, ownerTenantId, OBSERVER_USER.email, 'W458 Observer', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ownerOrgId, observerId, 'org_owner');

    // Same-tenant, other-organization owner: linked legitimately but has no
    // membership in the owner's organization.
    const nonmemberId = 'u_w458_nonmember';
    const otherOrgId = 'o_w458_other';
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(otherOrgId, ownerTenantId, 'W458 Other Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonmemberId, ownerTenantId, NONMEMBER_USER.email, 'W458 Nonmember', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(otherOrgId, nonmemberId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run('w_w458_other', otherOrgId, 'W458 Other Workspace');

    // Other tenant owner with its own workspace/project.
    const foreignTenantId = 't_w458_foreign';
    const foreignOrgId = 'o_w458_foreign';
    const foreignId = 'u_w458_foreign';
    const foreignWorkspaceId = 'w_w458_foreign';
    const foreignProjectId = 'p_w458_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run(foreignTenantId, 'w458-foreign', 'W458 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(foreignOrgId, foreignTenantId, 'W458 Foreign Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(foreignId, foreignTenantId, FOREIGN_USER.email, 'W458 Foreign Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(foreignOrgId, foreignId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(foreignWorkspaceId, foreignOrgId, 'W458 Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(foreignProjectId, foreignWorkspaceId, 'W458 Foreign Project', 'greenfield', 'active');

    await linkIdentity(runtime, { subject: OBSERVER_USER.sub, ownerUserId: observerId });
    setMembershipRoles(db, observerId, ['observer']);
    await linkIdentity(runtime, { subject: NONMEMBER_USER.sub, ownerUserId: nonmemberId });
    await linkIdentity(runtime, { subject: FOREIGN_USER.sub, ownerUserId: foreignId });

    const owner = await signIn(app);
    const observer = await signIn(app, { params: { test_user: '1' } });
    const nonmember = await signIn(app, { params: { test_user: '2' } });
    const foreign = await signIn(app, { params: { test_user: '3' } });

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      dbPath: runtimeDbPath,
      ownerApi: clientFor(app, owner.cookie),
      observerApi: clientFor(app, observer.cookie),
      nonmemberApi: clientFor(app, nonmember.cookie),
      foreignApi: clientFor(app, foreign.cookie),
      anonymousApi: clientFor(app, null),
      ownerUserId: bootstrap.owner.id, observerId, nonmemberId, foreignId, foreignProjectId,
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

async function createOwnerProject(runtime, api, name = 'W458 synthetic project health project') {
  const body = ok(await api.post('/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }), 'create project');
  assert.ok(body.project?.id, 'project id returned');
  return body.project.id;
}

function insertProject(db, workspaceId, id, name = 'W458 direct project') {
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?, 'greenfield', 'active')")
    .run(id, workspaceId, name);
}

function assertHealthBody(body, { actorUserId, projectId, now }) {
  assert.deepEqual(Object.keys(body).sort(), [
    'actor', 'adapter', 'limitations', 'projectId', 'provenance', 'readOnly', 'report', 'route', 'schema', 'version',
  ]);
  assert.equal(body.schema, PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.version, PROJECT_HEALTH_ROUTE_VERSION);
  assert.deepEqual(body.route, { method: 'GET', path: PROJECT_HEALTH_ROUTE_PATH });
  assert.equal(body.readOnly, true);
  assert.equal(body.projectId, projectId);
  assert.equal(body.actor.source, 'verified_session');
  assert.equal(body.actor.userId, actorUserId);
  assert.ok(typeof body.actor.accountId === 'string' && body.actor.accountId.length > 0);
  assert.deepEqual(body.adapter, { schema: PROJECT_HEALTH_ADAPTER_SCHEMA, version: PROJECT_HEALTH_ADAPTER_VERSION });
  assert.equal(body.report.schema, PROJECT_HEALTH_SCHEMA);
  assert.equal(body.report.version, PROJECT_HEALTH_VERSION);
  assert.equal(body.report.kind, 'shall.project-health');
  assert.equal(body.report.evaluatedAt, iso(now));
  assert.equal(body.report.access.readOnly, true);
  assert.equal(body.report.access.executesActions, false);
  assert.equal(body.report.access.mutatesProject, false);
  assert.equal(body.report.access.grantsAuthorization, false);
  for (const dimension of ['ci', 'dependencies', 'coverage', 'security']) {
    assert.equal(body.report.dimensions[dimension].status, 'unknown',
      `${dimension} is not persisted and must stay unknown`);
  }
  assert.equal(body.provenance.schema, PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(body.provenance.version, 1);
  assert.equal(body.provenance.readOnly, true);
  for (const limit of PROJECT_HEALTH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(limit));
  for (const limit of PROJECT_HEALTH_ADAPTER_LIMITATIONS) assert.ok(body.limitations.includes(limit));
  assert.equal('input' in body, false);
  assert.equal('sources' in body, false);
  assert.equal(digestProjectHealth(body.report), body.report.digest,
    'the real adapter digest recomputes from the served report');
  assert.equal(body.report.project.id, projectId, 'the served report is bound to the authorized project');
}

function assertNoReport(response, label = 'response') {
  assert.equal(response.body?.report, undefined, `${label}: must not carry a report`);
  assert.equal(response.body?.provenance, undefined, `${label}: must not carry provenance`);
  assert.equal(response.text.includes('"report"'), false, `${label}: no report key in body text`);
}

// ===========================================================================
// 1. Real fixture: temp createApp runtime, 70 migrations, dataDir, loopback IdP
// ===========================================================================
test('W458 fixture: real createApp runtime applies 70 migrations to a temp SQLite/dataDir with loopback-IdP owner/observer/nonmember/foreign sessions', async () => {
  await withRuntime(async ({ runtime, app, db, bootstrap, dir, dbPath, ownerApi, observerApi, nonmemberApi, foreignApi, anonymousApi, ownerUserId, observerId, nonmemberId, foreignId, foreignProjectId }) => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70,
      'all 70 real migrations were applied by createApp');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(runtime.db, db);
    assert.ok(existsSync(dbPath));
    assert.ok(dbPath.startsWith(dir + '/'));
    assert.ok(dir.startsWith(tmpdir()));
    assert.ok(dbPath.endsWith('runtime.sqlite'));

    // Real first-party sessions exist for all four linked identities.
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM shall_account_sessions WHERE revoked_at IS NULL').get().c, 4);
    for (const userId of [ownerUserId, observerId, nonmemberId, foreignId]) {
      const sessions = db.prepare(
        'SELECT s.id FROM shall_account_sessions s JOIN shall_accounts a ON a.id = s.account_id '
        + 'WHERE a.user_id = ? AND s.revoked_at IS NULL',
      ).all(userId);
      assert.equal(sessions.length, 1, `${userId} signed in through the loopback IdP`);
    }
    assert.deepEqual(
      db.prepare(
        'SELECT r.role FROM shall_account_membership_roles r JOIN shall_account_memberships m ON m.id = r.membership_id '
        + 'JOIN shall_accounts a ON a.id = m.account_id WHERE a.user_id = ? ORDER BY r.role',
      ).all(observerId).map((row) => row.role),
      ['observer'],
    );

    // Signed-in principals resolve, and the observer is not the instance owner.
    const ownerMe = await ownerApi.get('/api/v1/auth/me');
    const observerMe = await observerApi.get('/api/v1/auth/me');
    assert.equal(ownerMe.status, 200, ownerMe.text.slice(0, 300));
    assert.equal(observerMe.status, 200, observerMe.text.slice(0, 300));
    assert.notEqual(OWNER_USER.email, OBSERVER_USER.email);
    assert.equal(ownerMe.text.includes(OWNER_USER.email) || ownerMe.text.includes(ownerUserId), true);
    assert.equal(observerMe.text.includes(observerId) || observerMe.text.includes(OBSERVER_USER.email), true);

    // Real foreign project row; nonmember and foreign sessions cannot read it.
    assert.equal(db.prepare('SELECT id FROM projects WHERE id = ?').get(foreignProjectId).id, foreignProjectId);
    assert.equal(typeof anonymousApi.get, 'function');
    assert.equal((await nonmemberApi.get(healthPath(foreignProjectId))).status, 404);
    assert.equal((await foreignApi.get(healthPath(foreignProjectId))).status, 200);
    assert.equal((await app.request('http://localhost/api/v1/v7/projects/' + foreignProjectId + '/health')).status, 401);
  });
});

// ===========================================================================
// 2. Owner + observer 200 fidelity, injected v7Now clock, whole-table no-write
// ===========================================================================
test('W458 owner and observer GET return the real adapter report at injected v7Now; whole-table snapshot excluding only the session heartbeat is unchanged', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, clock, dir, dbPath, ownerUserId, observerId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const before = canonicalTableSnapshot(db);
    const beforeFiles = dirListing(dir);
    const expected = assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) });

    const owner = await ownerApi.get(healthPath(projectId));
    assert.equal(owner.status, 200, owner.text.slice(0, 700));
    assert.equal(owner.headers.get('cache-control'), 'no-store');
    assert.ok(owner.headers.get('content-type')?.includes('application/json'));
    assertHealthBody(owner.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.deepEqual(owner.body.report, expected.report, 'owner report equals a direct real-adapter read');
    assert.deepEqual(owner.body.provenance, expected.provenance);
    assert.equal(owner.text.includes('/Users/'), false);
    assert.equal(owner.text.includes(dir), false);
    assert.equal(owner.text.includes(ATTACK_OWNER), false);

    const observer = await observerApi.get(healthPath(projectId));
    assert.equal(observer.status, 200, observer.text.slice(0, 700));
    assertHealthBody(observer.body, { actorUserId: observerId, projectId, now: clock.now });
    assert.equal(observer.body.actor.userId, observerId, 'actor is the observer session, not the owner');
    assert.notEqual(observer.body.actor.userId, owner.body.actor.userId);
    assert.equal(observer.body.report.digest, owner.body.report.digest,
      'same state and injected clock -> same report digest for owner and observer');

    // Only the pre-existing auth-session heartbeat may change; every table row,
    // count and hash (minus those two columns) is identical, and no file appears.
    assert.deepEqual(canonicalTableSnapshot(db), before, 'no business table row was written by the two GETs');
    assert.deepEqual(dirListing(dir), beforeFiles, 'no dataDir file was added/removed by the GETs');
    const heartbeatRows = db.prepare('SELECT last_seen_at, idle_expires_at FROM shall_account_sessions ORDER BY id').all();
    assert.ok(heartbeatRows.every((row) => typeof row.last_seen_at === 'string' && typeof row.idle_expires_at === 'string'));

    // The injected app clock is the only clock: +2h moves evaluatedAt and the
    // direct adapter bundle still matches exactly.
    clock.now = NOW + 2 * HOUR;
    const moved = await ownerApi.get(healthPath(projectId));
    assert.equal(moved.status, 200, moved.text.slice(0, 500));
    assertHealthBody(moved.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.equal(moved.body.report.evaluatedAt, iso(NOW + 2 * HOUR));
    assert.notEqual(moved.body.report.evaluatedAt, owner.body.report.evaluatedAt);
    assert.deepEqual(moved.body.report, assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) }).report);
    assert.deepEqual(canonicalTableSnapshot(db), before, 'clock movement writes no business row either');
  });
});

// ===========================================================================
// 3. Signed-out / invalid session -> 401 before authorization; auth before method
// ===========================================================================
test('W458 signed-out, forged-cookie and revoked-session requests are 401 before any authorization; anonymous POST is 401 not 405', async () => {
  await withRuntime(async ({ runtime, db, app, ownerApi, observerApi, anonymousApi, observerId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const forged = clientFor(app, 'shall_web_session=this-is-not-a-real-session-token');

    const anonymous = await anonymousApi.get(healthPath(projectId));
    assert.equal(anonymous.status, 401);
    assert.equal(anonymous.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired);
    assert.deepEqual(Object.keys(anonymous.body).sort(), ['code', 'error']);
    assertNoReport(anonymous, 'anonymous GET');
    assert.equal(anonymous.headers.get('cache-control'), 'no-store');

    const anonymousPost = await anonymousApi.post(healthPath(projectId), { projectId });
    assert.equal(anonymousPost.status, 401, 'the session gate answers first: 401, not the handler 405');
    assert.equal(anonymousPost.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired);
    assertNoReport(anonymousPost, 'anonymous POST');

    const badCookie = await forged.get(healthPath(projectId));
    assert.equal(badCookie.status, 401);
    assertNoReport(badCookie, 'forged cookie');
    assert.equal(badCookie.headers.get('cache-control'), 'no-store');

    // Revoke every live session of the observer through the real session table,
    // then the same previously-200 cookie is refused with 401 before authz.
    const observerAccount = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(observerId);
    assert.ok(observerAccount?.id);
    const revoked = db.prepare('UPDATE shall_account_sessions SET revoked_at = ? WHERE account_id = ? AND revoked_at IS NULL')
      .run(iso(NOW), observerAccount.id);
    assert.ok(revoked.changes >= 1);
    const observerAfterRevoke = await observerApi.get(healthPath(projectId));
    assert.equal(observerAfterRevoke.status, 401);
    assertNoReport(observerAfterRevoke, 'revoked session');
    db.prepare('UPDATE shall_account_sessions SET revoked_at = NULL WHERE account_id = ?').run(observerAccount.id);
    assert.equal((await observerApi.get(healthPath(projectId))).status, 200, 'restored session resumes');

    const ownerStillReads = await ownerApi.get(healthPath(projectId));
    assert.equal(ownerStillReads.status, 200);
  });
});

// ===========================================================================
// 4. Membership matrix: nonmember / foreign / missing -> 404, no report
// ===========================================================================
test('W458 membership matrix: non-member, foreign owner, foreign project and missing id are indistinguishable 404 authz/not-found with no report', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, nonmemberApi, foreignApi, clock, observerId, foreignProjectId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);
    assert.equal((await observerApi.get(healthPath(projectId))).status, 200);
    const before = canonicalTableSnapshot(db);

    const nonmember = await nonmemberApi.get(healthPath(projectId));
    const foreign = await foreignApi.get(healthPath(projectId));
    assert.equal(nonmember.status, 404);
    assert.equal(foreign.status, 404);
    assert.equal(nonmember.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assert.equal(foreign.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assert.deepEqual(foreign.body, nonmember.body, 'foreign and non-member 404 bodies are indistinguishable');
    assert.equal(nonmember.body.details.id, projectId, 'the denial echoes only the path id the caller supplied');
    assert.deepEqual(Object.keys(nonmember.body).sort(), ['code', 'details', 'error']);
    assertNoReport(nonmember, 'non-member 404');
    assertNoReport(foreign, 'foreign 404');
    assert.equal(nonmember.headers.get('cache-control'), 'no-store');

    // An instance owner is not a wildcard for another tenant/org project.
    const ownerForeign = await ownerApi.get(healthPath(foreignProjectId));
    const observerForeign = await observerApi.get(healthPath(foreignProjectId));
    const missing = await ownerApi.get(healthPath('p_w458_does_not_exist'));
    for (const response of [ownerForeign, observerForeign, missing]) {
      assert.equal(response.status, 404);
      assert.equal(response.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
      assertNoReport(response);
      assert.equal(typeof response.body.details?.id, 'string');
    }
    assert.equal(ownerForeign.body.details.id, foreignProjectId);
    assert.equal(missing.body.details.id, 'p_w458_does_not_exist');

    // A denial writes no business row (the auth session heartbeat is excluded).
    assert.deepEqual(canonicalTableSnapshot(db), before, '404 denials write no table row other than heartbeat');

    // Positive control after all denials, same handler/runtime and clock.
    const restored = await observerApi.get(healthPath(projectId));
    assert.equal(restored.status, 200);
    assertHealthBody(restored.body, { actorUserId: observerId, projectId, now: clock.now });
  });
});

// ===========================================================================
// 5. Role without read + archived project/workspace -> 403; restore -> 200
// ===========================================================================
test('W458 role without read, archived project and archived workspace are 403 authz/forbidden|resource-archived; restoring each returns 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, observerId, bootstrap }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await observerApi.get(healthPath(projectId))).status, 200);

    setMembershipRoles(db, observerId, ['billing_auditor']);
    const noRead = await observerApi.get(healthPath(projectId));
    assert.equal(noRead.status, 403, noRead.text.slice(0, 500));
    assert.equal(noRead.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.forbidden);
    assert.equal(noRead.body.details.action, 'read');
    assertNoReport(noRead, 'no-read role');
    assert.equal(noRead.headers.get('cache-control'), 'no-store');

    setMembershipRoles(db, observerId, ['observer']);
    assert.equal((await observerApi.get(healthPath(projectId))).status, 200);

    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    const archivedProject = await observerApi.get(healthPath(projectId));
    assert.equal(archivedProject.status, 403);
    assert.equal(archivedProject.body.code, 'authz/resource-archived');
    assertNoReport(archivedProject, 'archived project');
    db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);
    assert.equal((await observerApi.get(healthPath(projectId))).status, 200);

    // Real workspace_lifecycle_v1 marker makes the workspace archived: the gate
    // denies with 403 before the handler/reader (no 503/500, no report).
    const lifecycleKey = 'workspace_lifecycle_v1';
    const prior = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(lifecycleKey);
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(lifecycleKey, JSON.stringify({ archived: { [bootstrap.workspaceId]: true } }), iso(NOW));
    const archivedWorkspace = await observerApi.get(healthPath(projectId));
    assert.equal(archivedWorkspace.status, 403);
    assert.equal(archivedWorkspace.body.code, 'authz/resource-archived');
    assertNoReport(archivedWorkspace, 'archived workspace');
    if (prior) {
      db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(prior.value_json, lifecycleKey);
    } else {
      db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(lifecycleKey);
    }
    assert.equal((await observerApi.get(healthPath(projectId))).status, 200);
  });
});

// ===========================================================================
// 6. Explicit w58 project read share grants a non-member, revocation removes it
// ===========================================================================
test('W458 an explicit project read share grants the same-tenant non-member 200; revoking the share returns 404', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, nonmemberApi, clock, ownerUserId, nonmemberId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await nonmemberApi.get(healthPath(projectId))).status, 404);

    const nonmemberAccount = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(nonmemberId);
    const ownerAccount = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(ownerUserId);
    const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(nonmemberId).tenant_id;
    assert.ok(nonmemberAccount?.id && ownerAccount?.id && tenantId);
    db.prepare('INSERT INTO shall_resource_shares '
      + '(id, tenant_id, account_id, resource_type, resource_id, actions_json, created_by, created_at) '
      + 'VALUES (?,?,?,?,?,?,?,?)')
      .run('share_w458_project_read', tenantId, nonmemberAccount.id, 'project', projectId,
        JSON.stringify(['read']), ownerAccount.id, iso(NOW));

    const shared = await nonmemberApi.get(healthPath(projectId));
    assert.equal(shared.status, 200, shared.text.slice(0, 500));
    assertHealthBody(shared.body, { actorUserId: nonmemberId, projectId, now: clock.now });
    assert.equal(shared.body.actor.userId, nonmemberId);

    db.prepare('UPDATE shall_resource_shares SET revoked_at = ? WHERE id = ?')
      .run(iso(NOW), 'share_w458_project_read');
    const revoked = await nonmemberApi.get(healthPath(projectId));
    assert.equal(revoked.status, 404);
    assert.equal(revoked.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assertNoReport(revoked, 'revoked share');
  });
});

// ===========================================================================
// 7. Authorized non-GET -> 405 + Allow: GET; auth/404 take precedence
// ===========================================================================
test('W458 authorized non-GET methods are 405 + Allow: GET; signed-out POST is 401 and non-member POST is 404; spoof body is not echoed', async () => {
  await withRuntime(async ({ runtime, ownerApi, observerApi, nonmemberApi, anonymousApi, clock, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await ownerApi.get(healthPath(projectId));
    assert.equal(baseline.status, 200);
    assertHealthBody(baseline.body, { actorUserId: ownerUserId, projectId, now: clock.now });

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, healthPath(projectId), {
        projectId: ATTACK_PROJECT, ownerId: ATTACK_OWNER, now: '1999-01-01T00:00:00.000Z',
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assertNoReport(res, `${method} 405`);
      assert.equal(res.text.includes(ATTACK_OWNER), false);
      assert.equal(res.text.includes(ATTACK_PROJECT), false);
    }
    const head = await ownerApi.call('HEAD', healthPath(projectId));
    assert.equal(head.status, 405, 'HEAD is not treated as GET');
    assert.equal(head.headers.get('allow'), 'GET');

    const observerPost = await observerApi.post(healthPath(projectId), { projectId });
    assert.equal(observerPost.status, 405);
    assert.equal(observerPost.headers.get('allow'), 'GET');

    const anonPost = await anonymousApi.post(healthPath(projectId), { projectId });
    assert.equal(anonPost.status, 401, 'signed-out POST is 401 (auth precedes method)');
    assertNoReport(anonPost);

    const nonmemberPost = await nonmemberApi.post(healthPath(projectId), { projectId });
    assert.equal(nonmemberPost.status, 404, 'non-member POST is 404 (authz precedes the handler 405)');
    assert.equal(nonmemberPost.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assertNoReport(nonmemberPost);

  });
});

// ===========================================================================
// 8. Request spoof fields select nothing
// ===========================================================================
test('W458 query/header spoof fields select no owner, project, path or clock; observer stays observer and non-member stays 404', async () => {
  await withRuntime(async ({ runtime, ownerApi, observerApi, nonmemberApi, clock, ownerUserId, observerId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await ownerApi.get(healthPath(projectId));
    assert.equal(baseline.status, 200);

    const query = new URLSearchParams({
      ownerId: ATTACK_OWNER,
      userId: ATTACK_OWNER,
      accountId: ATTACK_OWNER,
      role: 'instance_owner',
      isOwner: 'true',
      projectId: ATTACK_PROJECT,
      databasePath: ATTACK_PATH,
      now: '1999-01-01T00:00:00.000Z',
      evaluatedAt: '1999-01-01T00:00:00.000Z',
    });
    // These are NOT identity headers (the app-level guard rejects self-asserted
    // identity headers separately below); they select nothing on this route.
    const spoofHeaders = {
      'x-database-path': ATTACK_PATH,
      'x-project-id': ATTACK_PROJECT,
      'x-actor': ATTACK_OWNER,
    };

    const ownerSpoof = await ownerApi.call('GET', `${healthPath(projectId)}?${query}`, undefined, spoofHeaders);
    assert.equal(ownerSpoof.status, 200, ownerSpoof.text.slice(0, 400));
    assertHealthBody(ownerSpoof.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.deepEqual(ownerSpoof.body.report, baseline.body.report, 'spoof does not change the report');
    for (const value of [ATTACK_OWNER, ATTACK_PROJECT, ATTACK_PATH]) {
      assert.equal(ownerSpoof.text.includes(value), false, `spoof value ${value} must not be echoed`);
    }

    // An observer who claims to be the owner still gets the observer actor.
    const queryObserver = new URLSearchParams({
      ownerId: ownerUserId, userId: ownerUserId, accountId: baseline.body.actor.accountId,
      role: 'org_owner', isOwner: 'true',
    });
    const observerSpoof = await observerApi.call('GET', `${healthPath(projectId)}?${queryObserver}`, undefined, spoofHeaders);
    assert.equal(observerSpoof.status, 200);
    assertHealthBody(observerSpoof.body, { actorUserId: observerId, projectId, now: clock.now });
    assert.equal(observerSpoof.body.actor.userId, observerId);
    assert.notEqual(observerSpoof.body.actor.userId, ownerUserId);

    // Self-asserted identity headers are rejected by the pre-existing app-wide
    // guard with 400 before any route/authz runs (identity is never a header).
    for (const header of ['x-owner-id', 'x-user-id', 'x-account-id', 'x-shall-role', 'x-principal']) {
      const rejected = await ownerApi.call('GET', healthPath(projectId), undefined, { [header]: ATTACK_OWNER });
      assert.equal(rejected.status, 400, header);
      assert.equal(rejected.body.code, 'principal/self-asserted-identity', header);
      assert.equal(rejected.text.includes(ATTACK_OWNER), false, header);
      assertNoReport(rejected, `${header} guard`);
    }

    // A non-member cannot elevate with the same query/header set.
    const nonmemberSpoof = await nonmemberApi.call('GET', `${healthPath(projectId)}?${query}`, undefined, spoofHeaders);
    assert.equal(nonmemberSpoof.status, 404);
    assert.equal(nonmemberSpoof.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assertNoReport(nonmemberSpoof, 'spoofed non-member');
  });
});

// ===========================================================================
// 9. Auth-gate path matching with URI-encoded ids and near-miss paths
// ===========================================================================
test('W458 encoded project ids match the gate and the handler with one decode (space/%/+/#/?/&/unicode); encoded-slash and near-miss paths never return a report', async () => {
  await withRuntime(async ({ runtime, db, bootstrap, ownerApi, observerApi, nonmemberApi, clock, ownerUserId, observerId }) => {
    const ids = ['p w458 space', 'p%w458 pct', 'p+w458 plus', 'p#w458 hash', 'p?w458 query', 'p&w458 amp', 'pé w458'];
    for (const id of ids) insertProject(db, bootstrap.workspaceId, id, `W458 encoded ${id}`);

    for (const id of ids) {
      const path = healthPath(id); // encodeURIComponent -> one canonical encoding
      const owner = await ownerApi.get(path);
      assert.equal(owner.status, 200, `${id}: ${owner.text.slice(0, 400)}`);
      assertHealthBody(owner.body, { actorUserId: ownerUserId, projectId: id, now: clock.now });
      assert.equal(owner.body.projectId, id, 'handler received the decoded path id');
      const observer = await observerApi.get(path);
      assert.equal(observer.status, 200, `${id} observer: ${observer.text.slice(0, 400)}`);
      assert.equal(observer.body.actor.userId, observerId);
      const nonmember = await nonmemberApi.get(path);
      assert.equal(nonmember.status, 404, `${id} non-member`);
      assert.equal(nonmember.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
      assertNoReport(nonmember, `encoded id ${id}`);
    }

    const projectId = await createOwnerProject(runtime, ownerApi);

    // A percent-encoded "health" literal is decoded by Hono into the same path:
    // the gate also matches (non-member still 404, owner still 200).
    const encodedHealth = `/api/v1/v7/projects/${projectId}/%68ealth`;
    const encodedHealthOwner = await ownerApi.get(encodedHealth);
    assert.equal(encodedHealthOwner.status, 200);
    const encodedHealthNonmember = await nonmemberApi.get(encodedHealth);
    assert.equal(encodedHealthNonmember.status, 404);
    assertNoReport(encodedHealthNonmember, 'encoded health');

    // An encoded slash stays one segment through the gate's decode, yielding the
    // id `p/w458` which does not exist -> the gate's 404 (not the handler 400).
    const encodedSlash = await ownerApi.get('/api/v1/v7/projects/p%2Fw458/health');
    assert.equal(encodedSlash.status, 404);
    assert.equal(encodedSlash.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assertNoReport(encodedSlash, 'encoded slash owner');
    const encodedSlashNonmember = await nonmemberApi.get('/api/v1/v7/projects/p%2Fw458/health');
    assert.equal(encodedSlashNonmember.status, 404);
    assertNoReport(encodedSlashNonmember, 'encoded slash non-member');

    // Near-miss shapes must not bypass the gate and must never serve a report to
    // a non-member. (`/..`/`.` are URL-normalised before Hono sees a path.)
    const nearMisses = [
      `/api/v1/v7/projects/${projectId}/health/`,
      `/api/v1/v7/projects/${projectId}/health/x`,
      `/api/v1/v7/projects//${projectId}/health`,
      `/api/v1/v7/projects/${projectId}//health`,
      `/api/v1/v7/projects/${projectId}/HEALTH`,
      `/api/v1/v7/projects/${projectId}/healthz`,
      '/api/v1/v7/projects/%2e%2e/health',
      '/api/v1/v7/projects/../health',
    ];
    for (const path of nearMisses) {
      const ownerRes = await ownerApi.get(path);
      const nmRes = await nonmemberApi.get(path);
      assert.notEqual(ownerRes.status, 200, `${path} owner`);
      assert.notEqual(nmRes.status, 200, `${path} non-member`);
      assertNoReport(ownerRes, `${path} owner`);
      assertNoReport(nmRes, `${path} non-member`);
      assert.ok([403, 404].includes(nmRes.status), `${path} nonmember -> ${nmRes.status}`);
    }
  });
});

// ===========================================================================
// 10. :memory: runtime — 70 migrations, adapter parity, auth, corrupt 503, no writes
// ===========================================================================
test('W458 :memory: runtime: 70 migrations, owner/observer 200 matches the SELECT-only in-memory adapter loader, nonmember 404, corrupt state 503, no business writes', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, nonmemberApi, clock, ownerUserId, observerId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const before = canonicalTableSnapshot(db);
    const expected = buildProjectHealthBundle(loadProjectHealthSources(db, projectId), { now: iso(clock.now) });

    const owner = await ownerApi.get(healthPath(projectId));
    assert.equal(owner.status, 200, owner.text.slice(0, 600));
    assertHealthBody(owner.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.deepEqual(owner.body.report, expected.report, ':memory: report equals the SELECT-only loader bundle');
    assert.deepEqual(owner.body.provenance, expected.provenance);

    const observer = await observerApi.get(healthPath(projectId));
    assert.equal(observer.status, 200);
    assertHealthBody(observer.body, { actorUserId: observerId, projectId, now: clock.now });
    assert.equal((await nonmemberApi.get(healthPath(projectId))).status, 404);

    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    assert.deepEqual(canonicalTableSnapshot(db), before, ':memory: reads write no business row');

    const key = 'v7.lifecycle.integration.state';
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(key, '{not-valid-json', iso(NOW));
    const corrupt = await ownerApi.get(healthPath(projectId));
    assert.equal(corrupt.status, 503, corrupt.text.slice(0, 400));
    assert.equal(corrupt.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt);
    assertNoReport(corrupt, ':memory: corrupt state');
    assert.equal(corrupt.text.includes('not-valid-json'), false);
    assert.equal(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key).value_json, '{not-valid-json');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(key);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);
  }, { dbPath: ':memory:' });
});

// ===========================================================================
// 11. File corrupt state 503, unavailable file 503, corrupt lifecycle 403
// ===========================================================================
test('W458 corrupt integration state -> 503 state_corrupt with no repair/leak; missing SQLite file -> 503 state_unavailable; corrupt workspace lifecycle -> 403 fail closed; restore -> 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dir, dbPath, clock, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);

    // Persisted health evidence that is not valid JSON fails closed and is not repaired.
    const key = 'v7.lifecycle.integration.state';
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(key, '{not-valid-json-w458', iso(NOW));
    const beforeCorrupt = canonicalTableSnapshot(db);
    const filesBefore = dirListing(dir);
    const corrupt = await ownerApi.get(healthPath(projectId));
    assert.equal(corrupt.status, 503, corrupt.text.slice(0, 400));
    assert.equal(corrupt.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(corrupt.headers.get('cache-control'), 'no-store');
    assertNoReport(corrupt, 'corrupt state');
    assert.equal(corrupt.text.includes('not-valid-json-w458'), false);
    assert.equal(corrupt.text.includes('sqlite'), false);
    assert.equal(corrupt.text.includes(dbPath), false);
    assert.equal(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key).value_json,
      '{not-valid-json-w458', 'the handler must not repair/replace the corrupt persisted value');
    assert.deepEqual(canonicalTableSnapshot(db), beforeCorrupt, 'no table row was repaired/written by the 503');
    assert.deepEqual(dirListing(dir), filesBefore, 'no dataDir file was created by the 503');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(key);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);

    // `workspace_lifecycle_v1` is read by the central w58 gate itself: corrupt
    // lifecycle state fails closed there with 403 (not a 503 from the reader).
    const lifecycleKey = 'workspace_lifecycle_v1';
    const prior = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(lifecycleKey);
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(lifecycleKey, '{not-valid-lifecycle-w458', iso(NOW));
    const lifecycle = await ownerApi.get(healthPath(projectId));
    assert.equal(lifecycle.status, 403, lifecycle.text.slice(0, 400));
    assert.equal(lifecycle.body.code, 'authz/resource-archived');
    assertNoReport(lifecycle, 'corrupt workspace lifecycle');
    assert.equal(lifecycle.text.includes('not-valid-lifecycle-w458'), false);
    if (prior) db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(prior.value_json, lifecycleKey);
    else db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(lifecycleKey);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);

    // The file-backed reader opens by path: if the file is gone it fails closed
    // with 503 state_unavailable rather than fabricating an empty report.
    let moved = false;
    try {
      renameSync(dbPath, `${dbPath}.w458-away`);
      moved = true;
      const unavailable = await ownerApi.get(healthPath(projectId));
      assert.equal(unavailable.status, 503, unavailable.text.slice(0, 400));
      assert.equal(unavailable.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable);
      assert.equal(unavailable.headers.get('cache-control'), 'no-store');
      assertNoReport(unavailable, 'unavailable file');
      assert.equal(unavailable.text.includes(dbPath), false);
    } finally {
      if (moved) renameSync(`${dbPath}.w458-away`, dbPath);
    }
    const restored = await ownerApi.get(healthPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 400));
    assertHealthBody(restored.body, { actorUserId: ownerUserId, projectId, now: clock.now });
  });
});

// ===========================================================================
// 12. Read-only file bytes proof through the wired file reader
// ===========================================================================
test('W458 the wired file reader opens SQLite read-only: repeated reads leave the closed DB/WAL data bytes unchanged and equal the adapter', async () => {
  await withRuntime(async ({ runtime, ownerApi, dbPath, dir, clock }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);
    const expected = assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) }).report;

    runtime.db.close();
    const beforeFiles = dirListing(dir);
    const beforeDbHash = sha256(readFileSync(dbPath));
    const beforeWalData = walDataHash(dbPath);
    const beforeWalSize = existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`).length : 0;
    assert.ok(existsSync(dbPath));

    const reader = createV7ProjectHealthReader({ databasePath: dbPath, db: null });
    const first = reader(projectId, { now: iso(clock.now) });
    const second = reader(projectId, { now: iso(clock.now) });
    assert.deepEqual(second, first, 'repeated read-only loads are stable');
    assert.deepEqual(first.report, expected, 'helper report equals the direct real-adapter report');
    assert.equal(first.readOnly, true);

    // A read-only SQLite open of a WAL-mode file can create an empty -wal and a
    // shared-memory -shm; those carry no durable DB data. The main DB bytes and
    // any WAL data bytes must be byte-identical after both reads.
    assert.equal(sha256(readFileSync(dbPath)), beforeDbHash, 'main SQLite bytes unchanged by the read-only helper');
    assert.equal(walDataHash(dbPath), beforeWalData, 'no WAL frame added by the read-only helper');
    const newFiles = dirListing(dir).filter((name) => !beforeFiles.includes(name));
    for (const name of newFiles) {
      assert.ok(name === 'runtime.sqlite-wal' || name === 'runtime.sqlite-shm',
        `unexpected new file after read-only helper: ${name}`);
    }
    assert.equal(existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`).length : 0, beforeWalSize,
      'a newly created WAL is empty (no frames) and an existing WAL grows by no bytes');
  });
});

// ===========================================================================
// 13. Path safety: no dataDir/path/token in 200; F4 path forms withheld (w455)
// ===========================================================================
test('W474 revalidated F4: normal 200 leaks no dataDir/path/secret; persisted /Users, /workspace, D:/, ~/, file: labels -> 500 unsafe_response with no echo; a ghp_ label is redacted', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, clock, ownerUserId, dir, dbPath }) => {
    const projectId = await createOwnerProject(runtime, ownerApi, 'W458 path safety project');
    const baseline = await ownerApi.get(healthPath(projectId));
    assert.equal(baseline.status, 200);
    assertHealthBody(baseline.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    for (const probe of [dir, dbPath, '/Users/', 'ghp_', 'W458 path safety project']) {
      if (probe === 'W458 path safety project') continue; // the project name is intentionally in the report
      assert.equal(baseline.text.includes(probe), false, `normal response must not include ${probe}`);
    }

    // The fixed safety net catches the listed /Users form: withhold, never echo.
    {
      const probe = '/Users/w458-private/leaked-label';
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(probe, projectId);
      const blocked = await ownerApi.get(healthPath(projectId));
      assert.equal(blocked.status, 500, `${probe}: ${blocked.text.slice(0, 300)}`);
      assert.equal(blocked.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.unsafeResponse);
      assertNoReport(blocked, 'unsafe response');
      assert.equal(blocked.text.includes('w458-private'), false);
      assert.equal(blocked.headers.get('cache-control'), 'no-store');
    }

    // A persisted credential-shaped label is redacted by the real evaluator
    // before the safety net (or withheld); either way the token never comes back.
    {
      const token = 'ghp_W458SyntheticSecretToken1234';
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(`project ${token}`, projectId);
      const tokenRes = await ownerApi.get(healthPath(projectId));
      assert.ok(tokenRes.status === 200 || tokenRes.status === 500,
        `token label -> ${tokenRes.status}`);
      assert.equal(tokenRes.text.includes(token), false, 'the token must never be echoed');
      if (tokenRes.status === 200) {
        assert.ok(tokenRes.body.report.project.name.includes('[REDACTED]'),
          'the real evaluator redacts the credential-shaped label');
      } else {
        assert.equal(tokenRes.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.unsafeResponse);
      }
    }

    // SW-474 revalidation of F4 after the w455 fix: the widened content-safety
    // net withholds every previously-missed persisted label form through the
    // real reader and the real wired runtime. The real reader still produced
    // the unsafe name; the handler withholds it without echoing the path.
    for (const probe of [
      '/workspace/w458-private/persisted-label',
      'D:/data/w458-private/persisted-label',
      '~/private-folder/w458-private',
      'file:/w458-private/persisted-label',
    ]) {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(probe, projectId);
      const blocked = await ownerApi.get(healthPath(projectId));
      assert.equal(blocked.status, 500, `${probe}: ${blocked.text.slice(0, 300)}`);
      assert.equal(blocked.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.unsafeResponse,
        `${probe} must be withheld as unsafe_response after the w455 fix`);
      assert.deepEqual(Object.keys(blocked.body).sort(), ['code', 'error']);
      assertNoReport(blocked, `unsafe persisted label ${probe}`);
      assert.equal(blocked.text.includes('w458-private'), false, `${probe} must not be echoed`);
      assert.equal(blocked.headers.get('cache-control'), 'no-store');
    }
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('W458 path safety project', projectId);
    assert.equal((await ownerApi.get(healthPath(projectId))).status, 200);
  });
});

// ===========================================================================
// 14. F3 through the wired runtime: out-of-range clock (fixed by w455)
// ===========================================================================
test('W474 revalidated F3 through the wired runtime: out-of-range finite clock (Date max +1 ms, 1e20) -> 500 invalid_configuration, reader 0 / handler authorize 1; invalid clock string invalid_configuration; restore 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, clock, ownerUserId, dbPath }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await observeWiredHealth(runtime, dbPath, () => ownerApi.get(healthPath(projectId)));
    assert.equal(baseline.response.status, 200);
    assertHealthBody(baseline.response.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.equal(baseline.readerOpens, 1, 'control: a valid clock opens the read-only adapter reader once');
    assert.equal(baseline.handlerAuthorizeCalls, 1, 'control: the handler authorizes the project read once');
    assert.equal(baseline.gateAuthorizeCalls, 1, 'control: the central gate authorizes the project read once');
    const before = canonicalTableSnapshot(db);

    for (const value of [8_640_000_000_000_001, 1e20]) {
      clock.now = value;
      const probe = await observeWiredHealth(runtime, dbPath, () => ownerApi.get(healthPath(projectId)));
      const res = probe.response;
      assert.equal(res.status, 500, `${value}: ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration,
        'w455 fix: an out-of-range finite clock is invalid_configuration, not internal_error');
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
      assert.equal(res.text.includes('RangeError'), false);
      assertNoReport(res, `out-of-range clock ${value}`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(probe.readerOpens, 0, 'no read-only SQLite reader connection is opened for an invalid clock');
      assert.equal(probe.handlerAuthorizeCalls, 1, 'the handler authorizes the project read once before the clock check');
      assert.equal(probe.gateAuthorizeCalls, 1, 'the central gate authorizes the project read once');
    }

    clock.now = 'not-a-timestamp';
    const invalidProbe = await observeWiredHealth(runtime, dbPath, () => ownerApi.get(healthPath(projectId)));
    const invalid = invalidProbe.response;
    assert.equal(invalid.status, 500);
    assert.equal(invalid.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration,
      'an invalid clock string is classified as documented invalid_configuration');
    assertNoReport(invalid, 'invalid clock string');
    assert.equal(invalidProbe.readerOpens, 0, 'invalid clock string also stops before the reader');

    clock.now = NOW;
    const restored = await ownerApi.get(healthPath(projectId));
    assert.equal(restored.status, 200);
    assertHealthBody(restored.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.deepEqual(canonicalTableSnapshot(db), before, 'clock failures write no business row');
  });
});

// ===========================================================================
// 15. F1/F2 fixed at the handler boundary (w455); real wired adapter path
// ===========================================================================
test('W474 revalidated F1/F2: tampered digest and cross-project bundle at the handler boundary are 500 invalid_reader_result with no report/id echo; the wired createApp path still serves the real bound, digest-valid report', async () => {
  await withRuntime(async ({ runtime, dbPath, ownerApi, clock, ownerUserId }) => {
    const projectOne = await createOwnerProject(runtime, ownerApi, 'W458 first project');
    const projectTwo = await createOwnerProject(runtime, ownerApi, 'W458 second project');
    const nowIso = iso(clock.now);

    // Positive control through the wired app: the real reader recomputes the
    // digest and binds the report to the path project id.
    const httpOne = await ownerApi.get(healthPath(projectOne));
    assert.equal(httpOne.status, 200);
    assertHealthBody(httpOne.body, { actorUserId: ownerUserId, projectId: projectOne, now: clock.now });
    assert.equal(httpOne.body.report.project.id, projectOne);
    assert.equal(digestProjectHealth(httpOne.body.report), httpOne.body.report.digest);
    const httpTwo = await ownerApi.get(healthPath(projectTwo));
    assert.equal(httpTwo.status, 200);
    assertHealthBody(httpTwo.body, { actorUserId: ownerUserId, projectId: projectTwo, now: clock.now });
    assert.equal(httpTwo.body.report.project.id, projectTwo);

    // Real adapter bundles, then the same handler invoked without the Hono/app
    // wiring and with a server-injected reader (as in w447 F1/F2).
    const bundleOne = assessProjectHealthFromSqlite(dbPath, projectOne, { now: nowIso });
    const bundleTwo = assessProjectHealthFromSqlite(dbPath, projectTwo, { now: nowIso });
    assert.equal(bundleOne.report.project.id, projectOne);
    assert.equal(bundleTwo.report.project.id, projectTwo);
    assert.equal(bundleTwo.provenance.projectId, projectTwo);

    const accountId = httpOne.body.actor.accountId;
    const authContext = {
      kind: 'session',
      principal: { accountId, userId: ownerUserId, status: 'active' },
      session: { id: 'sess_w458_handler_probe', accountId, revokedAt: null },
    };
    const callHandler = (bundle, projectId) => createProjectHealthRouteHandler({
      authorizeProject: async () => ({ allowed: true, type: 'project', id: projectId, action: 'read' }),
      readProjectHealth: async () => bundle,
      now: () => nowIso,
    })({ method: 'GET', authContext, projectId });

    // SW-474 revalidation of F1 after the w455 fix: a tampered report body that
    // keeps the format-valid digest is now rejected by the recomputed digest.
    const tamperStatus = bundleOne.report.status === 'healthy' ? 'unhealthy' : 'healthy';
    const tampered = structuredClone(bundleOne);
    tampered.report.status = tamperStatus;
    assert.notEqual(digestProjectHealth(tampered.report), tampered.report.digest,
      'the real digest no longer matches after tampering');
    const f1 = await callHandler(tampered, projectOne);
    assert.equal(f1.status, 500);
    assert.equal(f1.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidReaderResult);
    assert.deepEqual(Object.keys(f1.body).sort(), ['code', 'error']);
    assert.equal(f1.headers['cache-control'], 'no-store');
    assert.equal('report' in f1.body, false, 'F1: the tampered report is not served');

    // SW-474 revalidation of F2 after the w455 fix: another project's real
    // bundle is now rejected because report/provenance project ids must equal
    // the authorized path id.
    const f2 = await callHandler(bundleTwo, projectOne);
    assert.equal(f2.status, 500);
    assert.equal(f2.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidReaderResult);
    assert.deepEqual(Object.keys(f2.body).sort(), ['code', 'error']);
    assert.equal(f2.headers['cache-control'], 'no-store');
    assert.equal(JSON.stringify(f2.body).includes(projectOne), false, 'F2: authorized path id is not echoed');
    assert.equal(JSON.stringify(f2.body).includes(projectTwo), false, 'F2: other project id is not echoed');
    assert.equal('report' in f2.body || 'provenance' in f2.body, false, 'F2: no bundle is served');
  });
});

// ===========================================================================
// 16. Static wiring guard: additive 1-line registration, budget, no UI
// ===========================================================================
test('W458 wiring guard: app.js is 14962 lines under the 16,291 budget, registers the route once after v7NowFn, gate branch precedes the owner fallthrough, reader stays read-only and UI is unchanged', () => {
  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  // APPJS-EXTRACTION-5: the central auth gate body moved to requestAuthGate.js.
  const gateSource = readFileSync(join(HERE, '../src/requestAuthGate.js'), 'utf8');
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.ok(lines < 14963, `app.js line budget: ${lines} < 14963`);
  assert.equal((appSource.match(/registerV7ProjectHealthRoute\(app/g) ?? []).length, 1,
    'the project health route is registered exactly once');
  assert.equal((gateSource.match(/authorizeProjectHealthGate\(c, ctx, authzRequire\)/g) ?? []).length, 1,
    'requestAuthGate.js has one explicit project health branch');
  assert.ok(appSource.includes("from './v7ProjectHealthWiring.js'"));
  assert.ok(appSource.includes('registerV7ProjectHealthRoute(app, { databasePath, db, now: v7NowFn, principalAuthz })'));
  assert.ok(appSource.indexOf('const v7NowFn =') < appSource.indexOf('registerV7ProjectHealthRoute(app'),
    'registration happens after the injected v7 clock exists');
  const gateIndex = gateSource.indexOf('authorizeProjectHealthGate(c, ctx, authzRequire)');
  const fallthroughIndex = gateSource.lastIndexOf(
    'this route is restricted to the instance owner until per-principal authorization is wired');
  assert.ok(gateIndex > 0 && gateIndex < fallthroughIndex, 'gate branch precedes the owner fallthrough');

  const helper = readFileSync(join(HERE, '../src/v7ProjectHealthWiring.js'), 'utf8');
  const helperCode = helper.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(helper.includes("databasePath === ':memory:'"));
  assert.ok(helper.includes('loadProjectHealthSources(db, projectId)'));
  assert.ok(helper.includes('assessProjectHealthFromSqlite(databasePath, projectId, { now })'));
  assert.ok(helper.includes('principalAuthz.check(ctx, {'));
  assert.equal(helperCode.includes('Date.now'), false, 'the wiring never invents a clock');
  assert.equal(/c\.req\.(query|json|header|param|body)|\.req\.query|\.req\.header/.test(helperCode), false,
    'the wiring never reads request fields beyond the path matched in the gate');
  assert.equal(/writeFile|appendFile|mkdirSync|renameSync|unlinkSync|createWriteStream/.test(helperCode), false);
  assert.equal(readFileSync(join(HERE, '../src/v3-client.js'), 'utf8').includes('v3-v7-project-health-refresh'), true,
    'the owner on-demand Project Health UI is wired after SW-478');
});

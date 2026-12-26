// V7.1 P1-08 / SW-445 — project-scoped read-only Project Health route WIRED
// into the real local-runtime app.
//
// Black-box against the real createApp runtime: a temp SQLite FILE through all
// migrations, a temp dataDir, the gated loopback test IdP with a verified
// owner, a real signed-in observer (same org, read role), a same-tenant
// non-member and a foreign-tenant owner. The only socket is the loopback test
// IdP; no provider, external network, browser or owner data is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, renameSync, rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { PROJECT_HEALTH_SCHEMA, PROJECT_HEALTH_VERSION } from '../../../packages/shall-product/src/projectHealth.js';
import {
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_VERSION,
  assessProjectHealthFromSqlite,
} from '../src/projectHealthAdapter.js';
import {
  PROJECT_HEALTH_ROUTE_ERROR_CODES,
  PROJECT_HEALTH_ROUTE_LIMITATIONS,
  PROJECT_HEALTH_ROUTE_PATH,
  PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA,
  PROJECT_HEALTH_ROUTE_VERSION,
} from '../src/projectHealthRoute.js';
import {
  authorizeProjectHealthGate,
  createV7ProjectHealthReader,
  registerV7ProjectHealthRoute,
} from '../src/v7ProjectHealthWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W445';
const ATTACK_PROJECT = 'ATTACKER_PROJECT_ID_W445';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W445/private.db';

const CLIENT_ID = '1234567890-w445test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w445', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-4451', email: 'w445-owner@example.invalid', email_verified: true,
  name: 'W445 Owner', picture: 'https://example.invalid/w445-owner.png',
});
const OBSERVER_USER = Object.freeze({
  sub: 'google-sub-observer-4452', email: 'w445-observer@example.invalid', email_verified: true,
  name: 'W445 Observer', picture: 'https://example.invalid/w445-observer.png',
});
const NONMEMBER_USER = Object.freeze({
  sub: 'google-sub-nonmember-4453', email: 'w445-nonmember@example.invalid', email_verified: true,
  name: 'W445 Nonmember', picture: 'https://example.invalid/w445-nonmember.png',
});
const FOREIGN_USER = Object.freeze({
  sub: 'google-sub-foreign-4454', email: 'w445-foreign@example.invalid', email_verified: true,
  name: 'W445 Foreign', picture: 'https://example.invalid/w445-foreign.png',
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
      verifiedAt: new Date().toISOString(), method: 'w445-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w445-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w445-synthetic-test-identity' },
  });
}

/**
 * Change the normalized membership roles for a linked user. w58 reads roles
 * from shall_account_membership_roles (the legacy users.role/org_members rows
 * are not consulted once the normalized account exists; their CHECK allows
 * only built-in roles, so an unknown-role denial is represented in the
 * normalized table only).
 */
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
 * Fingerprint every table except shall_account_sessions (the pre-existing
 * auth gate slides the session's last_seen_at/idle_expires_at on every
 * authenticated request; that write is the auth subsystem, not this route).
 */
function businessSnapshot(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name).filter((name) => name !== 'shall_account_sessions');
  const out = {};
  for (const name of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    out[name] = { count: rows.length, sha256: sha256(JSON.stringify(rows)) };
  }
  return out;
}

/**
 * Fresh temp runtime per test: temp SQLite FILE (or ':memory:'), temp dataDir,
 * autoStartScheduler:false, the gated loopback IdP, and four real sessions:
 * instance owner, an observer in the owner's org (read granted), a same-tenant
 * other-org owner (non-member) and an other-tenant org owner (foreign).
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w445-p108-'));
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
    const observerId = 'u_w445_observer';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(observerId, ownerTenantId, OBSERVER_USER.email, 'W445 Observer', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ownerOrgId, observerId, 'org_owner');

    // Same-tenant, other-organization owner: linked legitimately but has no
    // membership in the owner's organization.
    const nonmemberId = 'u_w445_nonmember';
    const otherOrgId = 'o_w445_other';
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(otherOrgId, ownerTenantId, 'W445 Other Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonmemberId, ownerTenantId, NONMEMBER_USER.email, 'W445 Nonmember', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(otherOrgId, nonmemberId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run('w_w445_other', otherOrgId, 'W445 Other Workspace');

    // Other tenant owner with its own workspace/project.
    const foreignTenantId = 't_w445_foreign';
    const foreignOrgId = 'o_w445_foreign';
    const foreignId = 'u_w445_foreign';
    const foreignWorkspaceId = 'w_w445_foreign';
    const foreignProjectId = 'p_w445_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run(foreignTenantId, 'w445-foreign', 'W445 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(foreignOrgId, foreignTenantId, 'W445 Foreign Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(foreignId, foreignTenantId, FOREIGN_USER.email, 'W445 Foreign Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(foreignOrgId, foreignId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(foreignWorkspaceId, foreignOrgId, 'W445 Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(foreignProjectId, foreignWorkspaceId, 'W445 Foreign Project', 'greenfield', 'active');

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

async function createOwnerProject(runtime, api, name = 'W445 synthetic project health project') {
  const body = ok(await api.post('/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }), 'create project');
  assert.ok(body.project?.id, 'project id returned');
  return body.project.id;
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
}

// ===========================================================================
// T1 — real owner GET: report fidelity, injected v7Now clock, no writes
// ===========================================================================
test('W445 owner GET is wired: real persisted report/provenance/limitations via v7NowFn, real membership authz, no data writes', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, clock, dbPath, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const beforeData = businessSnapshot(db);

    const res = await ownerApi.get(healthPath(projectId));
    assert.equal(res.status, 200, `owner GET failed: ${res.text.slice(0, 600)}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-type')?.includes('application/json'));
    assertHealthBody(res.body, { actorUserId: ownerUserId, projectId, now: clock.now });

    // The response is exactly the real adapter bundle for the project and the
    // injected app clock (a separate read-only connection reads the same file).
    const direct = assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) });
    assert.deepEqual(res.body.report, direct.report);
    assert.deepEqual(res.body.provenance, direct.provenance);

    // No absolute path/id echo from request or wiring.
    assert.equal(res.text.includes('/Users/'), false);
    assert.equal(res.text.includes(runtime.dir), false);
    assert.equal(res.text.includes(ATTACK_OWNER), false);

    // Clock authority: a changed v7NowFn instant moves evaluatedAt (the reader
    // is given the handler's canonical ISO instant).
    clock.now = NOW + 2 * HOUR;
    const moved = await ownerApi.get(healthPath(projectId));
    assert.equal(moved.status, 200, moved.text.slice(0, 500));
    assertHealthBody(moved.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.equal(moved.body.report.evaluatedAt, iso(NOW + 2 * HOUR));
    assert.notEqual(moved.body.report.evaluatedAt, res.body.report.evaluatedAt);
    const directMoved = assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) });
    assert.deepEqual(moved.body.report, directMoved.report);

    // Read-only: every table except the pre-existing auth-session slide is
    // unchanged across both GETs. (The auth gate itself slides the session's
    // last_seen_at/idle_expires_at, which is a WAL write outside this route;
    // T6 proves the file reader changes no byte at all.)
    assert.deepEqual(businessSnapshot(db), beforeData, 'no business table row changed or was added');
    assert.equal(res.body.actor.userId, ownerUserId);
  });
});

// ===========================================================================
// T2 — central auth gate: signed-out 401, observer 200, non-member/foreign 404, role-less 403
// ===========================================================================
test('W445 auth gate: signed-out 401, observer 200, same-tenant non-member and foreign 404 (indistinguishable), role without read 403', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, nonmemberApi, foreignApi, anonymousApi, clock, observerId, ownerUserId, foreignProjectId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);

    const anon = await anonymousApi.get(healthPath(projectId));
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired);
    assert.equal(anon.body.report, undefined);
    assert.equal(anon.body.provenance, undefined);

    assert.ok(observerApi, 'real signed-in observer exists');
    const observer = await observerApi.get(healthPath(projectId));
    assert.equal(observer.status, 200, observer.text.slice(0, 600));
    assertHealthBody(observer.body, { actorUserId: observerId, projectId, now: clock.now });
    assert.equal(observer.body.actor.userId, observerId, 'actor is the session principal, not the owner');

    const nonmember = await nonmemberApi.get(healthPath(projectId));
    assert.equal(nonmember.status, 404);
    assert.equal(nonmember.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assert.equal(nonmember.body.report, undefined);
    assert.equal(nonmember.text.includes('"report"'), false);

    const foreign = await foreignApi.get(healthPath(projectId));
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
    assert.deepEqual(foreign.body, nonmember.body, 'foreign and non-member 404 bodies are indistinguishable');
    assert.equal(foreign.body.report, undefined);

    // Cross-tenant project read by the instance owner is also 404 (membership
    // policy: an instance owner is not a wildcard for another tenant's rows).
    const ownerForeign = await ownerApi.get(healthPath(foreignProjectId));
    assert.equal(ownerForeign.status, 404);
    assert.equal(ownerForeign.body.report, undefined);

    // A membership role that grants no read is denied 403 after the same
    // session previously got 200 through observer.
    setMembershipRoles(db, observerId, ['billing_auditor']);
    const denied = await observerApi.get(healthPath(projectId));
    assert.equal(denied.status, 403);
    assert.equal(denied.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.forbidden);
    assert.equal(denied.body.report, undefined);
    assert.equal(denied.text.includes('"report"'), false);

    // Restoring the observer role makes the same session readable again.
    setMembershipRoles(db, observerId, ['observer']);
    const restored = await observerApi.get(healthPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assertHealthBody(restored.body, { actorUserId: observerId, projectId, now: clock.now });

    // An archived project stays 403 for a read-role member.
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    const archived = await observerApi.get(healthPath(projectId));
    assert.equal(archived.status, 403);
    assert.equal(archived.body.report, undefined);
    db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);

    const owner = await ownerApi.get(healthPath(projectId));
    assert.equal(owner.status, 200);
    assertHealthBody(owner.body, { actorUserId: ownerUserId, projectId, now: clock.now });
  });
});

// ===========================================================================
// T3 — GET only + no request-supplied path/owner/clock
// ===========================================================================
test('W445 authorized non-GET methods are 405 + Allow: GET; request query/header fields select nothing', async () => {
  await withRuntime(async ({ runtime, ownerApi, clock, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await ownerApi.get(healthPath(projectId));
    assert.equal(baseline.status, 200);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, healthPath(projectId), {
        projectId: ATTACK_PROJECT, ownerId: ATTACK_OWNER, now: '1999-01-01T00:00:00.000Z',
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.body.report, undefined);
      assert.equal(res.body.provenance, undefined);
      assert.equal(res.text.includes(ATTACK_OWNER), false);
    }
    const head = await ownerApi.call('HEAD', healthPath(projectId));
    assert.equal(head.status, 405, 'HEAD is not treated as GET');
    assert.equal(head.headers.get('allow'), 'GET');

    // Request-supplied query/header fields never select a project, owner, path
    // or clock: the same report as the plain GET is returned, actor from session.
    const query = new URLSearchParams({
      ownerId: ATTACK_OWNER,
      projectId: ATTACK_PROJECT,
      databasePath: ATTACK_PATH,
      now: '1999-01-01T00:00:00.000Z',
      evaluatedAt: '1999-01-01T00:00:00.000Z',
    });
    const spoof = await ownerApi.call(
      'GET', `${healthPath(projectId)}?${query.toString()}`, undefined,
      { 'x-database-path': ATTACK_PATH, 'x-project-id': ATTACK_PROJECT },
    );
    assert.equal(spoof.status, 200, spoof.text.slice(0, 400));
    assertHealthBody(spoof.body, { actorUserId: ownerUserId, projectId, now: clock.now });
    assert.deepEqual(spoof.body.report, baseline.body.report);
    assert.equal(spoof.text.includes(ATTACK_OWNER), false);
    assert.equal(spoof.text.includes(ATTACK_PROJECT), false);
    assert.equal(spoof.text.includes(ATTACK_PATH), false);
    assert.notEqual(spoof.body.actor.userId, ATTACK_OWNER);

  });
});

// ===========================================================================
// T4 — corrupt state and unavailable file fail closed 503, restore 200
// ===========================================================================
test('W445 corrupt integration state -> 503 state_corrupt; missing SQLite file -> 503 state_unavailable; restored -> 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dbPath }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const healthy = await ownerApi.get(healthPath(projectId));
    assert.equal(healthy.status, 200, healthy.text.slice(0, 400));

    // Persisted integration state that is not valid JSON fails closed.
    const key = 'v7.lifecycle.integration.state';
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at')
      .run(key, '{not-valid-json', iso(NOW));
    const corrupt = await ownerApi.get(healthPath(projectId));
    assert.equal(corrupt.status, 503, corrupt.text.slice(0, 400));
    assert.equal(corrupt.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt);
    assert.equal(corrupt.headers.get('cache-control'), 'no-store');
    assert.equal(corrupt.body.report, undefined);
    assert.equal(corrupt.body.provenance, undefined);
    assert.equal(corrupt.text.includes('not-valid-json'), false);
    assert.equal(corrupt.text.includes('sqlite'), false);
    // No repair was attempted: the corrupt bytes remain exactly as written.
    assert.equal(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(key).value_json, '{not-valid-json');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(key);

    const afterDelete = await ownerApi.get(healthPath(projectId));
    assert.equal(afterDelete.status, 200, afterDelete.text.slice(0, 300));

    // The read-only reader opens the SQLite file by path. If the file is not
    // available (renamed here), the route fails closed 503 rather than serving
    // a fabricated/empty report; the authorizer's open handle still works.
    let moved = false;
    try {
      renameSync(dbPath, `${dbPath}.w445-away`);
      moved = true;
      const unavailable = await ownerApi.get(healthPath(projectId));
      assert.equal(unavailable.status, 503, unavailable.text.slice(0, 400));
      assert.equal(unavailable.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable);
      assert.equal(unavailable.headers.get('cache-control'), 'no-store');
      assert.equal(unavailable.body.report, undefined);
      assert.equal(unavailable.body.provenance, undefined);
      assert.equal(unavailable.text.includes(dbPath), false);
    } finally {
      if (moved) renameSync(`${dbPath}.w445-away`, dbPath);
    }

    const restored = await ownerApi.get(healthPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 400));
    assert.ok(restored.body.report);
  });
});

// ===========================================================================
// T5 — in-memory runtime uses the SELECT-only memory branch
// ===========================================================================
test('W445 in-memory runtime (:memory:) reads the real report through the memory branch; observer 200, non-member 404, no data writes', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, nonmemberApi, clock, ownerUserId, observerId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const before = businessSnapshot(db);

    const owner = await ownerApi.get(healthPath(projectId));
    assert.equal(owner.status, 200, owner.text.slice(0, 500));
    assertHealthBody(owner.body, { actorUserId: ownerUserId, projectId, now: clock.now });

    const observer = await observerApi.get(healthPath(projectId));
    assert.equal(observer.status, 200, observer.text.slice(0, 500));
    assertHealthBody(observer.body, { actorUserId: observerId, projectId, now: clock.now });

    const nonmember = await nonmemberApi.get(healthPath(projectId));
    assert.equal(nonmember.status, 404);
    assert.equal(nonmember.body.report, undefined);

    assert.deepEqual(businessSnapshot(db), before, 'in-memory reads write no business row');
  }, { dbPath: ':memory:' });
});

// ===========================================================================
// T6 — the reader helper is strictly read-only on the SQLite file bytes
// ===========================================================================
test('W445 the wired file reader opens SQLite read-only: repeated helper reads leave db/WAL bytes unchanged', async () => {
  await withRuntime(async ({ runtime, ownerApi, dbPath, clock }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const expected = assessProjectHealthFromSqlite(dbPath, projectId, { now: iso(clock.now) });
    runtime.db.close();

    const beforeDb = sha256(readFileSync(dbPath));
    const walPath = `${dbPath}-wal`;
    const walBytes = () => {
      if (!existsSync(walPath)) return null;
      const bytes = readFileSync(walPath);
      return bytes.length === 0 ? null : sha256(bytes);
    };
    const beforeWal = walBytes();

    const reader = createV7ProjectHealthReader({ databasePath: dbPath, db: null });
    const first = reader(projectId, { now: iso(clock.now) });
    const second = reader(projectId, { now: iso(clock.now) });
    assert.deepEqual(second, first, 'repeated read-only loads are stable');
    assert.deepEqual(first.report, expected.report);
    assert.equal(first.readOnly, true);
    assert.equal(sha256(readFileSync(dbPath)), beforeDb, 'database file bytes must be unchanged');
    assert.equal(walBytes(), beforeWal, 'WAL data bytes must be unchanged');
  });
});

// ===========================================================================
// T7 — scope + wiring guard (app.js line budget, single registration, no request inputs)
// ===========================================================================
test('W445 wiring is minimal and additive: app.js stays under the 16,291-line budget, registers once, and reads no request-selected input', () => {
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
  assert.ok(helper.includes("principalAuthz.check(ctx, {"));
  assert.equal(helperCode.includes('Date.now'), false, 'the wiring never invents a clock');
  assert.equal(/c\.req\.(query|json|header|param|body)|\.req\.query|\.req\.header/.test(helperCode), false,
    'the wiring never reads request fields beyond the path matched in the gate');
  assert.equal(/writeFile|appendFile|mkdirSync|renameSync|unlinkSync|createWriteStream/.test(helperCode), false);
  assert.equal(readFileSync(join(HERE, '../src/v3-client.js'), 'utf8').includes('v3-v7-project-health-refresh'), true,
    'the owner on-demand Project Health UI is wired after SW-478');
});

test('W445 helper construction fails closed when principalAuthz is absent', () => {
  const fakeApp = { all() { throw new Error('must not register'); } };
  assert.throws(() => registerV7ProjectHealthRoute(fakeApp, {}), /principalAuthz\.check/);
  const reader = createV7ProjectHealthReader({ databasePath: '/nonexistent/w445.db', db: null });
  assert.equal(typeof reader, 'function');
});

test('W445 gate helper authorizes only this path with project read and passes the gate decision through', () => {
  const calls = [];
  const allow = (c, ctx, request) => { calls.push({ ctx, request }); return null; };
  const ctx = { kind: 'session' };
  const c = { req: { path: '/api/v1/v7/projects/p-445/health' } };
  assert.equal(authorizeProjectHealthGate(c, ctx, allow), null);
  assert.deepEqual(calls, [{ ctx, request: { type: 'project', id: 'p-445', action: 'read' } }]);

  // Exact shape only: no suffix, no trailing slash, no /api/v1/projects alias.
  for (const path of [
    '/api/v1/v7/projects/p-445/health/x',
    '/api/v1/v7/projects/p-445/health/',
    '/api/v1/projects/p-445/health',
    '/api/v1/v7/projects/p-445/healthz',
  ]) {
    assert.equal(authorizeProjectHealthGate({ req: { path } }, ctx, allow), undefined, path);
  }
  assert.equal(calls.length, 1, 'non-matching paths never authorize');

  const denied = { status: 404, denied: true };
  assert.equal(authorizeProjectHealthGate(c, ctx, () => denied), denied,
    'a gate denial response is returned unchanged');

  // Percent-encoded path segment is decoded the same way the w58 project routes do.
  authorizeProjectHealthGate({ req: { path: '/api/v1/v7/projects/p%2F445/health' } }, ctx,
    (cc, cx, request) => { calls.push({ request }); return null; });
  assert.equal(calls.at(-1).request.id, 'p/445');
});

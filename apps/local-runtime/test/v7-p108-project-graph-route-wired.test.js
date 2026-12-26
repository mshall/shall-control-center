// V7.1 P1-08 / SW-531 — project-scoped read-only Project Graph route WIRED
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
  existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { digestProjectDependencyGraph } from '../../../packages/shall-product/src/projectDependencyGraph.js';
import {
  PROJECT_GRAPH_ADAPTER_LIMITATIONS,
  PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_GRAPH_ADAPTER_SCHEMA,
  PROJECT_GRAPH_ADAPTER_VERSION,
  buildProjectGraphBundle,
  buildProjectGraphFromSqlite,
  loadProjectGraphSources,
} from '../src/projectGraphAdapter.js';
import {
  PROJECT_GRAPH_ROUTE_ERROR_CODES,
  PROJECT_GRAPH_ROUTE_LIMITATIONS,
  PROJECT_GRAPH_ROUTE_PATH,
  PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA,
  PROJECT_GRAPH_ROUTE_VERSION,
  createProjectGraphRouteHandler,
} from '../src/projectGraphRoute.js';
import {
  authorizeProjectGraphGate,
  createTrustedProjectScopeResolver,
  createV7ProjectGraphReader,
  registerV7ProjectGraphRoute,
} from '../src/v7ProjectGraphWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W531';
const ATTACK_PROJECT = 'ATTACKER_PROJECT_ID_W531';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W531/private.db';
const REPO_URL_SENTINEL = 'w531-private-repository-url.invalid';

const CLIENT_ID = '1234567890-w531test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w531', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5311', email: 'w531-owner@example.invalid', email_verified: true,
  name: 'W531 Owner', picture: 'https://example.invalid/w531-owner.png',
});
const OBSERVER_USER = Object.freeze({
  sub: 'google-sub-observer-5312', email: 'w531-observer@example.invalid', email_verified: true,
  name: 'W531 Observer', picture: 'https://example.invalid/w531-observer.png',
});
const NONMEMBER_USER = Object.freeze({
  sub: 'google-sub-nonmember-5313', email: 'w531-nonmember@example.invalid', email_verified: true,
  name: 'W531 Nonmember', picture: 'https://example.invalid/w531-nonmember.png',
});
const FOREIGN_USER = Object.freeze({
  sub: 'google-sub-foreign-5314', email: 'w531-foreign@example.invalid', email_verified: true,
  name: 'W531 Foreign', picture: 'https://example.invalid/w531-foreign.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const graphPath = (projectId) => `/api/v1/v7/projects/${encodeURIComponent(projectId)}/graph`;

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
      verifiedAt: new Date().toISOString(), method: 'w531-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w531-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w531-synthetic-test-identity' },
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w531-p108-'));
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
    const observerId = 'u_w531_observer';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(observerId, ownerTenantId, OBSERVER_USER.email, 'W531 Observer', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ownerOrgId, observerId, 'org_owner');

    // Same-tenant, other-organization owner: linked legitimately but has no
    // membership in the owner's organization.
    const nonmemberId = 'u_w531_nonmember';
    const otherOrgId = 'o_w531_other';
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(otherOrgId, ownerTenantId, 'W531 Other Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonmemberId, ownerTenantId, NONMEMBER_USER.email, 'W531 Nonmember', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(otherOrgId, nonmemberId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run('w_w531_other', otherOrgId, 'W531 Other Workspace');

    // Other tenant owner with its own workspace/project.
    const foreignTenantId = 't_w531_foreign';
    const foreignOrgId = 'o_w531_foreign';
    const foreignId = 'u_w531_foreign';
    const foreignWorkspaceId = 'w_w531_foreign';
    const foreignProjectId = 'p_w531_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run(foreignTenantId, 'w531-foreign', 'W531 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(foreignOrgId, foreignTenantId, 'W531 Foreign Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(foreignId, foreignTenantId, FOREIGN_USER.email, 'W531 Foreign Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(foreignOrgId, foreignId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(foreignWorkspaceId, foreignOrgId, 'W531 Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(foreignProjectId, foreignWorkspaceId, 'W531 Foreign Project', 'greenfield', 'active');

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

async function createOwnerProject(runtime, api, name = 'W531 synthetic project graph project') {
  const body = ok(await api.post('/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }), 'create project');
  assert.ok(body.project?.id, 'project id returned');
  return body.project.id;
}

function addRepository(db, projectId, id = 'repo_w531_main', name = 'w531-repo') {
  db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch) VALUES (?,?,?,?,?,?,?)')
    .run(id, projectId, 'github', 'w531', name, `https://${REPO_URL_SENTINEL}/private/repo`, 'main');
}

function assertGraphBody(body, { actorUserId, projectId, workspaceId, now }) {
  assert.deepEqual(Object.keys(body).sort(), [
    'actor', 'adapter', 'graph', 'limitations', 'projectId', 'provenance', 'readOnly', 'route', 'schema', 'version',
  ]);
  assert.equal(body.schema, PROJECT_GRAPH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.version, PROJECT_GRAPH_ROUTE_VERSION);
  assert.deepEqual(body.route, { method: 'GET', path: PROJECT_GRAPH_ROUTE_PATH });
  assert.equal(body.readOnly, true);
  assert.equal(body.projectId, projectId);
  assert.deepEqual(Object.keys(body.actor).sort(), ['accountId', 'source', 'userId']);
  assert.equal(body.actor.source, 'verified_session');
  assert.equal(body.actor.userId, actorUserId);
  assert.ok(typeof body.actor.accountId === 'string' && body.actor.accountId.length > 0);
  assert.deepEqual(body.adapter, { schema: PROJECT_GRAPH_ADAPTER_SCHEMA, version: PROJECT_GRAPH_ADAPTER_VERSION });

  assert.equal(body.graph.schema, 'shall.projectDependencyGraph.v1');
  assert.equal(body.graph.version, 1);
  assert.equal(body.graph.graphRevision, 1);
  assert.equal(body.graph.generatedAt, iso(now));
  assert.equal(body.graph.staleness.evaluatedAt, iso(now));
  assert.deepEqual(body.graph.scope.authorizedProjectIds, [projectId]);
  assert.deepEqual(body.graph.scope.authorizedWorkspaceIds, [workspaceId]);
  assert.equal(body.graph.scope.ownershipGrantsVisibility, false);
  assert.deepEqual(body.graph.corrections, []);
  assert.equal(digestProjectDependencyGraph(body.graph), body.graph.digest);

  assert.equal(body.provenance.schema, PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(body.provenance.version, 1);
  assert.equal(body.provenance.readOnly, true);
  assert.equal('provenanceDigest' in body, false, 'bundle-only provenance digest is not echoed');

  for (const limit of PROJECT_GRAPH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(limit));
  for (const limit of PROJECT_GRAPH_ADAPTER_LIMITATIONS) assert.ok(body.limitations.includes(limit));
  assert.equal('input' in body, false);
  assert.equal('sources' in body, false);
}

function validAuthContext() {
  return {
    kind: 'session',
    principal: { userId: 'u_w531_wiring', accountId: 'a_w531_wiring', status: 'active' },
    session: { accountId: 'a_w531_wiring', revokedAt: null },
  };
}

function captureRegistered(app, deps) {
  const registered = { path: null, handler: null };
  const fakeApp = { all(path, handler) { registered.path = path; registered.handler = handler; } };
  registerV7ProjectGraphRoute(fakeApp, deps);
  return registered;
}

function invokeRegistered(handler, { method = 'GET', projectId, authContext }) {
  const headers = {};
  const c = {
    req: { method, param: (name) => (name === 'projectId' ? projectId : undefined) },
    get: (key) => (key === 'authContext' ? authContext : undefined),
    header: (name, value) => { headers[name.toLowerCase()] = value; },
    json: (body, status) => ({ status, body, headers }),
  };
  return handler(c);
}

// ===========================================================================
// T1 — real owner GET: graph fidelity, digest, injected v7Now clock, no writes
// ===========================================================================
test('W531 owner GET is wired: real single-project graph, digest, provenance, injected v7Now clock, no data writes', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, clock, dbPath, ownerUserId, bootstrap }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    addRepository(db, projectId, 'repo_w531_main', 'w531-repo');
    const beforeData = businessSnapshot(db);

    const res = await ownerApi.get(graphPath(projectId));
    assert.equal(res.status, 200, `owner GET failed: ${res.text.slice(0, 600)}`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(res.headers.get('content-type')?.includes('application/json'));
    assertGraphBody(res.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now,
    });

    // The response is exactly the real adapter bundle for the single
    // authorized project and the injected app clock (a separate read-only
    // connection reads the same file).
    const direct = buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, null, { now: iso(clock.now) });
    assert.deepEqual(res.body.graph, direct.graph);
    assert.deepEqual(res.body.provenance, direct.provenance);
    assert.deepEqual(res.body.graph.scope.authorizedRepositoryIds, ['repo_w531_main']);

    // Honest empty evidence after 70 migrations: no package/contract tables,
    // so no invented edges; the workspace/project/repository nodes are real.
    assert.equal(res.body.graph.edges.length, 0);
    const kinds = res.body.graph.nodes.map((node) => node.kind).sort();
    assert.ok(kinds.includes('project'));
    assert.ok(kinds.includes('workspace'));
    assert.ok(kinds.includes('repository'));
    assert.ok(res.body.graph.nodes.every((node) => node.projectId === null || node.projectId === projectId));

    // No request/secret/path echo, no URL/local path from the repository row.
    assert.equal(res.text.includes(runtime.dir), false);
    assert.equal(res.text.includes('/Users/'), false);
    assert.equal(res.text.includes(REPO_URL_SENTINEL), false);
    assert.equal(res.text.includes('local_path'), false);
    assert.equal(res.text.includes(ATTACK_OWNER), false);

    // Clock authority: a changed v7NowFn instant moves the graph timestamps
    // and the digest-covered content exactly with the direct adapter read.
    clock.now = NOW + 2 * HOUR;
    const moved = await ownerApi.get(graphPath(projectId));
    assert.equal(moved.status, 200, moved.text.slice(0, 500));
    assertGraphBody(moved.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now,
    });
    assert.equal(moved.body.graph.generatedAt, iso(NOW + 2 * HOUR));
    assert.notEqual(moved.body.graph.generatedAt, res.body.graph.generatedAt);
    assert.notEqual(moved.body.graph.digest, res.body.graph.digest);
    const directMoved = buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, null, { now: iso(clock.now) });
    assert.deepEqual(moved.body.graph, directMoved.graph);
    assert.deepEqual(moved.body.provenance, directMoved.provenance);

    // Read-only: every table except the pre-existing auth-session slide is
    // unchanged across both GETs. (The auth gate itself slides the session's
    // last_seen_at/idle_expires_at, which is a WAL write outside this route;
    // T7 proves the file reader changes no byte at all.)
    assert.deepEqual(businessSnapshot(db), beforeData, 'no business table row changed or was added');
  });
});

// ===========================================================================
// T2 — central auth gate: signed-out 401, observer 200, non-member/foreign 404, role-less 403
// ===========================================================================
test('W531 auth gate: signed-out 401, observer 200, same-tenant non-member and foreign 404 (indistinguishable), role without read 403', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, nonmemberApi, foreignApi, anonymousApi, clock, observerId, ownerUserId, foreignProjectId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);

    const anon = await anonymousApi.get(graphPath(projectId));
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assert.equal(anon.body.graph, undefined);
    assert.equal(anon.body.provenance, undefined);

    assert.ok(observerApi, 'real signed-in observer exists');
    const observer = await observerApi.get(graphPath(projectId));
    assert.equal(observer.status, 200, observer.text.slice(0, 600));
    assertGraphBody(observer.body, {
      actorUserId: observerId, projectId, workspaceId: runtime.bootstrap.workspaceId, now: clock.now,
    });
    assert.equal(observer.body.actor.userId, observerId, 'actor is the session principal, not the owner');

    const nonmember = await nonmemberApi.get(graphPath(projectId));
    assert.equal(nonmember.status, 404);
    assert.equal(nonmember.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.equal(nonmember.body.graph, undefined);
    assert.equal(nonmember.text.includes('"graph"'), false);

    const foreign = await foreignApi.get(graphPath(projectId));
    assert.equal(foreign.status, 404);
    assert.equal(foreign.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.deepEqual(foreign.body, nonmember.body, 'foreign and non-member 404 bodies are indistinguishable');
    assert.equal(foreign.body.graph, undefined);

    // Cross-tenant project read by the instance owner is also 404 (membership
    // policy: an instance owner is not a wildcard for another tenant's rows).
    const ownerForeign = await ownerApi.get(graphPath(foreignProjectId));
    assert.equal(ownerForeign.status, 404);
    assert.equal(ownerForeign.body.graph, undefined);

    // A membership role that grants no read is denied 403 after the same
    // session previously got 200 through observer.
    setMembershipRoles(db, observerId, ['billing_auditor']);
    const denied = await observerApi.get(graphPath(projectId));
    assert.equal(denied.status, 403, denied.text.slice(0, 400));
    assert.equal(denied.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden);
    assert.equal(denied.body.graph, undefined);
    assert.equal(denied.text.includes('"graph"'), false);

    // Restoring the observer role makes the same session readable again.
    setMembershipRoles(db, observerId, ['observer']);
    const restored = await observerApi.get(graphPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assertGraphBody(restored.body, {
      actorUserId: observerId, projectId, workspaceId: runtime.bootstrap.workspaceId, now: clock.now,
    });

    // An archived project stays 403 for a read-role member.
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    const archived = await observerApi.get(graphPath(projectId));
    assert.equal(archived.status, 403);
    assert.equal(archived.body.graph, undefined);
    db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);

    const owner = await ownerApi.get(graphPath(projectId));
    assert.equal(owner.status, 200);
    assertGraphBody(owner.body, {
      actorUserId: ownerUserId, projectId, workspaceId: runtime.bootstrap.workspaceId, now: clock.now,
    });
  });
});

// ===========================================================================
// T3 — GET only + no request-supplied path/owner/clock
// ===========================================================================
test('W531 authorized non-GET methods are 405 + Allow: GET; request query/header fields select nothing', async () => {
  await withRuntime(async ({ runtime, ownerApi, clock, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await ownerApi.get(graphPath(projectId));
    assert.equal(baseline.status, 200);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, graphPath(projectId), {
        projectId: ATTACK_PROJECT, ownerId: ATTACK_OWNER, now: '1999-01-01T00:00:00.000Z',
      });
      assert.equal(res.status, 405, `${method} must be 405, got ${res.status} ${res.text.slice(0, 300)}`);
      assert.equal(res.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.body.graph, undefined);
      assert.equal(res.body.provenance, undefined);
      assert.equal(res.text.includes(ATTACK_OWNER), false);
      assert.equal(res.text.includes(ATTACK_PROJECT), false);
    }
    const head = await ownerApi.call('HEAD', graphPath(projectId));
    assert.equal(head.status, 405, 'HEAD is not treated as GET');
    assert.equal(head.headers.get('allow'), 'GET');

    // Request-supplied query/header fields never select a project, owner, path
    // or clock: the same graph as the plain GET is returned, actor from session.
    const query = new URLSearchParams({
      ownerId: ATTACK_OWNER,
      projectId: ATTACK_PROJECT,
      databasePath: ATTACK_PATH,
      now: '1999-01-01T00:00:00.000Z',
      generatedAt: '1999-01-01T00:00:00.000Z',
      observations: '{"w531":[]}',
    });
    const spoof = await ownerApi.call(
      'GET', `${graphPath(projectId)}?${query.toString()}`, undefined,
      { 'x-database-path': ATTACK_PATH, 'x-project-id': ATTACK_PROJECT },
    );
    assert.equal(spoof.status, 200, spoof.text.slice(0, 400));
    assertGraphBody(spoof.body, {
      actorUserId: ownerUserId, projectId, workspaceId: runtime.bootstrap.workspaceId, now: clock.now,
    });
    assert.deepEqual(spoof.body.graph, baseline.body.graph);
    assert.equal(spoof.text.includes(ATTACK_OWNER), false);
    assert.equal(spoof.text.includes(ATTACK_PROJECT), false);
    assert.equal(spoof.text.includes(ATTACK_PATH), false);
    assert.notEqual(spoof.body.actor.userId, ATTACK_OWNER);
  });
});

// ===========================================================================
// T4 — handler wiring mappings: 400 / 405 / 401 / 500 invalid configuration
// ===========================================================================
test('W531 registered handler mappings: 400 bad id, 401 missing session, 405 method, 500 invalid_configuration when no trusted anchor can be established', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dbPath }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    let checks = 0;
    const fakeAuthz = {
      check: () => { checks += 1; return { allowed: true, type: 'project', id: projectId, action: 'read' }; },
      accessibleIds: () => [],
    };
    let nowCalls = 0;
    const { path, handler } = captureRegistered(null, {
      databasePath: dbPath, db, now: () => { nowCalls += 1; return NOW; }, principalAuthz: fakeAuthz,
    });
    assert.ok(handler, 'handler was captured');
    assert.equal(path, PROJECT_GRAPH_ROUTE_PATH);
    const reg = { handler };

    const auth = validAuthContext();

    // 401: the handler itself fails closed on a missing verified session.
    const missingAuth = await invokeRegistered(reg.handler, { projectId, authContext: null });
    assert.equal(missingAuth.status, 401);
    assert.equal(missingAuth.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assert.equal(missingAuth.body.graph, undefined);

    // 400: malformed id is rejected before authorization/clock/read.
    for (const badId of [' ', '', ' a', 'a/b', 'x'.repeat(161)]) {
      const bad = await invokeRegistered(reg.handler, { projectId: badId, authContext: auth });
      assert.equal(bad.status, 400, `bad id ${JSON.stringify(badId)} -> ${bad.status}`);
      assert.equal(bad.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId);
      assert.equal(bad.body.graph, undefined);
    }
    assert.equal(checks, 0, 'bad ids never reach authorization');

    // 405: authorized non-GET reaches the handler's method gate, not a read.
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      const res = await invokeRegistered(reg.handler, { method, projectId, authContext: auth });
      assert.equal(res.status, 405, method);
      assert.equal(res.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.allow, 'GET');
      assert.equal(res.body.graph, undefined);
    }
    assert.equal(checks, 0, 'non-GET never reaches authorization');

    // 500: authorization allows the project but the server-derived anchor has
    // no authorized workspace (accessibleIds = []) and no direct share, so the
    // resolver returns null -> invalid_configuration; no clock/read occurs.
    const noAnchor = await invokeRegistered(reg.handler, { projectId, authContext: auth });
    assert.equal(noAnchor.status, 500, JSON.stringify(noAnchor.body).slice(0, 400));
    assert.equal(noAnchor.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration);
    assert.deepEqual(Object.keys(noAnchor.body).sort(), ['code', 'error']);
    assert.equal(noAnchor.body.graph, undefined);
    assert.equal(checks, 1, 'authorization was attempted once before the anchor failed');
    assert.equal(nowCalls, 0, 'no clock read when the trusted anchor cannot be established');
  });
});

// ===========================================================================
// T5 — 503 mappings: unavailable file and corrupt state fail closed/restore
// ===========================================================================
test('W531 503 mappings: missing SQLite file -> state_unavailable (live), corrupt bytes -> state_corrupt (handler), restored -> 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dbPath, dir }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const healthy = await ownerApi.get(graphPath(projectId));
    assert.equal(healthy.status, 200, healthy.text.slice(0, 400));

    // The read-only reader opens SQLite by path. If the file is unavailable
    // (renamed here), the route fails closed 503 with a fixed body, no path.
    let moved = false;
    try {
      renameSync(dbPath, `${dbPath}.w531-away`);
      moved = true;
      const unavailable = await ownerApi.get(graphPath(projectId));
      assert.equal(unavailable.status, 503, unavailable.text.slice(0, 400));
      assert.equal(unavailable.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable);
      assert.equal(unavailable.headers.get('cache-control'), 'no-store');
      assert.deepEqual(Object.keys(unavailable.body).sort(), ['code', 'error']);
      assert.equal(unavailable.body.graph, undefined);
      assert.equal(unavailable.text.includes(dbPath), false);
      assert.equal(unavailable.text.includes('sqlite'), false);
    } finally {
      if (moved) renameSync(`${dbPath}.w531-away`, dbPath);
    }

    const restored = await ownerApi.get(graphPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 400));
    assert.ok(restored.body.graph);

    // Corrupt persisted bytes through the real read-only adapter → the route
    // handler maps the typed SQLite failure to 503 state_corrupt with a fixed
    // body and never echoes the driver text or path.
    const garbage = join(dir, 'garbage-w531.sqlite');
    writeFileSync(garbage, 'not a sqlite database W531');
    const handler = createProjectGraphRouteHandler({
      authorizeProject: () => ({ allowed: true }),
      readProjectGraph: createV7ProjectGraphReader({ databasePath: garbage, db: null }),
      now: () => NOW,
    });
    const corrupt = await handler({ method: 'GET', authContext: validAuthContext(), projectId });
    assert.equal(corrupt.status, 503, JSON.stringify(corrupt.body));
    assert.equal(corrupt.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt);
    assert.deepEqual(Object.keys(corrupt.body).sort(), ['code', 'error']);
    assert.equal(corrupt.headers['cache-control'], 'no-store');
    assert.equal(JSON.stringify(corrupt.body).includes('garbage-w531'), false);
    assert.equal(JSON.stringify(corrupt.body).includes('sqlite'), false);
  });
});

// ===========================================================================
// T6 — 500 unsafe_response live: a path-shaped persisted label is withheld
// ===========================================================================
test('W531 live 500 mapping: a path-shaped persisted project label is withheld as unsafe_response, no secret echo, restored 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const original = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId).name;
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('/workspace/w531-private-label', projectId);
    try {
      const res = await ownerApi.get(graphPath(projectId));
      assert.equal(res.status, 500, res.text.slice(0, 400));
      assert.equal(res.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse);
      assert.deepEqual(Object.keys(res.body).sort(), ['code', 'error']);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.body.graph, undefined);
      assert.equal(res.text.includes('w531-private-label'), false);
    } finally {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(original, projectId);
    }
    const restored = await ownerApi.get(graphPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 400));
    assert.ok(restored.body.graph);
  });
});

// ===========================================================================
// T7 — in-memory runtime uses the SELECT-only memory builder branch
// ===========================================================================
test('W531 in-memory runtime (:memory:) reads the graph through the memory builder; observer 200, non-member 404, no data writes', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, nonmemberApi, clock, ownerUserId, observerId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const before = businessSnapshot(db);

    const owner = await ownerApi.get(graphPath(projectId));
    assert.equal(owner.status, 200, owner.text.slice(0, 500));
    assertGraphBody(owner.body, {
      actorUserId: ownerUserId, projectId, workspaceId: runtime.bootstrap.workspaceId, now: clock.now,
    });

    const direct = buildProjectGraphBundle(
      loadProjectGraphSources(db, { authorizedProjectIds: [projectId] }), null, { now: iso(clock.now) },
    );
    assert.deepEqual(owner.body.graph, direct.graph);
    assert.deepEqual(owner.body.provenance, direct.provenance);

    const observer = await observerApi.get(graphPath(projectId));
    assert.equal(observer.status, 200, observer.text.slice(0, 500));
    assertGraphBody(observer.body, {
      actorUserId: observerId, projectId, workspaceId: runtime.bootstrap.workspaceId, now: clock.now,
    });

    const nonmember = await nonmemberApi.get(graphPath(projectId));
    assert.equal(nonmember.status, 404);
    assert.equal(nonmember.body.graph, undefined);

    assert.deepEqual(businessSnapshot(db), before, 'in-memory reads write no business row');
  }, { dbPath: ':memory:' });
});

// ===========================================================================
// T8 — the file reader is strictly read-only: db/WAL bytes unchanged, writes refused
// ===========================================================================
test('W531 the wired file reader opens SQLite read-only: repeated helper reads leave db/WAL bytes unchanged and the handle refuses INSERT', async () => {
  await withRuntime(async ({ runtime, ownerApi, dbPath, clock }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const expected = buildProjectGraphFromSqlite(dbPath, { authorizedProjectIds: [projectId] }, null, { now: iso(clock.now) });
    runtime.db.close();

    const beforeDb = sha256(readFileSync(dbPath));
    const walPath = `${dbPath}-wal`;
    const walBytes = () => {
      if (!existsSync(walPath)) return null;
      const bytes = readFileSync(walPath);
      return bytes.length === 0 ? null : sha256(bytes);
    };
    const beforeWal = walBytes();

    const reader = createV7ProjectGraphReader({ databasePath: dbPath, db: null });
    const first = reader(projectId, { now: iso(clock.now) });
    const second = reader(projectId, { now: iso(clock.now) });
    assert.deepEqual(second, first, 'repeated read-only loads are stable');
    assert.deepEqual(first.graph, expected.graph);
    assert.deepEqual(first.provenance, expected.provenance);
    assert.equal(first.readOnly, true);
    assert.equal(sha256(readFileSync(dbPath)), beforeDb, 'database file bytes must be unchanged');
    assert.equal(walBytes(), beforeWal, 'WAL data bytes must be unchanged');

    const ro = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.throws(() => ro.prepare(
        'INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)',
      ).run('p_w531_write', 'missing', 'W531 should not be written', 'greenfield', 'active'));
    } finally {
      ro.close();
    }
    assert.equal(sha256(readFileSync(dbPath)), beforeDb, 'a refused write changed no byte');
  });
});

// ===========================================================================
// T9 — trusted expected-project-scope anchor (unit, real DB rows)
// ===========================================================================
test('W531 scope resolver anchor: exact DB workspace + repository rows, direct project-share fallback, fail closed when no trusted anchor exists', async () => {
  await withRuntime(async ({ runtime, db, ownerApi }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const workspaceId = runtime.bootstrap.workspaceId;
    addRepository(db, projectId, 'repo_w531_a', 'w531-a');
    addRepository(db, projectId, 'repo_w531_b', 'w531-b');

    const ctx = { principal: { accountId: 'acct-w531', userId: 'user-w531' } };
    const authzFor = ({ workspaces = [], projects = [projectId], grants = [] } = {}) => ({
      accessibleIds: (c, request) => (request.type === 'workspace' ? workspaces
        : request.type === 'project' ? projects : []),
      shareProvider: () => grants,
    });
    const resolverFor = (authz) => createTrustedProjectScopeResolver({ db, principalAuthz: authz });

    // Exact anchor from the server/auth project+workspace read scope + the
    // project's sorted repository child rows.
    const anchored = await resolverFor(authzFor({ workspaces: [workspaceId] }))(ctx, projectId);
    assert.deepEqual(anchored, {
      authorizedWorkspaceIds: [workspaceId],
      authorizedRepositoryIds: ['repo_w531_a', 'repo_w531_b'],
    });

    // Fail closed when the workspace is outside the principal's authorized
    // workspace read scope and there is no exact project-share anchor.
    assert.equal(await resolverFor(authzFor({ workspaces: ['ws_w531_foreign'] }))(ctx, projectId), null);
    assert.equal(await resolverFor(authzFor({ workspaces: [] }))(ctx, projectId), null);
    // Fail closed when the project itself is not in the authorized project scope.
    assert.equal(await resolverFor(authzFor({ workspaces: [workspaceId], projects: [] }))(ctx, projectId), null);

    // Direct project share (a project grant does not grant the parent
    // workspace): the exact project share is the anchor.
    const grant = { accountId: 'acct-w531', resourceType: 'project', resourceId: projectId,
      actions: ['read'], revokedAt: null, expiresAt: null };
    const shared = await resolverFor(authzFor({ workspaces: [], grants: [grant] }))(ctx, projectId);
    assert.deepEqual(shared, anchored);
    for (const badGrant of [
      { ...grant, actions: ['write'] },
      { ...grant, resourceId: 'p_w531_other' },
      { ...grant, revokedAt: '2026-12-22T00:00:00.000Z' },
      { ...grant, accountId: 'acct-w531-other' },
    ]) {
      assert.equal(await resolverFor(authzFor({ workspaces: [], grants: [badGrant] }))(ctx, projectId), null);
    }

    // Missing project row, missing workspace row and missing principal all
    // fail closed without establishing an anchor.
    assert.equal(await resolverFor(authzFor({ workspaces: [workspaceId] }))(ctx, 'p_w531_missing'), null);

    const originalWorkspace = db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(projectId).workspace_id;
    try {
      db.exec('PRAGMA foreign_keys = OFF');
      try {
        db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run('ws_w531_missing', projectId);
        assert.equal(await resolverFor(authzFor({ workspaces: [workspaceId] }))(ctx, projectId), null,
          'a project row pointing at a missing workspace fails closed');
      } finally {
        db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(originalWorkspace, projectId);
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }

    // Source-row workspace tamper to another persisted foreign workspace: the
    // anchor rejects it unless the principal is authorized for that workspace.
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(
      'ws_w531_tamper', db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(originalWorkspace).org_id,
      'W531 Tamper Workspace',
    );
    try {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run('ws_w531_tamper', projectId);
      assert.equal(await resolverFor(authzFor({ workspaces: [workspaceId] }))(ctx, projectId), null,
        'tampered workspace outside the authorized scope is rejected');
      assert.deepEqual(
        await resolverFor(authzFor({ workspaces: ['ws_w531_tamper'] }))(ctx, projectId),
        { authorizedWorkspaceIds: ['ws_w531_tamper'], authorizedRepositoryIds: ['repo_w531_a', 'repo_w531_b'] },
        'a workspace the principal is already authorized to read is still a valid authorized anchor',
      );
    } finally {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(originalWorkspace, projectId);
    }

    assert.equal(await resolverFor(authzFor({ workspaces: [], grants: [grant] }))({}, projectId), null,
      'a context without a principal cannot fall back to a share anchor');

    assert.throws(() => createTrustedProjectScopeResolver({ principalAuthz: authzFor() }), /prepare/);
    assert.throws(() => createTrustedProjectScopeResolver({ db }), /accessibleIds/);
  });
});

// ===========================================================================
// T10 — gate helper: exact path only, project read, decision passthrough
// ===========================================================================
test('W531 gate helper authorizes only this path with project read and passes the gate decision through', () => {
  const calls = [];
  const allow = (c, ctx, request) => { calls.push({ ctx, request }); return null; };
  const ctx = { kind: 'session' };
  const c = { req: { path: '/api/v1/v7/projects/p-531/graph' } };
  assert.equal(authorizeProjectGraphGate(c, ctx, allow), null);
  assert.deepEqual(calls, [{ ctx, request: { type: 'project', id: 'p-531', action: 'read' } }]);

  // Exact shape only: no suffix, no trailing slash, no /api/v1/projects alias.
  for (const path of [
    '/api/v1/v7/projects/p-531/graph/x',
    '/api/v1/v7/projects/p-531/graph/',
    '/api/v1/projects/p-531/graph',
    '/api/v1/v7/projects/p-531/graphz',
    '/api/v1/v7/projects/p-531/health',
    '/api/v1/v7/projects//graph',
  ]) {
    assert.equal(authorizeProjectGraphGate({ req: { path } }, ctx, allow), undefined, path);
  }
  assert.equal(calls.length, 1, 'non-matching paths never authorize');

  const denied = { status: 404, denied: true };
  assert.equal(authorizeProjectGraphGate(c, ctx, () => denied), denied,
    'a gate denial response is returned unchanged');

  // Percent-encoded path segment is decoded the same way the w58 project routes do.
  authorizeProjectGraphGate({ req: { path: '/api/v1/v7/projects/p%2F531/graph' } }, ctx,
    (cc, cx, request) => { calls.push({ request }); return null; });
  assert.equal(calls.at(-1).request.id, 'p/531');
});

// ===========================================================================
// T11 — wiring source guards: line budget, registration order, no request input
// ===========================================================================
test('W531 wiring is minimal and additive: app.js stays under the 16,291-line budget at its 16,290-line base, registers once after project health, and the helper reads no request-selected input', () => {
  const appSource = readFileSync(join(HERE, '../src/app.js'), 'utf8');
  // APPJS-EXTRACTION-5: the central auth gate body moved to requestAuthGate.js.
  const gateSource = readFileSync(join(HERE, '../src/requestAuthGate.js'), 'utf8');
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.ok(lines < 14783, `app.js line budget: ${lines} < 14783`);
  assert.equal(lines, 14782, 'app.js stays at the validated 16,290-line base count');
  assert.equal((appSource.match(/registerV7ProjectGraphRoute\(app/g) ?? []).length, 1,
    'the project graph route is registered exactly once');
  assert.equal((gateSource.match(/authorizeProjectGraphGate\(c, ctx, authzRequire\)/g) ?? []).length, 1,
    'requestAuthGate.js has one explicit project graph branch');
  assert.ok(appSource.includes("from './v7ProjectGraphWiring.js'"));
  assert.ok(appSource.includes('registerV7ProjectGraphRoute(app, { databasePath, db, now: v7NowFn, principalAuthz })'));

  // Registration is after project health (and after the injected v7 clock).
  const healthRegistration = appSource.indexOf('registerV7ProjectHealthRoute(app, {');
  const graphRegistration = appSource.indexOf('registerV7ProjectGraphRoute(app, {');
  assert.ok(healthRegistration > 0 && graphRegistration > healthRegistration,
    'project graph registration follows project health registration');
  assert.ok(appSource.indexOf('const v7NowFn =') < graphRegistration,
    'registration happens after the injected v7 clock exists');

  // Gate branch is after project health and before the instance-owner fallthrough.
  const healthGate = gateSource.indexOf('authorizeProjectHealthGate(c, ctx, authzRequire)');
  const graphGate = gateSource.indexOf('authorizeProjectGraphGate(c, ctx, authzRequire)');
  const fallthrough = gateSource.lastIndexOf(
    'this route is restricted to the instance owner until per-principal authorization is wired');
  assert.ok(graphGate > healthGate && graphGate < fallthrough,
    'graph gate branch follows project health and precedes the owner fallthrough');

  const helper = readFileSync(join(HERE, '../src/v7ProjectGraphWiring.js'), 'utf8');
  const helperCode = helper.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(helper.includes("databasePath === ':memory:'"));
  assert.ok(helper.includes('loadProjectGraphSources(db, scope)'));
  assert.ok(helper.includes('buildProjectGraphFromSqlite(databasePath, scope, null, { now })'));
  assert.ok(helper.includes("principalAuthz.check(ctx, {"));
  assert.ok(helper.includes('expectedProjectScope: createTrustedProjectScopeResolver({ db, principalAuthz })'));
  assert.equal(helperCode.includes('Date.now'), false, 'the wiring never invents a clock');
  assert.equal(/c\.req\.(query|json|header|param|body)|\.req\.query|\.req\.header/.test(helperCode), false,
    'the wiring never reads request fields beyond the path matched in the gate');
  assert.equal(/writeFile|appendFile|mkdirSync|renameSync|unlinkSync|createWriteStream/.test(helperCode), false);
  // Only the single authorized project goes to the adapter; observations are
  // always null (server-owned; the runtime persists no manifest/contract rows).
  assert.ok(helper.includes('{ authorizedProjectIds: [projectId] }'));
  assert.ok(helper.includes('loadProjectGraphSources(db, scope), null, { now }'));
  assert.ok(helper.includes('buildProjectGraphFromSqlite(databasePath, scope, null, { now })'));
  assert.equal(helper.includes('v3-client'), false, 'no v3-client change is part of this wiring');
});

test('W531 helper construction fails closed when principalAuthz is absent', () => {
  const fakeApp = { all() { throw new Error('must not register'); } };
  assert.throws(() => registerV7ProjectGraphRoute(fakeApp, {}), /principalAuthz\.check/);
  const reader = createV7ProjectGraphReader({ databasePath: '/nonexistent/w531.db', db: null });
  assert.equal(typeof reader, 'function');
});

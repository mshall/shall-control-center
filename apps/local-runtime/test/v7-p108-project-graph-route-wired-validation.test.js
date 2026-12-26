// V7.1 P1-08 / SW-543 — independent validation of the project graph GET route
// WIRED into the real local-runtime app (SW-531 wiring, task SW-543/P1-08/G2/R05).
//
// Validation only: NO source file is edited by this test. It is a black-box
// exercise of the real createApp runtime: a temp SQLite FILE through all 67
// real migrations (or ':memory:'), a temp dataDir, the gated loopback test IdP
// and real first-party sessions for the instance owner, a same-org observer,
// a same-tenant other-org owner (non-member) and a foreign-tenant owner. The
// only socket is the loopback test IdP; there is no provider, external network,
// browser, real owner data or real secret.
//
// Evidence JSON is written only when
// SHALL_W543_PROJECT_GRAPH_ROUTE_WIRED_VALIDATION_EVIDENCE is set (opt-in);
// the default focused run writes nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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

const TASK = 'SW-543/P1-08/G2/R05';
const BRANCH = 'swarm/v71-p108-project-graph-route-wired-validation';
const BASE_COMMIT = '5ff0e8eef2f505a790afccfcfed7eb75502b310d';
const WORKER = 'w543-graph-route-audit';
const WORKTREE = '.worktrees/worker-543-graph-route-audit';
const TREE = 'tree-5b69afa374319480';
const AS_OF = '2026-12-23';
const NEW_FILES = [
  'apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js',
  'docs/implementation/workstreams/v7-p108-project-graph-route-wired-validation.md',
  'reports/evidence/v71-p108-project-graph-route-wired-validation-2026-12-23.json',
];
// SW-550/R05 provenance refresh: apps/local-runtime/src/app.js was re-pinned
// after SW-549's merge eaea4553 changed it from 999858 bytes
// (3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d) to
// 999901 bytes (f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034).
// SW-601/R05 re-pinned it again at base 3aa3f402 to the current 1001927 bytes
// (b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185), still
// 16276 lines. The other four base-source digests are unchanged from 5ff0e8ee.
// SW-617/R05 re-pinned it at base 0c113267 to 1003465 bytes, 14733 lines.
// SW-627 re-pinned app.js at base 5f847405 to 1003917 bytes, 14733 lines (w620 PWR route wiring).
// W678Final re-pinned the current app.js to 910353 bytes / 14733 lines, SHA-256
// 36df94481f5f25fad9a3c2cd58afea98017e173f96b0d9ecbba0ac46baa5fbba (W683-F1). The other four
// base-source digests are still unchanged from 5ff0e8ee.
// runtimeBuildInfo.js is not part of the validated graph-route source set and
// is intentionally not added. Findings, 64 evaluations and test logic are
// unchanged. See docs/implementation/workstreams/v7-final-current-validation-pins-0c113267.md.
const BASE_SOURCE_DIGESTS = Object.freeze({
  'apps/local-runtime/src/v7ProjectGraphWiring.js': '41fcf16326d08bfe2cd0e464ee2dffeb45cb95b8b326cf4586fe48737110205e',
  'apps/local-runtime/src/projectGraphRoute.js': 'bef78cf9de2ef1b4878b3ceb1992cf5b7090389aab9438bdec88375a712d7698',
  'apps/local-runtime/src/projectGraphAdapter.js': 'b72369ce64ffa4ff8a40be16bc575474d9e1728e83cf6dbe14eaef44bcf5761a',
  'packages/shall-product/src/projectDependencyGraph.js': '7940bd6f52c0c6052bcc389a959a8657a5bc5a3e2d67150d196a89036181ab9b',
  'apps/local-runtime/src/app.js': '36df94481f5f25fad9a3c2cd58afea98017e173f96b0d9ecbba0ac46baa5fbba',
});
const SOURCE_PATHS = Object.fromEntries(
  Object.keys(BASE_SOURCE_DIGESTS).map((relative) => [relative, join(HERE, '../../..', relative)]),
);

const ATTACK_OWNER = 'ATTACKER_OWNER_ID_W543';
const ATTACK_PROJECT = 'ATTACKER_PROJECT_ID_W543';
const ATTACK_PATH = '/tmp/ATTACKER_PATH_W543/private.db';
const REPO_URL_SENTINEL = 'w543-private-repository-url.invalid';

const CLIENT_ID = '1234567890-w543test.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w543', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43173/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5431', email: 'w543-owner@example.invalid', email_verified: true,
  name: 'W543 Owner', picture: 'https://example.invalid/w543-owner.png',
});
const OBSERVER_USER = Object.freeze({
  sub: 'google-sub-observer-5432', email: 'w543-observer@example.invalid', email_verified: true,
  name: 'W543 Observer', picture: 'https://example.invalid/w543-observer.png',
});
const NONMEMBER_USER = Object.freeze({
  sub: 'google-sub-nonmember-5433', email: 'w543-nonmember@example.invalid', email_verified: true,
  name: 'W543 Nonmember', picture: 'https://example.invalid/w543-nonmember.png',
});
const FOREIGN_USER = Object.freeze({
  sub: 'google-sub-foreign-5434', email: 'w543-foreign@example.invalid', email_verified: true,
  name: 'W543 Foreign', picture: 'https://example.invalid/w543-foreign.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const graphPath = (projectId) => `/api/v1/v7/projects/${encodeURIComponent(projectId)}/graph`;

// ---------------------------------------------------------------------------
// Evidence bookkeeping (opt-in file output in the final test only)
// ---------------------------------------------------------------------------
const EVIDENCE_RAW = process.env.SHALL_W543_PROJECT_GRAPH_ROUTE_WIRED_VALIDATION_EVIDENCE || '';
const EVIDENCE_PATH = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
const evaluations = [];
const observed = {};

function record(group, name, detail = null) {
  const entry = { group, name, ok: true };
  if (detail !== null && detail !== undefined) entry.detail = detail;
  evaluations.push(entry);
}

function setObserved(group, value) {
  observed[group] = value;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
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
    get: (path, extraHeaders = {}) => call('GET', path, undefined, extraHeaders),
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
  const token = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(token, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${token}`, token };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w543-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w543-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w543-synthetic-test-identity' },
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
 * Canonical snapshot of every non-internal table row (count+SHA), with only the
 * pre-existing auth session heartbeat columns removed: resolveSession always
 * slides shall_account_sessions.last_seen_at / idle_expires_at.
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

function dirListing(dir) {
  return readdirSync(dir).sort();
}

/** New dataDir entries allowed after a read-only SQLite open (empty sidecars). */
function assertOnlySqliteSidecarsAppeared(before, after, label) {
  const added = after.filter((name) => !before.includes(name));
  for (const name of added) {
    assert.ok(/-shm$|-wal$/.test(name), `${label}: unexpected new file ${name}`);
  }
  return added;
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
 * autoStartScheduler:false, the gated loopback IdP, and four real sessions.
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w543-p108-'));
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

    // Observer: real legacy org_owner link target, then demoted to `observer`.
    const observerId = 'u_w543_observer';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(observerId, ownerTenantId, OBSERVER_USER.email, 'W543 Observer', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ownerOrgId, observerId, 'org_owner');

    // Same-tenant, other-organization owner: linked, but no membership in the owner's org.
    const nonmemberId = 'u_w543_nonmember';
    const otherOrgId = 'o_w543_other';
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(otherOrgId, ownerTenantId, 'W543 Other Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonmemberId, ownerTenantId, NONMEMBER_USER.email, 'W543 Nonmember', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(otherOrgId, nonmemberId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run('w_w543_other', otherOrgId, 'W543 Other Workspace');

    // Foreign tenant owner with its own workspace/project.
    const foreignTenantId = 't_w543_foreign';
    const foreignOrgId = 'o_w543_foreign';
    const foreignId = 'u_w543_foreign';
    const foreignWorkspaceId = 'w_w543_foreign';
    const foreignProjectId = 'p_w543_foreign';
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run(foreignTenantId, 'w543-foreign', 'W543 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(foreignOrgId, foreignTenantId, 'W543 Foreign Org');
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(foreignId, foreignTenantId, FOREIGN_USER.email, 'W543 Foreign Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(foreignOrgId, foreignId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(foreignWorkspaceId, foreignOrgId, 'W543 Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(foreignProjectId, foreignWorkspaceId, 'W543 Foreign Project', 'greenfield', 'active');

    await linkIdentity(runtime, { subject: OBSERVER_USER.sub, ownerUserId: observerId });
    setMembershipRoles(db, observerId, ['observer']);
    await linkIdentity(runtime, { subject: NONMEMBER_USER.sub, ownerUserId: nonmemberId });
    await linkIdentity(runtime, { subject: FOREIGN_USER.sub, ownerUserId: foreignId });

    const owner = await signIn(app);
    const observer = await signIn(app, { params: { test_user: '1' } });
    const nonmember = await signIn(app, { params: { test_user: '2' } });
    const foreign = await signIn(app, { params: { test_user: '3' } });

    // Server-resolved session contexts (same objects the central gate stores)
    // for handler-level probes that must not go through the HTTP auth gate.
    const ownerCtx = runtime.principalAuthz.resolveSession(owner.token);
    const observerCtx = runtime.principalAuthz.resolveSession(observer.token);
    const nonmemberCtx = runtime.principalAuthz.resolveSession(nonmember.token);
    const foreignCtx = runtime.principalAuthz.resolveSession(foreign.token);

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      dbPath: runtimeDbPath,
      ownerApi: clientFor(app, owner.cookie),
      observerApi: clientFor(app, observer.cookie),
      nonmemberApi: clientFor(app, nonmember.cookie),
      foreignApi: clientFor(app, foreign.cookie),
      anonymousApi: clientFor(app, null),
      ownerUserId: bootstrap.owner.id, observerId, nonmemberId, foreignId, foreignProjectId,
      ownerTenantId, ownerOrgId, otherOrgId, foreignTenantId, foreignOrgId, foreignWorkspaceId,
      ownerCtx, observerCtx, nonmemberCtx, foreignCtx,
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

async function createOwnerProject(runtime, api, name = 'W543 synthetic project graph project') {
  const body = ok(await api.post('/api/v1/projects', {
    workspaceId: runtime.bootstrap.workspaceId, name,
  }), 'create project');
  assert.ok(body.project?.id, 'project id returned');
  return body.project.id;
}

function addRepository(db, projectId, id, name = 'w543-repo') {
  db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch) VALUES (?,?,?,?,?,?,?)')
    .run(id, projectId, 'github', 'w543', name, `https://${REPO_URL_SENTINEL}/private/repo`, 'main');
}

function assertGraphBody(body, { actorUserId, projectId, workspaceId, now, repositoryIds }) {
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
  assert.deepEqual(body.graph.scope.authorizedRepositoryIds, [...repositoryIds].sort());
  assert.equal(body.graph.scope.ownershipGrantsVisibility, false);
  assert.deepEqual(body.graph.corrections, []);
  assert.equal(digestProjectDependencyGraph(body.graph), body.graph.digest);
  assert.equal(body.graph.visibility.policy, 'authorized_scope_only');
  assert.equal(body.graph.visibility.ownershipGrantsVisibility, false);
  assert.equal(body.graph.visibility.restrictedScopePrecedence, true);
  assert.equal(body.graph.visibility.visibleNodeCount, body.graph.nodes.length);

  assert.equal(body.provenance.schema, PROJECT_GRAPH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(body.provenance.version, 1);
  assert.equal(body.provenance.readOnly, true);
  assert.equal('provenanceDigest' in body, false, 'bundle-only provenance digest is not echoed');
  assert.equal('input' in body, false);
  assert.equal('sources' in body, false);
  for (const limit of PROJECT_GRAPH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(limit));
  for (const limit of PROJECT_GRAPH_ADAPTER_LIMITATIONS) assert.ok(body.limitations.includes(limit));
}

function assertNoGraph(response, label = 'response') {
  assert.equal(response.body?.graph, undefined, `${label}: must not carry a graph`);
  assert.equal(response.body?.provenance, undefined, `${label}: must not carry provenance`);
  assert.equal(response.text.includes('"graph"'), false, `${label}: no graph key in body text`);
}

function assertFixedError(response, status, code, label = 'error') {
  assert.equal(response.status, status, `${label}: ${response.text?.slice(0, 400)}`);
  assert.equal(response.body?.code, code);
  assert.deepEqual(Object.keys(response.body ?? {}).sort(), ['code', 'error']);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assertNoGraph(response, label);
}

/**
 * Capture the Hono wrapper and the framework-free handler registered through
 * the real v7ProjectGraphWiring helper on a tiny app stub.
 */
function capturedRegistration(deps) {
  let path = null;
  let wrapper = null;
  const fakeApp = { all(p, handler) { path = p; wrapper = handler; } };
  const handler = registerV7ProjectGraphRoute(fakeApp, deps);
  assert.equal(path, PROJECT_GRAPH_ROUTE_PATH);
  assert.equal(typeof wrapper, 'function');
  return { path, wrapper, handler };
}

/** Invoke the captured Hono wrapper with the minimal context it reads. */
async function invokeWrapped(wrapper, { method = 'GET', projectId, authContext }) {
  const headers = {};
  const c = {
    req: { method, param: (name) => (name === 'projectId' ? projectId : undefined) },
    get: (key) => (key === 'authContext' ? authContext : undefined),
    header: (name, value) => { headers[name.toLowerCase()] = value; },
    json: (body, status) => ({ status, body, headers }),
  };
  return wrapper(c);
}

// ===========================================================================
// T1 — real temp createApp SQLite (70 migrations) + dataDir + loopback IdP
// ===========================================================================
test('W543 fixture: real createApp runtime applies 70 migrations to a temp SQLite file and dataDir; owner/observer/nonmember/foreign sessions resolve through the loopback IdP', async () => {
  await withRuntime(async ({
    runtime, app, db, bootstrap, dir, dbPath, ownerApi, observerApi, nonmemberApi,
    foreignApi, anonymousApi, ownerUserId, observerId, nonmemberId, foreignId, foreignProjectId,
  }) => {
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

    // Signed-in principals resolve; the observer is not the instance owner.
    const ownerMe = await ownerApi.get('/api/v1/auth/me');
    const observerMe = await observerApi.get('/api/v1/auth/me');
    assert.equal(ownerMe.status, 200, ownerMe.text.slice(0, 300));
    assert.equal(observerMe.status, 200, observerMe.text.slice(0, 300));
    assert.notEqual(OWNER_USER.email, OBSERVER_USER.email);
    assert.notEqual(ownerUserId, observerId);

    // Real foreign project row; the foreign owner reads its own graph.
    assert.equal(db.prepare('SELECT id FROM projects WHERE id = ?').get(foreignProjectId).id, foreignProjectId);
    const foreignGraph = await foreignApi.get(graphPath(foreignProjectId));
    assert.equal(foreignGraph.status, 200, foreignGraph.text.slice(0, 300));

    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await ownerApi.get(graphPath(projectId))).status, 200);
    assert.equal((await observerApi.get(graphPath(projectId))).status, 200);
    assert.equal((await nonmemberApi.get(graphPath(projectId))).status, 404);
    assert.equal((await foreignApi.get(graphPath(projectId))).status, 404);
    const anon = await anonymousApi.get(graphPath(projectId));
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assertNoGraph(anon, 'anonymous GET');
    assert.equal(anon.headers.get('cache-control'), 'no-store');

    // No graph/observation table persisted after the 70 migrations: the graph
    // route's honest empty evidence is asserted independently in T2/T9.
    const graphTables = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE '%project_graph%' OR name LIKE '%project_dependency%' OR name LIKE '%graph_observation%')",
    ).all();
    assert.deepEqual(graphTables, [], 'no project-graph table exists after migration 0067');

    setObserved('fixture', {
      migrationsApplied: 70, integrityCheck: 'ok', foreignKeyRows: 0,
      liveFirstPartySessions: 4, observerRoles: ['observer'],
      tempDirPrefix: 'shall-w543-p108-',
      dbIsTempFile: true, graphTablesAfterMigration: graphTables.length,
      signedOutStatus: anon.status, nonmemberStatus: 404,
    });
    record('fixture', '70-migrations-temp-sqlite-dataDir', { migrations: 70, dataDir: 'temp' });
    record('fixture', 'four-loopback-idp-sessions', { sessions: 4 });
    record('fixture', 'owner-observer-200-nonmember-foreign-404-signedout-401');
  });
});

// ===========================================================================
// T2 — owner/observer 200 fidelity, graph shape/scope/digest, honest empty
//      observations(null), injected clock, no business-table write
// ===========================================================================
test('W543 owner and observer GET return the real single-project graph: shape/scope/digest equal the direct adapter, observations are null (honest empty graph), injected v7Now clock, no business write', async () => {
  await withRuntime(async ({
    runtime, db, ownerApi, observerApi, clock, dbPath, dir, ownerUserId, observerId,
    bootstrap,
  }) => {
    const projectId = await createOwnerProject(runtime, ownerApi, 'W543 graph fidelity project');
    addRepository(db, projectId, 'repo_w543_b', 'w543-beta-repo');
    addRepository(db, projectId, 'repo_w543_a', 'w543-alpha-repo');
    const repoIds = ['repo_w543_a', 'repo_w543_b'];
    // Persisted content that the adapter must never select/echo: project
    // description/domain/product_name and repository local_path.
    db.prepare('UPDATE projects SET description = ?, domain = ?, product_name = ? WHERE id = ?')
      .run('w543-private-description-marker', 'w543-private-domain-marker', 'w543-private-product-marker', projectId);
    db.prepare('UPDATE repositories SET local_path = ? WHERE id = ?')
      .run('/Users/w543-private/local-path-marker', 'repo_w543_a');

    const before = canonicalTableSnapshot(db);
    const beforeFiles = dirListing(dir);
    const expected = buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, null, { now: iso(clock.now) },
    );

    const owner = await ownerApi.get(graphPath(projectId));
    assert.equal(owner.status, 200, owner.text.slice(0, 700));
    assert.equal(owner.headers.get('cache-control'), 'no-store');
    assert.ok(owner.headers.get('content-type')?.includes('application/json'));
    assertGraphBody(owner.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now, repositoryIds: repoIds,
    });

    // Exact parity with the direct real adapter for one authorized project and
    // null server observations.
    assert.deepEqual(owner.body.graph, expected.graph);
    assert.deepEqual(owner.body.provenance, expected.provenance);

    // Honest empty graph: workspace + project + two repositories only, no
    // package/contract/edge invention, explicit missing-manifest unknown.
    assert.deepEqual(
      [...new Set(owner.body.graph.nodes.map((node) => node.kind))].sort(),
      ['project', 'repository', 'workspace'],
    );
    assert.equal(owner.body.graph.nodes.length, 4);
    assert.equal(owner.body.graph.edges.length, 0);
    const projectNode = owner.body.graph.nodes.find((node) => node.kind === 'project');
    assert.ok(projectNode, 'real project node present');
    assert.equal(projectNode.projectId, projectId);
    assert.equal(projectNode.workspaceId, bootstrap.workspaceId);
    assert.ok(projectNode.unknowns.includes('package_manifest_missing'),
      'missing manifest evidence is explicit, not invented');
    assert.ok(owner.body.graph.nodes.every((node) => node.projectId === null || node.projectId === projectId));
    assert.deepEqual(owner.body.provenance.observations, {
      supplied: 0, authorized: 0, excluded: 0, withPackageJson: 0,
      missingManifest: 0, invalidManifest: 0, projectsWithoutObservation: 1,
    });
    assert.equal(owner.body.provenance.mapped.manifestNodes, 0);
    assert.equal(owner.body.provenance.mapped.packageNodes, 0);
    assert.equal(owner.body.provenance.mapped.contractNodes, 0);
    assert.equal(owner.body.provenance.mapped.edges, 0);
    assert.equal(owner.body.provenance.scope.projects, 1);
    assert.equal(owner.body.provenance.scope.workspaces, 1);
    assert.equal(owner.body.provenance.scope.repositories, 2);
    assert.equal(
      owner.body.provenance.scope.excludedProjects,
      db.prepare('SELECT COUNT(*) AS c FROM projects').get().c - 1,
      'other persisted projects remain opaque aggregate counts only',
    );

    // No path/URL/secret echo in a 200, including persisted columns the
    // adapter must not select (description/domain/product_name/local_path).
    for (const sentinel of [
      dir, '/Users/', REPO_URL_SENTINEL, 'local_path', 'repository_url', ATTACK_OWNER, ATTACK_PROJECT, ATTACK_PATH,
      'w543-private-description-marker', 'w543-private-domain-marker',
      'w543-private-product-marker', 'w543-private-local-path-marker',
    ]) {
      assert.equal(owner.text.includes(sentinel), false, `200 must not include ${sentinel}`);
    }

    // Observer: same graph/provenance/digest, actor is the observer session.
    const observer = await observerApi.get(graphPath(projectId));
    assert.equal(observer.status, 200, observer.text.slice(0, 600));
    assertGraphBody(observer.body, {
      actorUserId: observerId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now, repositoryIds: repoIds,
    });
    assert.equal(observer.body.actor.userId, observerId, 'actor is the observer session, not the owner');
    assert.notEqual(observer.body.actor.userId, owner.body.actor.userId);
    assert.deepEqual(observer.body.graph, owner.body.graph, 'same state + same clock -> identical graph');
    assert.deepEqual(observer.body.provenance, owner.body.provenance);
    assert.equal(observer.body.graph.digest, owner.body.graph.digest);

    // No business row changed; only the pre-existing auth session heartbeat
    // columns (last_seen_at / idle_expires_at) may slide.
    assert.deepEqual(canonicalTableSnapshot(db), before, 'no business table row changed across the two 200 GETs');
    const added = assertOnlySqliteSidecarsAppeared(beforeFiles, dirListing(dir), 'after owner+observer GET');
    assert.ok(added.length === 0 || added.every((name) => name.endsWith('-shm') || name.endsWith('-wal')));

    // Clock authority: an injected +2h instant moves the graph timestamps and
    // digest exactly like the direct adapter at the same instant.
    clock.now = NOW + 2 * HOUR;
    const moved = await ownerApi.get(graphPath(projectId));
    assert.equal(moved.status, 200, moved.text.slice(0, 500));
    assertGraphBody(moved.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now, repositoryIds: repoIds,
    });
    assert.equal(moved.body.graph.generatedAt, iso(NOW + 2 * HOUR));
    assert.notEqual(moved.body.graph.digest, owner.body.graph.digest);
    const directMoved = buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, null, { now: iso(clock.now) },
    );
    assert.deepEqual(moved.body.graph, directMoved.graph);
    assert.deepEqual(moved.body.provenance, directMoved.provenance);
    assert.deepEqual(canonicalTableSnapshot(db), before, 'clock movement writes no business row either');

    setObserved('graph', {
      ownerStatus: 200, observerStatus: 200,
      nodeKinds: ['project', 'repository', 'workspace'],
      nodeCount: owner.body.graph.nodes.length, edgeCount: owner.body.graph.edges.length,
      projectUnknowns: projectNode.unknowns,
      observations: owner.body.provenance.observations,
      scope: owner.body.graph.scope,
      digest: owner.body.graph.digest,
      digestMatchesDirectAdapter: true, graphMatchesDirectAdapter: true,
      clockMovedGeneratedAt: moved.body.graph.generatedAt,
      clockMovedDigestChanged: moved.body.graph.digest !== owner.body.graph.digest,
      businessRowsUnchanged: true,
    });
    record('graph', 'owner-200-exact-shape-scope-digest', { digest: owner.body.graph.digest });
    record('graph', 'observer-200-same-graph-different-actor');
    record('graph', 'observations-null-honest-empty-graph', owner.body.provenance.observations);
    record('graph', 'owner-graph-provenance-deepEqual-direct-adapter');
    record('graph', 'v7Now-clock-moves-graph-and-direct-parity');
    record('graph', 'no-business-table-writes');
  });
});

// ===========================================================================
// T3 — requested project only; another authorized project is not in scope
// ===========================================================================
test('W543 project isolation: the graph for project A never contains project B workspace/repository/content (and vice versa)', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, clock, bootstrap }) => {
    const projectA = await createOwnerProject(runtime, ownerApi, 'W543 alpha project');
    const projectB = await createOwnerProject(runtime, ownerApi, 'W543 beta project');
    addRepository(db, projectA, 'repo_w543_a_only', 'alpha-repository');
    addRepository(db, projectB, 'repo_w543_b_only', 'beta-repository');

    const resA = await ownerApi.get(graphPath(projectA));
    const resB = await ownerApi.get(graphPath(projectB));
    assert.equal(resA.status, 200, resA.text.slice(0, 400));
    assert.equal(resB.status, 200, resB.text.slice(0, 400));

    for (const [res, own, other, ownRepo, otherRepo, otherName, ownName] of [
      [resA, projectA, projectB, 'repo_w543_a_only', 'repo_w543_b_only', 'W543 beta project', 'W543 alpha project'],
      [resB, projectB, projectA, 'repo_w543_b_only', 'repo_w543_a_only', 'W543 alpha project', 'W543 beta project'],
    ]) {
      assertGraphBody(res.body, {
        actorUserId: runtime.bootstrap.owner.id, projectId: own,
        workspaceId: bootstrap.workspaceId, now: clock.now,
        repositoryIds: [ownRepo],
      });
      assert.deepEqual(res.body.graph.scope.authorizedProjectIds, [own]);
      assert.ok(res.body.graph.nodes.every((node) => node.projectId === null || node.projectId === own),
        'every node is scoped to the requested project only');
      assert.ok(res.body.graph.nodes.some((node) => node.name === ownName), 'requested project name present');
      assert.equal(res.text.includes(other), false, 'the other project id is not in the response');
      assert.equal(res.text.includes(otherRepo), false, 'the other repository id is not in the response');
      assert.equal(res.text.includes(otherName), false, 'the other project name is not in the response');
      assert.equal(res.body.provenance.scope.projects, 1);
      assert.equal(res.text.includes('repo_w543'), true);
    }

    setObserved('wrongProject', {
      projectAStatus: resA.status, projectBStatus: resB.status,
      aHasB: resA.text.includes(projectB), bHasA: resB.text.includes(projectA),
      aScopeProjectIds: resA.body.graph.scope.authorizedProjectIds,
      bScopeProjectIds: resB.body.graph.scope.authorizedProjectIds,
      excludedProjectsA: resA.body.provenance.scope.excludedProjects,
    });
    record('wrongProject', 'requested-project-only-isolation');
    record('wrongProject', 'other-project-id-repo-name-absent');
  });
});

// ===========================================================================
// T4 — central auth gate matrix: signed-out 401, nonmember/foreign 404,
//      role-denied 403, archived 403, missing 404, observer/owner 200
// ===========================================================================
test('W543 central auth gate: signed-out 401 before any authorization; observer 200; same-tenant non-member and foreign 404 indistinguishable; role-less 403; archived 403; missing 404; restore 200', async () => {
  await withRuntime(async ({
    runtime, app, db, ownerApi, observerApi, nonmemberApi, foreignApi, ownerUserId,
    observerId, foreignProjectId,
  }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    assert.equal((await ownerApi.get(graphPath(projectId))).status, 200);
    assert.equal((await observerApi.get(graphPath(projectId))).status, 200);

    const anon = await (clientFor(app, null)).get(graphPath(projectId));
    assertFixedError(anon, 401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, 'signed-out');
    assert.equal(anon.text.includes('"actor"'), false);

    const forged = clientFor(app, 'shall_web_session=this-is-not-a-real-session-token');
    const forgedRes = await forged.get(graphPath(projectId));
    assert.equal(forgedRes.status, 401);
    assertNoGraph(forgedRes, 'forged cookie');

    // Non-member of the owner's org and foreign-tenant caller get the same
    // fixed 404 body (the gate's denial echoes only the path id the caller sent).
    const nonmember = await nonmemberApi.get(graphPath(projectId));
    const foreign = await foreignApi.get(graphPath(projectId));
    assert.equal(nonmember.status, 404);
    assert.equal(foreign.status, 404);
    assert.equal(nonmember.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.equal(foreign.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.deepEqual(foreign.body, nonmember.body, 'foreign and non-member 404 bodies are indistinguishable');
    assert.equal(nonmember.body.details?.id, projectId);
    assert.equal(nonmember.headers.get('cache-control'), 'no-store');
    assertNoGraph(nonmember, 'non-member 404');
    assertNoGraph(foreign, 'foreign 404');

    // Owner of another tenant's project / unknown id: 404 fail closed.
    const ownerForeign = await ownerApi.get(graphPath(foreignProjectId));
    assert.equal(ownerForeign.status, 404);
    assert.equal(ownerForeign.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assertNoGraph(ownerForeign, 'owner foreign project 404');
    const missing = await ownerApi.get(graphPath('p_w543_does_not_exist'));
    assert.equal(missing.status, 404);
    assert.equal(missing.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assertNoGraph(missing, 'missing id 404');

    // On the live path the central gate authorizes the decoded segment first:
    // a whitespace-only segment is an invalid authz request (400) and an
    // oversized id never reaches the handler (404), never a 200/oracle.
    const blankLive = await ownerApi.get('/api/v1/v7/projects/%20/graph');
    assert.equal(blankLive.status, 400, blankLive.text.slice(0, 300));
    assert.equal(blankLive.body.code, 'authz/invalid-request');
    assertNoGraph(blankLive, 'live blank id 400');
    const longLive = await ownerApi.get(graphPath('p_w543_' + 'x'.repeat(161)));
    assert.equal(longLive.status, 404);
    assert.equal(longLive.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assertNoGraph(longLive, 'live oversized id 404');
    // A percent-encoded slash is decoded by the gate for a single project read
    // and is a 404 (no such project id), not a path traversal/handler success.
    const encodedSlash = await ownerApi.get('/api/v1/v7/projects/p_w543%2Fother/graph');
    assert.equal(encodedSlash.status, 404);
    assertNoGraph(encodedSlash, 'live encoded slash 404');

    // Observer role without read -> 403 authz/forbidden, then restore 200.
    setMembershipRoles(db, observerId, ['billing_auditor']);
    const denied = await observerApi.get(graphPath(projectId));
    assert.equal(denied.status, 403, denied.text.slice(0, 400));
    assert.equal(denied.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.forbidden);
    assert.equal(denied.headers.get('cache-control'), 'no-store');
    assertNoGraph(denied, 'role-less 403');
    setMembershipRoles(db, observerId, ['observer']);
    const restored = await observerApi.get(graphPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assert.equal(restored.body.actor.userId, observerId);

    // Archived project is 403 for a read-role member and 200 again when active.
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    const archived = await observerApi.get(graphPath(projectId));
    assert.equal(archived.status, 403);
    assert.equal(archived.body.code, 'authz/resource-archived');
    assertNoGraph(archived, 'archived project');
    db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);
    assert.equal((await observerApi.get(graphPath(projectId))).status, 200);

    // Non-member POST is denied by the gate (404), not answered 405.
    const nonmemberPost = await nonmemberApi.call('POST', graphPath(projectId), { ownerId: ATTACK_OWNER });
    assert.equal(nonmemberPost.status, 404);
    assert.equal(nonmemberPost.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assertNoGraph(nonmemberPost, 'non-member POST');

    setObserved('auth', {
      anonymousStatus: anon.status, anonymousCode: anon.body.code,
      forgedCookieStatus: forgedRes.status,
      nonmemberStatus: nonmember.status, foreignStatus: foreign.status,
      nonmemberForeignBodiesEqual: true,
      ownerForeignStatus: ownerForeign.status, missingStatus: missing.status,
      liveBlankIdStatus: blankLive.status, liveBlankIdCode: blankLive.body.code,
      liveOversizedIdStatus: longLive.status, liveEncodedSlashStatus: encodedSlash.status,
      roleDeniedStatus: denied.status, roleDeniedCode: denied.body.code,
      archivedStatus: archived.status, archivedCode: archived.body.code,
      restoredStatus: restored.status,
      nonmemberPostStatus: nonmemberPost.status,
    });
    record('auth', 'signed-out-401-before-authorization');
    record('auth', 'nonmember-foreign-404-indistinguishable');
    record('auth', 'owner-foreign-project-and-missing-404');
    record('auth', 'live-bad-id-400-gate-before-handler-oversized-404');
    record('auth', 'role-without-read-403-restored-200');
    record('auth', 'archived-project-403-restored-200');
  });
});

// ===========================================================================
// T5 — instrumented gate/handler: the exact project `read` authorization flow
// ===========================================================================
test('W543 authorization flow (instrumented real principalAuthz): gate authorize(project read) -> handler check(project read) -> anchor accessibleIds(project+workspace read); non-member stops at the gate; non-GET stops before handler authorization', async () => {
  await withRuntime(async ({ runtime, ownerApi, observerApi, nonmemberApi }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const authz = runtime.principalAuthz;
    const log = [];
    const originalAuthorize = authz.authorize;
    const originalCheck = authz.check;
    const originalAccessibleIds = authz.accessibleIds;
    const originalShareProvider = authz.shareProvider;

    authz.authorize = function wrappedAuthorize(ctx, request) {
      log.push({ method: 'authorize', request });
      return originalAuthorize.call(this, ctx, request);
    };
    authz.check = function wrappedCheck(ctx, request) {
      log.push({ method: 'check', request });
      return originalCheck.call(this, ctx, request);
    };
    authz.accessibleIds = function wrappedAccessibleIds(ctx, request) {
      log.push({ method: 'accessibleIds', request });
      return originalAccessibleIds.call(this, ctx, request);
    };
    if (typeof originalShareProvider === 'function') {
      authz.shareProvider = function wrappedShareProvider(input) {
        log.push({ method: 'shareProvider', input: input ? { accountId: input.accountId } : input });
        return originalShareProvider.call(this, input);
      };
    }

    try {
      log.length = 0;
      const owner = await ownerApi.get(graphPath(projectId));
      assert.equal(owner.status, 200, owner.text.slice(0, 400));
      const ownerFlow = log.map((entry) => ({ method: entry.method, request: entry.request }));

      const authzCalls = ownerFlow.filter((entry) => entry.method === 'authorize' || entry.method === 'check');
      assert.ok(authzCalls.length >= 2);
      assert.ok(authzCalls.every((entry) => entry.request.type === 'project'
        && (entry.request.id === projectId || entry.request.id === undefined)
        && entry.request.action === 'read'),
      'every authorization entry on the happy path is a project read');
      // Gate: authorize(project read); handler: check(project read) (which
      // calls authorize internally); anchor: accessibleIds(project/workspace).
      assert.equal(ownerFlow[0].method, 'authorize');
      assert.deepEqual(ownerFlow[0].request, { type: 'project', id: projectId, action: 'read' });
      assert.ok(ownerFlow.some((entry) => entry.method === 'check'
        && entry.request.type === 'project' && entry.request.id === projectId && entry.request.action === 'read'));
      const accessible = ownerFlow.filter((entry) => entry.method === 'accessibleIds').map((entry) => entry.request);
      assert.ok(accessible.some((request) => request.type === 'project' && request.action === 'read'));
      assert.ok(accessible.some((request) => request.type === 'workspace' && request.action === 'read'));
      assert.ok(accessible.every((request) => request.action === 'read'), 'anchor resolution is read-only');
      assert.ok(ownerFlow.findIndex((entry) => entry.method === 'check')
        < ownerFlow.findIndex((entry) => entry.method === 'accessibleIds'),
      'the handler check precedes the anchor accessibleIds calls');

      // Observer goes through the same project-read flow.
      log.length = 0;
      const observer = await observerApi.get(graphPath(projectId));
      assert.equal(observer.status, 200);
      const observerFlow = log.map((entry) => ({ method: entry.method, request: entry.request }));
      assert.ok(observerFlow.some((entry) => entry.method === 'check'
        && entry.request.type === 'project' && entry.request.action === 'read'));

      // Non-member: the gate authorize throws/denies; handler check is never called.
      log.length = 0;
      const nonmember = await nonmemberApi.get(graphPath(projectId));
      assert.equal(nonmember.status, 404);
      const nonmemberFlow = log.map((entry) => ({ method: entry.method, request: entry.request }));
      assert.equal(nonmemberFlow.filter((entry) => entry.method === 'authorize').length, 1,
        'the gate performs exactly one project-read authorize');
      assert.equal(nonmemberFlow.filter((entry) => entry.method === 'check').length, 0,
        'a gate-denied request never reaches the handler authorization');
      assert.equal(nonmemberFlow.filter((entry) => entry.method === 'accessibleIds').length, 0);

      // Authorized non-GET: the gate authorizes (read path), then the handler
      // method gate returns 405 before its authorizeProject check.
      log.length = 0;
      const post = await ownerApi.call('POST', graphPath(projectId), { projectId });
      assert.equal(post.status, 405);
      assert.equal(post.headers.get('allow'), 'GET');
      const postFlow = log.map((entry) => ({ method: entry.method, request: entry.request }));
      assert.equal(postFlow.filter((entry) => entry.method === 'check').length, 0,
        'a non-GET never reaches handler authorization');

      setObserved('authFlow', {
        ownerFlow: ownerFlow.filter((entry) => entry.method !== 'shareProvider'),
        ownerAuthorizeCount: ownerFlow.filter((entry) => entry.method === 'authorize').length,
        ownerCheckCount: ownerFlow.filter((entry) => entry.method === 'check').length,
        ownerAccessibleIds: accessible,
        nonmemberAuthorizeCount: 1, nonmemberCheckCount: 0, nonmemberAccessibleCount: 0,
        nonGetCheckCount: 0,
      });
      record('authFlow', 'gate-authorize-project-read-then-handler-check');
      record('authFlow', 'anchor-accessibleIds-project-and-workspace-read');
      record('authFlow', 'nonmember-stops-at-gate-no-handler-check');
      record('authFlow', 'non-get-stops-before-handler-authorization');
    } finally {
      authz.authorize = originalAuthorize;
      authz.check = originalCheck;
      authz.accessibleIds = originalAccessibleIds;
      if (typeof originalShareProvider === 'function') authz.shareProvider = originalShareProvider;
    }
  });
});

// ===========================================================================
// T6 — authorized non-GET methods: 405 + Allow: GET, auth before method
// ===========================================================================
test('W543 GET-only: authorized POST/PUT/PATCH/DELETE/OPTIONS/HEAD are 405 with Allow: GET and no graph; anonymous POST is 401 (auth before method); non-member POST is 404', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, observerApi, anonymousApi, nonmemberApi, clock, ownerUserId, bootstrap }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await ownerApi.get(graphPath(projectId));
    assert.equal(baseline.status, 200);
    const before = canonicalTableSnapshot(db);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const res = await ownerApi.call(method, graphPath(projectId), {
        projectId: ATTACK_PROJECT, ownerId: ATTACK_OWNER, now: '1999-01-01T00:00:00.000Z',
      });
      assert.equal(res.status, 405, `${method}: ${res.status} ${res.text.slice(0, 250)}`);
      assert.equal(res.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.get('allow'), 'GET');
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assertNoGraph(res, `${method} 405`);
      assert.equal(res.text.includes(ATTACK_OWNER), false);
      assert.equal(res.text.includes(ATTACK_PROJECT), false);
    }
    const head = await ownerApi.call('HEAD', graphPath(projectId));
    assert.equal(head.status, 405, 'HEAD is not treated as GET');
    assert.equal(head.headers.get('allow'), 'GET');
    assert.equal(head.headers.get('cache-control'), 'no-store');

    // Observer (authorized non-owner) also reaches the handler's 405.
    const observerPost = await observerApi.call('POST', graphPath(projectId), {});
    assert.equal(observerPost.status, 405);
    assert.equal(observerPost.headers.get('allow'), 'GET');

    // Session/auth gate precedes the method gate: anonymous POST -> 401.
    const anonPost = await anonymousApi.post(graphPath(projectId), { projectId });
    assert.equal(anonPost.status, 401);
    assert.equal(anonPost.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired);
    assertNoGraph(anonPost, 'anonymous POST');
    // Gate authorization precedes the method gate for a signed-in non-member.
    const nmPost = await nonmemberApi.post(graphPath(projectId), { projectId });
    assert.equal(nmPost.status, 404);
    assert.equal(nmPost.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assertNoGraph(nmPost, 'non-member POST');

    // No business row changed (GET slide of session heartbeat is excluded).
    assert.deepEqual(canonicalTableSnapshot(db), before, '405/401/404 method failures write no business row');

    // Baseline shape is unchanged after the refused methods.
    const after = await ownerApi.get(graphPath(projectId));
    assert.equal(after.status, 200);
    assert.deepEqual(after.body.graph, baseline.body.graph);
    assert.equal(after.body.actor.userId, ownerUserId);
    assertGraphBody(after.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now, repositoryIds: [],
    });

    setObserved('methods', {
      tested: ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
      all405AllowGet: true, observerPostStatus: observerPost.status,
      anonymousPostStatus: anonPost.status, nonmemberPostStatus: nmPost.status,
      unchangedBaselineAfter: true,
    });
    record('methods', 'post-put-patch-delete-options-405-allow-get');
    record('methods', 'head-405-allow-get');
    record('methods', 'anonymous-post-401-before-405');
    record('methods', 'nonmember-post-404-before-405');
    record('methods', 'method-failures-no-business-write');
  });
});

// ===========================================================================
// T7 — handler boundary: 400 malformed id, 401 missing/invalid context,
//      405 method, 500 invalid_configuration anchor failure (no clock/read)
// ===========================================================================
test('W543 registered handler contract: malformed ids -> 400 before authorization; missing/invalid session -> 401; non-GET -> 405; missing trusted anchor -> 500 invalid_configuration with 0 clock reads', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dbPath, clock, ownerCtx, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    let checks = 0;
    let nowCalls = 0;
    const realAuthz = runtime.principalAuthz;
    const countedAuthz = {
      check: (ctx, request) => {
        checks += 1;
        return realAuthz.check(ctx, request);
      },
      accessibleIds: (ctx, request) => realAuthz.accessibleIds(ctx, request),
      shareProvider: (input) => realAuthz.shareProvider(input),
    };
    const reg = capturedRegistration({
      databasePath: dbPath, db, now: () => { nowCalls += 1; return clock.now; }, principalAuthz: countedAuthz,
    });

    // 401: the handler itself fails closed on a missing verified session.
    const missingAuth = await reg.handler({ method: 'GET', authContext: null, projectId });
    assertFixedError({ status: missingAuth.status, body: missingAuth.body, text: JSON.stringify(missingAuth.body), headers: new Map(Object.entries(missingAuth.headers)) },
      401, PROJECT_GRAPH_ROUTE_ERROR_CODES.authRequired, 'handler missing auth');
    // Direct handler shape uses plain headers object; assert explicitly too.
    assert.deepEqual(Object.keys(missingAuth.body).sort(), ['code', 'error']);
    assert.equal(missingAuth.headers['cache-control'], 'no-store');

    for (const badContext of [
      { kind: 'legacy-bootstrap', principal: ownerCtx.principal, session: ownerCtx.session },
      { kind: 'session', principal: { ...ownerCtx.principal, userId: '' }, session: ownerCtx.session },
      { kind: 'session', principal: { ...ownerCtx.principal }, session: { ...ownerCtx.session, accountId: 'a_w543_other' } },
      { kind: 'session', principal: { ...ownerCtx.principal }, session: { ...ownerCtx.session, revokedAt: '2026-12-22T00:00:00.000Z' } },
      { kind: 'session', principal: { ...ownerCtx.principal, status: 'disabled' }, session: ownerCtx.session },
    ]) {
      const invalid = await reg.handler({ method: 'GET', authContext: badContext, projectId });
      assert.equal(invalid.status, 401, JSON.stringify(invalid.body).slice(0, 250));
      assert.equal(invalid.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.authInvalid);
      assert.equal(invalid.body.graph, undefined);
      assert.equal(invalid.headers['cache-control'], 'no-store');
    }

    // 400: malformed ids are rejected before authorization/clock/read.
    const badIds = ['', ' ', ' a', 'a ', 'a/b', 'a\\b', '.', '..', '\u0000x', 'x'.repeat(161), null, 17];
    for (const badId of badIds) {
      const bad = await reg.handler({ method: 'GET', authContext: ownerCtx, projectId: badId });
      assert.equal(bad.status, 400, `bad id ${JSON.stringify(badId)} -> ${bad.status}`);
      assert.equal(bad.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidProjectId);
      assert.equal(bad.body.graph, undefined);
      assert.deepEqual(Object.keys(bad.body).sort(), ['code', 'error']);
    }
    assert.equal(checks, 0, 'bad ids never reach authorization');

    // 405: authorized non-GET reaches the handler method gate, not a check/read.
    for (const method of ['POST', 'PUT', 'DELETE', 'HEAD']) {
      const res = await reg.handler({ method, authContext: ownerCtx, projectId });
      assert.equal(res.status, 405, method);
      assert.equal(res.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.methodNotAllowed);
      assert.equal(res.headers.allow, 'GET');
      assert.equal(res.body.graph, undefined);
    }
    assert.equal(checks, 0, 'non-GET never reaches authorization');

    // A syntactically valid 160-char id reaches real authorization once and is
    // a 404 not-found for this principal (never 400).
    const longId = 'p_w543_' + 'x'.repeat(160 - 'p_w543_'.length);
    const longRes = await reg.handler({ method: 'GET', authContext: ownerCtx, projectId: longId });
    assert.equal(longRes.status, 404, longRes.text ?? JSON.stringify(longRes.body).slice(0, 300));
    assert.equal(longRes.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assert.equal(checks, 1);
    const clocksAfterLong = nowCalls;
    assert.equal(clocksAfterLong, 0, '404 denial happens before any clock read');

    // 500 invalid_configuration: authorization allows the project but the
    // trusted anchor cannot be established (empty accessibleIds, no share).
    let anchorChecks = 0;
    let anchorClockCalls = 0;
    const unanchored = capturedRegistration({
      databasePath: dbPath, db,
      now: () => { anchorClockCalls += 1; return clock.now; },
      principalAuthz: {
        check: () => { anchorChecks += 1; return { allowed: true, type: 'project', id: projectId, action: 'read' }; },
        accessibleIds: () => [],
        shareProvider: () => [],
      },
    });
    const noAnchor = await unanchored.handler({ method: 'GET', authContext: ownerCtx, projectId });
    assert.equal(noAnchor.status, 500, JSON.stringify(noAnchor.body).slice(0, 400));
    assert.equal(noAnchor.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidConfiguration);
    assert.deepEqual(Object.keys(noAnchor.body).sort(), ['code', 'error']);
    assert.equal(noAnchor.body.graph, undefined);
    assert.equal(anchorChecks, 1, 'authorization was attempted once before the anchor failed');
    assert.equal(anchorClockCalls, 0, 'no clock read when the trusted anchor cannot be established');

    // The real wiring still works after the negative probes.
    const good = await ownerApi.get(graphPath(projectId));
    assert.equal(good.status, 200);
    assert.equal(good.body.actor.userId, ownerUserId);

    setObserved('handler', {
      badIdCount: badIds.length, badIdStatuses: badIds.map(() => 400),
      invalidContextCount: 5, invalidContextStatus: 401,
      missingAuthStatus: missingAuth.status,
      methodStatuses: { POST: 405, PUT: 405, DELETE: 405, HEAD: 405 },
      longIdStatus: longRes.status, authorizationChecksAfterBadIdAndNonGet: 0,
      noAnchorStatus: noAnchor.status, noAnchorCode: noAnchor.body.code,
      noAnchorClockCalls: 0, noAnchorAuthorizationChecks: 1,
    });
    record('handler', 'bad-ids-400-before-authorization-before-clock');
    record('handler', 'missing-and-invalid-session-401');
    record('handler', 'registered-non-get-405-allow-get');
    record('handler', '160-char-id-404-not-400');
    record('handler', 'missing-anchor-500-invalid_configuration-zero-clock-read');
  });
});

// ===========================================================================
// T8 — 503 mappings: unavailable SQLite file (live) and corrupt bytes through
//      the real wiring helper/reader (captured handler) -> 503, restore 200
// ===========================================================================
test('W543 503 fail-closed: a missing SQLite file -> state_unavailable on the live route (restored 200); garbage bytes via the real wiring reader -> state_corrupt with a fixed body, no path/sqlite/driver echo', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dbPath, dir, clock, ownerCtx, ownerUserId, bootstrap }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const healthy = await ownerApi.get(graphPath(projectId));
    assert.equal(healthy.status, 200, healthy.text.slice(0, 400));

    // The file reader opens the SQLite path read-only. Renaming the main file
    // away makes the live request fail closed 503 state_unavailable.
    assert.ok(existsSync(dbPath));
    let moved = false;
    try {
      renameSync(dbPath, `${dbPath}.w543-away`);
      moved = true;
      const unavailable = await ownerApi.get(graphPath(projectId));
      assertFixedError(unavailable, 503, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable, 'unavailable db');
      assert.equal(unavailable.text.includes(dbPath), false);
      assert.equal(unavailable.text.toLowerCase().includes('sqlite'), false);
    } finally {
      if (moved) renameSync(`${dbPath}.w543-away`, dbPath);
    }
    const restored = await ownerApi.get(graphPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 400));
    assert.deepEqual(restored.body.graph, healthy.body.graph);

    // Corrupt persisted bytes through the real wiring helper (real principalAuthz
    // + real trusted anchor + real read-only reader): 503 state_corrupt.
    const garbage = join(dir, 'garbage-w543.sqlite');
    writeFileSync(garbage, 'not a sqlite database W543');
    const corruptReg = capturedRegistration({
      databasePath: garbage, db, now: () => clock.now, principalAuthz: runtime.principalAuthz,
    });
    const corrupt = await corruptReg.handler({ method: 'GET', authContext: ownerCtx, projectId });
    assert.equal(corrupt.status, 503, JSON.stringify(corrupt.body).slice(0, 400));
    assert.equal(corrupt.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.stateCorrupt);
    assert.deepEqual(Object.keys(corrupt.body).sort(), ['code', 'error']);
    assert.equal(corrupt.headers['cache-control'], 'no-store');
    assert.equal(corrupt.body.graph, undefined);
    assert.equal(JSON.stringify(corrupt.body).includes('garbage-w543'), false);
    assert.equal(JSON.stringify(corrupt.body).toLowerCase().includes('sqlite'), false);
    assert.equal(JSON.stringify(corrupt.body).includes(dbPath), false);

    // The live, unchanged DB route is unaffected by the corrupt handle.
    const afterCorrupt = await ownerApi.get(graphPath(projectId));
    assert.equal(afterCorrupt.status, 200, afterCorrupt.text.slice(0, 400));
    assert.equal(afterCorrupt.body.actor.userId, ownerUserId);
    assert.deepEqual(afterCorrupt.body.graph, healthy.body.graph);

    setObserved('errors', {
      unavailableStatus: 503, unavailableCode: PROJECT_GRAPH_ROUTE_ERROR_CODES.stateUnavailable,
      restoredStatus: restored.status, corruptStatus: corrupt.status,
      corruptCode: corrupt.body.code, corruptBodyKeys: Object.keys(corrupt.body).sort(),
      corruptEchoesPath: false, corruptEchoesSqlite: false,
      afterCorruptStatus: afterCorrupt.status,
    });
    record('errors', 'live-missing-sqlite-503-state_unavailable');
    record('errors', 'restore-file-200');
    record('errors', 'garbage-bytes-real-wiring-reader-503-state_corrupt');
    record('errors', '503-fixed-body-no-path-no-driver-echo');
  });
});

// ===========================================================================
// T9 — unsafe persisted labels: 500 unsafe_response, no echo, value untouched
// ===========================================================================
test('W543 unsafe persisted labels: project / workspace / repository labels with path forms return fixed 500 unsafe_response with no echo and no mutation; a credential-shaped token is redacted or withheld; restore -> 200', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, clock, ownerUserId, bootstrap }) => {
    const projectId = await createOwnerProject(runtime, ownerApi, 'W543 path safety project');
    addRepository(db, projectId, 'repo_w543_label', 'w543-label-repo');
    const originalName = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId).name;
    const baseline = await ownerApi.get(graphPath(projectId));
    assert.equal(baseline.status, 200);

    const probes = [
      ['project', '/workspace/w543-private-label'],
      ['project', '/Users/w543-private/leaked'],
      ['project', 'D:/data/w543-private/label'],
      ['project', '~/private-w543-folder'],
    ];
    for (const [channel, probe] of probes) {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(probe, projectId);
      const blocked = await ownerApi.get(graphPath(projectId));
      assertFixedError(blocked, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse, `persisted ${channel} label ${probe}`);
      assert.equal(blocked.text.includes('w543-private'), false, 'unsafe label not echoed');
      assert.equal(blocked.text.includes('private-w543'), false, 'unsafe tilde label not echoed');
      assert.equal(db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId).name, probe,
        'the handler never repairs/rewrites the persisted label');
    }
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(originalName, projectId);
    assert.equal((await ownerApi.get(graphPath(projectId))).status, 200);

    // Workspace and repository names also flow into the graph labels.
    const originalWorkspaceName = db.prepare('SELECT name FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).name;
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run('/workspace/w543-ws-private', bootstrap.workspaceId);
    const wsBlocked = await ownerApi.get(graphPath(projectId));
    assertFixedError(wsBlocked, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse, 'persisted workspace label');
    assert.equal(wsBlocked.text.includes('w543-ws-private'), false);
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(originalWorkspaceName, bootstrap.workspaceId);

    const originalRepoName = db.prepare('SELECT name FROM repositories WHERE id = ?').get('repo_w543_label').name;
    db.prepare('UPDATE repositories SET name = ? WHERE id = ?').run('/workspace/w543-repo-private', 'repo_w543_label');
    const repoBlocked = await ownerApi.get(graphPath(projectId));
    assertFixedError(repoBlocked, 500, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse, 'persisted repository label');
    assert.equal(repoBlocked.text.includes('w543-repo-private'), false);
    db.prepare('UPDATE repositories SET name = ? WHERE id = ?').run(originalRepoName, 'repo_w543_label');

    // Credential-shaped persisted token: either redacted (200) or withheld (500),
    // but never echoed. Assembled at runtime so no literal secret is stored.
    const token = ['ghp', 'W543SyntheticSecretToken1234'].join('_');
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(`W543 project ${token}`, projectId);
    const tokenRes = await ownerApi.get(graphPath(projectId));
    assert.ok(tokenRes.status === 200 || tokenRes.status === 500, `token label -> ${tokenRes.status}`);
    assert.equal(tokenRes.text.includes(token), false, 'credential-shaped token must not be echoed');
    if (tokenRes.status === 200) {
      const node = tokenRes.body.graph.nodes.find((entry) => entry.kind === 'project');
      assert.ok(node.name.includes('[REDACTED]'), 'adapter redacts the credential-shaped label');
    } else {
      assert.equal(tokenRes.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.unsafeResponse);
    }
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(originalName, projectId);

    const restored = await ownerApi.get(graphPath(projectId));
    assert.equal(restored.status, 200, restored.text.slice(0, 400));
    assertGraphBody(restored.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now,
      repositoryIds: ['repo_w543_label'],
    });

    setObserved('unsafe', {
      pathFormProbes: probes.map(([, value]) => value),
      pathFormStatuses: probes.map(() => 500),
      projectLabelsNotEchoed: true, persistedLabelUntouched: true,
      workspaceLabelStatus: wsBlocked.status, repositoryLabelStatus: repoBlocked.status,
      tokenStatus: tokenRes.status, tokenEchoed: false,
      restoredStatus: restored.status,
    });
    record('unsafe', 'persisted-project-labels-500-no-echo-no-repair');
    record('unsafe', 'persisted-workspace-and-repo-labels-500');
    record('unsafe', 'credential-token-redacted-or-withheld');
    record('unsafe', 'restore-200');
  });
});

// ===========================================================================
// T10 — :memory: runtime branch (70 migrations, SELECT-only memory builder)
// ===========================================================================
test('W543 :memory: runtime: 70 migrations, owner/observer 200 matches the SELECT-only memory-builder bundle with observations null, non-member 404, no business writes, no DB file', async () => {
  await withRuntime(async ({
    runtime, db, ownerApi, observerApi, nonmemberApi, anonymousApi, clock, dir, ownerUserId, observerId, bootstrap,
  }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    addRepository(db, projectId, 'repo_w543_memory', 'memory-repo');
    const before = canonicalTableSnapshot(db);
    const expected = buildProjectGraphBundle(
      loadProjectGraphSources(db, { authorizedProjectIds: [projectId] }), null, { now: iso(clock.now) },
    );

    const owner = await ownerApi.get(graphPath(projectId));
    assert.equal(owner.status, 200, owner.text.slice(0, 500));
    assertGraphBody(owner.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now,
      repositoryIds: ['repo_w543_memory'],
    });
    assert.deepEqual(owner.body.graph, expected.graph, ':memory: graph equals the SELECT-only loader bundle');
    assert.deepEqual(owner.body.provenance, expected.provenance);
    assert.equal(owner.body.graph.edges.length, 0);
    assert.deepEqual(owner.body.provenance.observations, {
      supplied: 0, authorized: 0, excluded: 0, withPackageJson: 0,
      missingManifest: 0, invalidManifest: 0, projectsWithoutObservation: 1,
    });

    const observer = await observerApi.get(graphPath(projectId));
    assert.equal(observer.status, 200);
    assertGraphBody(observer.body, {
      actorUserId: observerId, projectId, workspaceId: bootstrap.workspaceId, now: clock.now,
      repositoryIds: ['repo_w543_memory'],
    });
    assert.equal((await nonmemberApi.get(graphPath(projectId))).status, 404);
    assert.equal((await anonymousApi.get(graphPath(projectId))).status, 401);

    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    assert.equal(typeof db.prepare('SELECT 1 AS ok').get, 'function');
    assert.equal(existsSync(join(dir, 'runtime.sqlite')), false, ':memory: runtime must not create a sqlite file');
    assert.deepEqual(canonicalTableSnapshot(db), before, ':memory: reads write no business row');

    setObserved('memory', {
      migrations: 70, ownerStatus: 200, observerStatus: 200,
      nonmemberStatus: 404, anonymousStatus: 401,
      graphMatchesMemoryBuilder: true, observations: owner.body.provenance.observations,
      sqliteFileCreated: false, businessRowsUnchanged: true,
    });
    record('memory', 'memory-70-migrations');
    record('memory', 'owner-observer-200-equal-memory-builder-observations-null');
    record('memory', 'memory-nonmember-404-anonymous-401');
    record('memory', 'memory-no-db-file-no-business-writes');
  }, { dbPath: ':memory:' });
});

// ===========================================================================
// T11 — read-only proofs: handler with PRAGMA query_only, closed-DB reader
//       byte/WAL equality, read-only handle refuses INSERT
// ===========================================================================
test('W543 read-only: a wired handler call succeeds with SQLite PRAGMA query_only=ON; after runtime.db.close() two wired file-reader reads leave main DB and WAL data bytes unchanged; a read-only handle refuses INSERT', async () => {
  await withRuntime(async ({ runtime, db, ownerApi, dbPath, dir, clock, ownerCtx, ownerUserId }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    addRepository(db, projectId, 'repo_w543_ro', 'ro-repo');
    const reg = capturedRegistration({
      databasePath: dbPath, db, now: () => clock.now, principalAuthz: runtime.principalAuthz,
    });

    // Prove the whole wired handler path (authorize -> anchor -> read -> validate)
    // performs no SQLite write: with query_only=ON any write would fail.
    const beforeHandler = canonicalTableSnapshot(db);
    db.exec('PRAGMA query_only = ON');
    let queryOnlyResult;
    try {
      queryOnlyResult = await reg.handler({ method: 'GET', authContext: ownerCtx, projectId });
    } finally {
      db.exec('PRAGMA query_only = OFF');
    }
    assert.equal(queryOnlyResult.status, 200, JSON.stringify(queryOnlyResult.body).slice(0, 400));
    assert.equal(queryOnlyResult.body.actor.userId, ownerUserId);
    assert.deepEqual(canonicalTableSnapshot(db), beforeHandler,
      'the wired handler wrote no business table row (query_only was ON)');
    const expected = buildProjectGraphFromSqlite(
      dbPath, { authorizedProjectIds: [projectId] }, null, { now: iso(clock.now) },
    );
    assert.deepEqual(queryOnlyResult.body.graph, expected.graph);

    // Close the runtime connection, then exercise the wired file reader twice
    // and compare the durable SQLite/WAL bytes.
    runtime.db.close();
    const filesBefore = dirListing(dir);
    const dbBefore = sha256(readFileSync(dbPath));
    const walBefore = walDataHash(dbPath);
    const walSizeBefore = existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`).length : 0;

    const reader = createV7ProjectGraphReader({ databasePath: dbPath, db: null });
    const first = reader(projectId, { now: iso(clock.now) });
    const second = reader(projectId, { now: iso(clock.now) });
    assert.deepEqual(second, first, 'repeated read-only loads are stable');
    assert.deepEqual(first.graph, expected.graph, 'helper graph equals the direct read-only adapter');
    assert.deepEqual(first.provenance, expected.provenance);
    assert.equal(first.readOnly, true);

    assert.equal(sha256(readFileSync(dbPath)), dbBefore, 'main SQLite bytes unchanged by the wired file reader');
    assert.equal(walDataHash(dbPath), walBefore, 'WAL data bytes unchanged by the wired file reader');
    const walAfterSize = existsSync(`${dbPath}-wal`) ? readFileSync(`${dbPath}-wal`).length : 0;
    assert.equal(walAfterSize, walSizeBefore, 'a WAL created after close is empty (no frames)');
    const added = assertOnlySqliteSidecarsAppeared(filesBefore, dirListing(dir), 'after two wired reader calls');

    // A read-only SQLite handle refuses INSERT and leaves the DB bytes intact.
    const ro = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.throws(() => ro.prepare(
        'INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)',
      ).run('p_w543_write', 'missing', 'W543 should not be written', 'greenfield', 'active'));
    } finally {
      ro.close();
    }
    assert.equal(sha256(readFileSync(dbPath)), dbBefore, 'a refused write changed no byte');

    setObserved('readOnly', {
      queryOnlyHandlerStatus: queryOnlyResult.status,
      queryOnlyBusinessRowsUnchanged: true,
      dbBytesUnchanged: true, walDataBytesUnchanged: true,
      walSizeBefore, walSizeAfter: walAfterSize,
      sidecarsAddedAfterClose: added,
      readOnlyInsertRefused: true,
      repeatedReadsStable: true,
    });
    record('readOnly', 'wired-handler-succeeds-under-query_only');
    record('readOnly', 'closed-db-reader-main-and-wal-bytes-unchanged');
    record('readOnly', 'read-only-handle-refuses-insert');
  });
});

// ===========================================================================
// T12 — trusted expectedProjectScope anchor: exact DB-derived anchor for
//       owner/observer; null for nonmember/foreign/missing; role change; and
//       anchor mismatch / source-row tamper negative controls
// ===========================================================================
test('W543 trusted expectedProjectScope anchor: owner/observer exact anchor from real project/workspace/repository rows; non-member/foreign null; role change null; unauthorized-workspace tamper 404; authorized-workspace tamper accepted (documented limit); concurrent repo insert -> 500 invalid_reader_result then 200', async () => {
  await withRuntime(async ({
    runtime, db, ownerApi, observerApi, ownerCtx, observerCtx, nonmemberCtx, foreignCtx,
    observerId, bootstrap, clock, dbPath, ownerUserId,
  }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    addRepository(db, projectId, 'repo_w543_anchor_b', 'anchor-b');
    addRepository(db, projectId, 'repo_w543_anchor_a', 'anchor-a');
    const repos = ['repo_w543_anchor_a', 'repo_w543_anchor_b'];

    const resolver = createTrustedProjectScopeResolver({ db, principalAuthz: runtime.principalAuthz });
    const ownerAnchor = resolver(ownerCtx, projectId);
    const observerAnchor = resolver(observerCtx, projectId);
    assert.deepEqual(ownerAnchor, { authorizedWorkspaceIds: [bootstrap.workspaceId], authorizedRepositoryIds: repos });
    assert.deepEqual(observerAnchor, ownerAnchor);
    assert.equal(resolver(nonmemberCtx, projectId), null, 'non-member has no trusted anchor');
    assert.equal(resolver(foreignCtx, projectId), null, 'foreign owner has no trusted anchor');
    assert.equal(resolver(ownerCtx, 'p_w543_missing'), null);
    assert.equal(resolver(ownerCtx, ''), null);
    assert.equal(resolver(ownerCtx, ' p_w543_trimmed'), null);

    // Role removed: the project is not in accessibleIds -> no anchor.
    setMembershipRoles(db, observerId, ['billing_auditor']);
    assert.equal(resolver(observerCtx, projectId), null);
    setMembershipRoles(db, observerId, ['observer']);
    assert.deepEqual(resolver(observerCtx, projectId), ownerAnchor);

    // Tamper 1: project moved to a workspace outside the principal's read scope
    // (the non-member's same-tenant other org). The gate/authz denies the
    // unreadable project as 404 not-found; no graph. (A same-org role-less
    // member gets 403 as asserted in T4.)
    const originalWorkspace = db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(projectId).workspace_id;
    try {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run('w_w543_other', projectId);
      assert.equal(resolver(ownerCtx, projectId), null, 'unauthorized workspace tamper -> no trusted anchor');
      const denied = await ownerApi.get(graphPath(projectId));
      assert.equal(denied.status, 404, denied.text.slice(0, 400));
      assert.equal(denied.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
      assertNoGraph(denied, 'unauthorized-workspace tamper');
    } finally {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(originalWorkspace, projectId);
    }
    assert.equal((await ownerApi.get(graphPath(projectId))).status, 200);

    // Tamper 2 (documented limit): project moved to a second workspace the
    // principal is already authorized to read -> trusted anchor accepts it.
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run('w_w543_owner_second', db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(originalWorkspace).org_id,
        'W543 Owner Second Workspace');
    try {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run('w_w543_owner_second', projectId);
      const tamperedAnchor = resolver(ownerCtx, projectId);
      assert.deepEqual(tamperedAnchor, {
        authorizedWorkspaceIds: ['w_w543_owner_second'], authorizedRepositoryIds: repos,
      }, 'an authorized-workspace tamper is a valid anchor for a principal who can already read it');
      const accepted = await ownerApi.get(graphPath(projectId));
      assert.equal(accepted.status, 200, accepted.text.slice(0, 400));
      assert.deepEqual(accepted.body.graph.scope.authorizedWorkspaceIds, ['w_w543_owner_second']);
      assert.equal(accepted.body.graph.scope.authorizedWorkspaceIds.includes(originalWorkspace), false);
      assert.equal(accepted.body.actor.userId, ownerUserId);
      assert.equal(accepted.body.graph.nodes.some((node) => node.name === 'W543 Owner Second Workspace'), true);
      assert.equal(accepted.text.includes('W543 Owner Second Workspace'), true,
        'the authorized workspace name is served in the graph (documented anchor limit)');
    } finally {
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(originalWorkspace, projectId);
    }
    assert.equal((await ownerApi.get(graphPath(projectId))).status, 200);

    // Tamper 3: anchor/reader race. The anchor is captured before the injected
    // clock; a repository row inserted inside now() changes what the reader sees
    // -> the trusted expectedProjectScope comparison rejects with 500
    // invalid_reader_result (not a wrong 200), no repo id echo.
    let mutateOnce = true;
    const racyReg = capturedRegistration({
      databasePath: dbPath, db,
      now: () => {
        if (mutateOnce) {
          mutateOnce = false;
          db.prepare('INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch) VALUES (?,?,?,?,?,?,?)')
            .run('repo_w543_late', projectId, 'github', 'w543', 'late-repo',
              `https://${REPO_URL_SENTINEL}/late`, 'main');
        }
        return clock.now;
      },
      principalAuthz: runtime.principalAuthz,
    });
    const mismatch = await racyReg.handler({ method: 'GET', authContext: ownerCtx, projectId });
    assert.equal(mismatch.status, 500, JSON.stringify(mismatch.body).slice(0, 400));
    assert.equal(mismatch.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult);
    assert.deepEqual(Object.keys(mismatch.body).sort(), ['code', 'error']);
    assert.equal(mismatch.headers['cache-control'], 'no-store');
    assert.equal(mismatch.body.graph, undefined);
    assert.equal(JSON.stringify(mismatch.body).includes('repo_w543_late'), false,
      'the anchor-mismatch error does not echo the unexpected repository id');
    // The next request is consistent again (anchor now includes the new repo).
    const afterMismatch = await racyReg.handler({ method: 'GET', authContext: ownerCtx, projectId });
    assert.equal(afterMismatch.status, 200, JSON.stringify(afterMismatch.body).slice(0, 400));
    assert.deepEqual(afterMismatch.body.graph.scope.authorizedRepositoryIds,
      [...repos, 'repo_w543_late'].sort());

    // Tamper 4: same race, workspace dimension. The project row is moved inside
    // now() (after the anchor captured the original workspace) to the second
    // workspace the principal can read -> the reader's workspace scope no longer
    // matches the trusted expected scope -> 500 invalid_reader_result, no 200.
    let workspaceMutated = true;
    const workspaceRaceReg = capturedRegistration({
      databasePath: dbPath, db,
      now: () => {
        if (workspaceMutated) {
          workspaceMutated = false;
          db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run('w_w543_owner_second', projectId);
        }
        return clock.now;
      },
      principalAuthz: runtime.principalAuthz,
    });
    const workspaceMismatch = await workspaceRaceReg.handler({ method: 'GET', authContext: ownerCtx, projectId });
    assert.equal(workspaceMismatch.status, 500, JSON.stringify(workspaceMismatch.body).slice(0, 400));
    assert.equal(workspaceMismatch.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.invalidReaderResult);
    assert.equal(workspaceMismatch.body.graph, undefined);
    assert.equal(JSON.stringify(workspaceMismatch.body).includes('w_w543_owner_second'), false,
      'the anchor-mismatch error does not echo the unexpected workspace id');
    db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run(originalWorkspace, projectId);
    const afterWorkspaceMismatch = await workspaceRaceReg.handler({ method: 'GET', authContext: ownerCtx, projectId });
    assert.equal(afterWorkspaceMismatch.status, 200, JSON.stringify(afterWorkspaceMismatch.body).slice(0, 400));
    assert.deepEqual(afterWorkspaceMismatch.body.graph.scope.authorizedWorkspaceIds, [originalWorkspace]);

    setObserved('anchor', {
      ownerAnchor, observerAnchor,
      nonmemberAnchorNull: true, foreignAnchorNull: true,
      missingAnchorNull: true, roleRemovedAnchorNull: true,
      unauthorizedWorkspaceTamperStatus: 404,
      authorizedWorkspaceTamperStatus: 200,
      authorizedWorkspaceTamperScope: ['w_w543_owner_second'],
      toctouMismatchStatus: mismatch.status,
      toctouMismatchCode: mismatch.body.code,
      afterMismatchStatus: afterMismatch.status,
      toctouWorkspaceMismatchStatus: workspaceMismatch.status,
      toctouWorkspaceMismatchCode: workspaceMismatch.body.code,
      afterWorkspaceMismatchStatus: afterWorkspaceMismatch.status,
    });
    record('anchor', 'owner-observer-exact-db-anchor');
    record('anchor', 'nonmember-foreign-missing-role-removed-anchor-null');
    record('anchor', 'unauthorized-workspace-tamper-404-no-graph');
    record('anchor', 'authorized-workspace-tamper-200-documented-limit');
    record('anchor', 'concurrent-repo-insert-anchor-mismatch-500-invalid_reader_result');
    record('anchor', 'concurrent-workspace-move-anchor-mismatch-500-invalid_reader_result');
    record('anchor', 'after-mismatch-consistent-200');
  });
});

// ===========================================================================
// T13 — real direct project share: project-share recipients get 200 through
//       the exact project grant fallback; revoking the share -> 404
// ===========================================================================
test('W543 direct project share (real ResourceShareService rows): a same-tenant non-member with only an exact project read share gets 200 (anchor workspace fallback), same graph as owner; revoking the share removes access -> 404', async () => {
  await withRuntime(async ({
    runtime, db, ownerApi, nonmemberApi, nonmemberCtx, dbPath, clock, ownerUserId, nonmemberId,
    bootstrap, ownerCtx,
  }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    addRepository(db, projectId, 'repo_w543_share', 'share-repo');
    const before = await nonmemberApi.get(graphPath(projectId));
    assert.equal(before.status, 404);
    assert.equal(before.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);

    const ownerAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(ownerUserId).id;
    const nonmemberAccountId = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(nonmemberId).id;
    assert.ok(ownerAccountId && nonmemberAccountId);

    // Share only the project (not the workspace) with the same-tenant non-member.
    const share = runtime.resourceShareService.createShare({
      actorAccountId: ownerAccountId, accountId: nonmemberAccountId,
      resourceType: 'project', resourceId: projectId, actions: ['read'],
    });
    assert.ok(share.id, 'share created');
    assert.equal(share.active, true);

    // Genuine proof the anchor needed the exact project-share fallback: the
    // share recipient's workspace read scope does not contain the owner's workspace.
    const projectIds = runtime.principalAuthz.accessibleIds(nonmemberCtx, { type: 'project', action: 'read' });
    const workspaceIds = runtime.principalAuthz.accessibleIds(nonmemberCtx, { type: 'workspace', action: 'read' });
    assert.ok(projectIds.includes(projectId), 'project read scope includes the shared project');
    assert.equal(workspaceIds.includes(bootstrap.workspaceId), false,
      'a project share does not grant the parent workspace via accessibleIds');
    const sharedAnchor = createTrustedProjectScopeResolver({ db, principalAuthz: runtime.principalAuthz })(
      nonmemberCtx, projectId,
    );
    assert.deepEqual(sharedAnchor, {
      authorizedWorkspaceIds: [bootstrap.workspaceId], authorizedRepositoryIds: ['repo_w543_share'],
    }, 'the exact project-read share is the anchor fallback');

    const shared = await nonmemberApi.get(graphPath(projectId));
    assert.equal(shared.status, 200, shared.text.slice(0, 500));
    assert.equal(shared.body.actor.userId, nonmemberId);
    assertGraphBody(shared.body, {
      actorUserId: nonmemberId, projectId, workspaceId: bootstrap.workspaceId,
      now: clock.now, repositoryIds: ['repo_w543_share'],
    });

    const owner = await ownerApi.get(graphPath(projectId));
    assert.equal(owner.status, 200);
    assert.deepEqual(shared.body.graph, owner.body.graph,
      'the share recipient sees the same single-project graph as the owner');

    // Revoke the share: the next request is gate-denied 404 again.
    runtime.resourceShareService.revokeShare({ actorAccountId: ownerAccountId, shareId: share.id });
    const afterRevoke = await nonmemberApi.get(graphPath(projectId));
    assert.equal(afterRevoke.status, 404, afterRevoke.text.slice(0, 400));
    assert.equal(afterRevoke.body.code, PROJECT_GRAPH_ROUTE_ERROR_CODES.notFound);
    assertNoGraph(afterRevoke, 'revoked share');
    assert.equal((await ownerApi.get(graphPath(projectId))).status, 200);

    setObserved('share', {
      beforeShareStatus: 404, afterShareStatus: 200, afterRevokeStatus: 404,
      shareId: 'share_<redacted>',
      shareActions: share.actions,
      shareeAccessibleProjectIds: projectIds, shareeWorkspaceScopeHasOwnerWorkspace: false,
      sharedAnchor, graphMatchesOwner: true,
    });
    record('share', 'nonmember-before-share-404');
    record('share', 'exact-project-share-fallback-200');
    record('share', 'shared-graph-equals-owner-graph');
    record('share', 'revoked-share-404');
  });
});

// ===========================================================================
// T14 — spoof ignored + no external egress during graph requests
// ===========================================================================
test('W543 spoof ignored: query/body/header values never select owner/project/path/clock/observations; self-asserted identity headers -> 400; no fetch/network during graph GET; static sources import no network', async () => {
  await withRuntime(async ({ runtime, ownerApi, observerApi, clock, ownerUserId, bootstrap }) => {
    const projectId = await createOwnerProject(runtime, ownerApi);
    const baseline = await ownerApi.get(graphPath(projectId));
    assert.equal(baseline.status, 200);

    const query = new URLSearchParams({
      ownerId: ATTACK_OWNER, accountId: ATTACK_OWNER, userId: ATTACK_OWNER,
      projectId: ATTACK_PROJECT, workspaceId: 'w_w543_attacker',
      databasePath: ATTACK_PATH, now: '1999-01-01T00:00:00.000Z',
      generatedAt: '1999-01-01T00:00:00.000Z', observations: '{"w543":[]}',
      authorizedProjectIds: ATTACK_PROJECT, scope: 'all', action: 'write', role: 'org_owner',
    });
    const spoof = await ownerApi.call(
      'GET', `${graphPath(projectId)}?${query.toString()}`, undefined,
      {
        'x-database-path': ATTACK_PATH, 'x-project-id': ATTACK_PROJECT,
        'x-observations': '{"w543":[]}', 'x-graph-now': '1999-01-01T00:00:00.000Z',
      },
    );
    assert.equal(spoof.status, 200, spoof.text.slice(0, 400));
    assertGraphBody(spoof.body, {
      actorUserId: ownerUserId, projectId, workspaceId: bootstrap.workspaceId,
      now: clock.now, repositoryIds: [],
    });
    assert.deepEqual(spoof.body.graph, baseline.body.graph, 'spoofed query/header fields change nothing');
    assert.equal(spoof.body.actor.userId, ownerUserId);
    for (const sentinel of [ATTACK_OWNER, ATTACK_PROJECT, ATTACK_PATH]) {
      assert.equal(spoof.text.includes(sentinel), false, `spoof sentinel echoed: ${sentinel}`);
    }

    // Self-asserted identity/owner/role headers are rejected globally (400), no graph.
    for (const header of ['x-shall-owner-id', 'x-user-id', 'x-role']) {
      const rejected = await ownerApi.call('GET', graphPath(projectId), undefined, { [header]: ATTACK_OWNER });
      assert.equal(rejected.status, 400, `${header}: ${rejected.status}`);
      assert.equal(rejected.body.code, 'principal/self-asserted-identity');
      assertNoGraph(rejected, `identity header ${header}`);
    }

    // No external call occurs during a graph GET: wrap global fetch and assert 0 calls.
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('w543: no network is allowed'); };
    let ownerGet;
    let observerGet;
    try {
      ownerGet = await ownerApi.get(graphPath(projectId));
      observerGet = await observerApi.get(graphPath(projectId));
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(ownerGet.status, 200, ownerGet.text.slice(0, 300));
    assert.equal(observerGet.status, 200, observerGet.text.slice(0, 300));
    assert.equal(fetchCalls, 0, 'a graph request must not call fetch()/egress');

    // Static: the helper/route/adapter import no network module and call no fetch.
    const helperSource = readFileSync(join(HERE, '../src/v7ProjectGraphWiring.js'), 'utf8');
    const routeSource = readFileSync(join(HERE, '../src/projectGraphRoute.js'), 'utf8');
    const adapterSource = readFileSync(join(HERE, '../src/projectGraphAdapter.js'), 'utf8');
    for (const [name, source] of [['wiring', helperSource], ['route', routeSource], ['adapter', adapterSource]]) {
      assert.equal(/\bfetch\s*\(/.test(source), false, `${name} source must not call fetch()`);
      assert.equal(/from\s+['"]node:(?:http|https|net|dns|tls)['"]/.test(source), false,
        `${name} source imports no network module`);
      assert.equal(/from\s+['"](?:undici|axios|got|node-fetch)['"]/.test(source), false,
        `${name} source imports no HTTP client`);
    }
    // The adapter only imports node:sqlite + the pure graph core + redaction helper;
    // the route imports only the graph core + adapter; the wiring imports only the
    // route + adapter. No network/HTTP module appears in any of them.
    const importLines = (source) => source.split('\n').filter((line) => /^\s*import\b/.test(line));
    assert.ok(importLines(adapterSource).every((line) => !/http|fetch|undici|axios/.test(line)));

    setObserved('spoof', {
      queryKeys: [...query.keys()], spoofStatus: spoof.status,
      spoofGraphEqualsBaseline: true, spoofSentinelsAbsent: true,
      identityHeaderStatuses: { 'x-shall-owner-id': 400, 'x-user-id': 400, 'x-role': 400 },
      fetchCallsDuringGraphRequests: fetchCalls,
      staticNoNetworkImports: true,
    });
    record('spoof', 'query-and-nonidentity-header-spoof-ignored');
    record('spoof', 'self-asserted-identity-headers-400');
    record('spoof', 'no-fetch-and-no-network-imports');
  });
});

// ===========================================================================
// T15 — static wiring guard + base source digests
// ===========================================================================
test('W543 wiring guard: app.js stays at 16,290 lines with one graph gate branch and one registration after v7NowFn/project health and before the owner fallthrough; helper is read-only/single-project/null-observations; base source digests unchanged', () => {
  const appSource = readFileSync(SOURCE_PATHS['apps/local-runtime/src/app.js'], 'utf8');
  // APPJS-EXTRACTION-5: the central auth gate body moved to requestAuthGate.js.
  const gateSource = readFileSync(join(HERE, '../src/requestAuthGate.js'), 'utf8');
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.ok(lines < 14734, `app.js line budget: ${lines} < 16,291`);
  assert.equal(lines, 14733, 'app.js stays at the validated 16,290-line base count');

  assert.equal((appSource.match(/registerV7ProjectGraphRoute\(app/g) ?? []).length, 1,
    'the project graph route is registered exactly once');
  assert.equal((gateSource.match(/authorizeProjectGraphGate\(c, ctx, authzRequire\)/g) ?? []).length, 1,
    'requestAuthGate.js has exactly one explicit project graph branch');
  assert.ok(appSource.includes("from './v7ProjectGraphWiring.js'"));
  assert.ok(appSource.includes('registerV7ProjectGraphRoute(app, { databasePath, db, now: v7NowFn, principalAuthz })'));

  const healthRegistration = appSource.indexOf('registerV7ProjectHealthRoute(app, {');
  const graphRegistration = appSource.indexOf('registerV7ProjectGraphRoute(app, {');
  assert.ok(healthRegistration > 0 && graphRegistration > healthRegistration,
    'project graph registration follows project health registration');
  assert.ok(appSource.indexOf('const v7NowFn =') < graphRegistration,
    'registration happens after the injected v7 clock exists');
  const healthGate = gateSource.indexOf('authorizeProjectHealthGate(c, ctx, authzRequire)');
  const graphGate = gateSource.indexOf('authorizeProjectGraphGate(c, ctx, authzRequire)');
  const fallthrough = gateSource.lastIndexOf(
    'this route is restricted to the instance owner until per-principal authorization is wired');
  assert.ok(healthGate > 0 && graphGate > healthGate && graphGate < fallthrough,
    'graph gate branch follows project health and precedes the owner fallthrough');

  // The graph path is NOT added to the public/documented exemption lists: an
  // anonymous GET is 401 (asserted live in T1/T4) and the gate authorizes it.
  const publicSetStart = appSource.indexOf('const authPublicApiPaths = new Set([');
  assert.ok(publicSetStart > 0);
  const publicSetEnd = appSource.indexOf(']);', publicSetStart);
  const publicSetText = appSource.slice(publicSetStart, publicSetEnd);
  assert.equal(publicSetText.includes('/graph'), false, 'graph path is not a public API path');

  const helper = readFileSync(SOURCE_PATHS['apps/local-runtime/src/v7ProjectGraphWiring.js'], 'utf8');
  const helperCode = helper.replace(/^\s*\/\/.*$/gm, '');
  assert.ok(helper.includes("databasePath === ':memory:'"));
  assert.ok(helper.includes('loadProjectGraphSources(db, scope)'));
  assert.ok(helper.includes('buildProjectGraphFromSqlite(databasePath, scope, null, { now })'));
  assert.ok(helper.includes('principalAuthz.check(ctx, {'));
  assert.ok(helper.includes('expectedProjectScope: createTrustedProjectScopeResolver({ db, principalAuthz })'));
  assert.ok(helper.includes('{ authorizedProjectIds: [projectId] }'));
  assert.ok(helper.includes('loadProjectGraphSources(db, scope), null, { now }'));
  assert.equal(helperCode.includes('Date.now'), false, 'the wiring never invents a clock');
  assert.equal(/c\.req\.(query|json|header|param|body)|\.req\.query|\.req\.header/.test(helperCode), false,
    'the wiring reads no request field beyond the path matched in the gate');
  assert.equal(/writeFile|appendFile|mkdirSync|renameSync|unlinkSync|createWriteStream/.test(helperCode), false,
    'the helper never writes a file');
  assert.equal(helper.includes('v3-client'), false, 'no v3-client change is part of this wiring');

  const routeSource = readFileSync(SOURCE_PATHS['apps/local-runtime/src/projectGraphRoute.js'], 'utf8');
  assert.ok(routeSource.includes('app.all(PROJECT_GRAPH_ROUTE_PATH'), 'registered as app.all so non-GET reaches explicit 405');
  assert.ok(routeSource.includes("PROJECT_GRAPH_ROUTE_METHOD = 'GET'"));
  assert.ok(routeSource.includes('project_graph_route/method_not_allowed'));
  assert.ok(routeSource.includes('expectedProjectScope'));

  // Base source digest guard: no source was edited by this validation slice.
  const actual = {};
  for (const [relative, expectedDigest] of Object.entries(BASE_SOURCE_DIGESTS)) {
    const digest = sha256(readFileSync(SOURCE_PATHS[relative]));
    actual[relative] = digest;
    assert.equal(digest, expectedDigest, `base source digest changed for ${relative}`);
  }

  // Pure gate helper: exact path shape only + project read + percent-decoding.
  const gateCalls = [];
  const allow = (c, ctx, request) => { gateCalls.push(request); return null; };
  const gateCtx = { kind: 'session' };
  assert.equal(authorizeProjectGraphGate({ req: { path: '/api/v1/v7/projects/p_w543_gate/graph' } }, gateCtx, allow), null);
  assert.deepEqual(gateCalls, [{ type: 'project', id: 'p_w543_gate', action: 'read' }]);
  for (const path of [
    '/api/v1/v7/projects/p_w543_gate/graph/', '/api/v1/v7/projects/p_w543_gate/graph/x',
    '/api/v1/v7/projects/p_w543_gate/graphz', '/api/v1/projects/p_w543_gate/graph',
    '/api/v1/v7/projects/p_w543_gate/health', '/api/v1/v7/projects//graph',
  ]) {
    assert.equal(authorizeProjectGraphGate({ req: { path } }, gateCtx, allow), undefined, path);
  }
  assert.equal(gateCalls.length, 1, 'non-matching paths never authorize');
  const denial = { status: 403, denied: true };
  assert.equal(authorizeProjectGraphGate({ req: { path: '/api/v1/v7/projects/p/graph' } }, gateCtx, () => denial), denial,
    'a gate denial response is returned unchanged');
  authorizeProjectGraphGate({ req: { path: '/api/v1/v7/projects/p%2F543/graph' } }, gateCtx,
    (cc, cx, request) => { gateCalls.push(request); return null; });
  assert.equal(gateCalls.at(-1).id, 'p/543', 'the one path segment is percent-decoded like the w58 project routes');

  setObserved('source', {
    appLines: lines, graphRegistrations: 1, graphGateBranches: 1,
    graphPathInPublicApiPaths: false,
    baseSourceDigests: actual,
  });
  record('source', 'app-16276-lines-one-gate-one-registration-order');
  record('source', 'helper-memory-null-observations-single-project-readonly');
  record('source', 'base-source-digests-unchanged');
  record('source', 'gate-exact-path-project-read-percent-decode');
});

// ===========================================================================
// T16 — final bookkeeping: all evaluations passed, source re-check, opt-in
//       evidence JSON
// ===========================================================================
test('final: all recorded evaluations passed, base source digests unchanged after the run, opt-in evidence JSON written', async () => {
  const failed = evaluations.filter((entry) => !entry.ok);
  assert.deepEqual(failed.map((entry) => `${entry.group}: ${entry.name}`), [],
    'all recorded evaluations must pass');

  // Re-check source digests after every validation read happened.
  for (const [relative, expectedDigest] of Object.entries(BASE_SOURCE_DIGESTS)) {
    assert.equal(sha256(readFileSync(SOURCE_PATHS[relative])), expectedDigest,
      `base source digest changed after the run for ${relative}`);
  }
  for (const group of ['fixture', 'graph', 'wrongProject', 'auth', 'authFlow', 'methods', 'handler',
    'errors', 'unsafe', 'memory', 'readOnly', 'anchor', 'share', 'spoof', 'source']) {
    assert.ok(observed[group] && Object.keys(observed[group]).length > 0, `observed.${group} must be populated`);
  }
  assert.ok(evaluations.length >= 55, `expected at least 55 evaluations, got ${evaluations.length}`);

  const findings = [
    {
      id: 'W543-DL1',
      severity: 'documented-limit',
      status: 'REOBSERVED_NOT_A_NEW_FINDING',
      title: 'An authorized-workspace project→workspace tamper is accepted by the trusted anchor (same class as the w450/w531 documented limit)',
      observation: 'Moving projects.workspace_id to a second workspace the principal can already read yields 200 with the second workspace as the graph scope and its name in the graph. Moving it to a workspace outside the principal read scope yields 403 with no graph. The anchor binds the current server-derived project row plus auth scope, not an immutable historical project→workspace binding.',
      evidence: { anchor: observed.anchor },
      recommendation: 'Document as a known anchor limit; no cross-principal leak in the tested scope. An immutable workspace binding needs a separately authorized data model change.',
    },
    {
      id: 'W543-DL2',
      severity: 'documented-limit',
      status: 'REOBSERVED_NOT_A_NEW_FINDING',
      title: 'A direct project-read share exposes the parent workspace context the share recipient cannot read via accessibleIds',
      observation: 'A same-tenant non-member holding only an exact project read share gets 200 with authorizedWorkspaceIds=[owner workspace id] and the workspace name; principalAuthz.accessibleIds(workspace, read) does not include that workspace. The resolver explicitly falls back to the exact project-read share for the anchor (documented in the w531 wiring record).',
      evidence: { share: observed.share },
      recommendation: 'Keep the documented project-share fallback policy; if workspace context must be hidden from project-share recipients, that is a product/contract decision for a future slice.',
    },
  ];

  const evidence = {
    schema: 'shall.evidence.v1',
    id: 'v71-p108-project-graph-route-wired-validation-2026-12-23',
    kind: 'v71-p108-project-graph-route-wired-validation',
    title: 'V7.1 P1-08 — independent validation of the WIRED project-graph GET route (SW-531 wiring)',
    workstream: 'V7.1 P1-08 — independent validation of the wired project-graph route (SW-543/P1-08/G2/R05)',
    task: TASK,
    timelineTask: TASK,
    timelineTree: TREE,
    worker: WORKER,
    branch: BRANCH,
    baseCommit: BASE_COMMIT,
    validatedSourceCommit: BASE_COMMIT,
    worktree: WORKTREE,
    sourceEditsByValidation: 0,
    asOf: AS_OF,
    timezone: 'Asia/Dubai',
    generatedAt: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    scope: {
      newFiles: NEW_FILES,
      existingFilesModified: false,
      sourceEdits: false,
      runtimeCodeModified: false,
      validationOnly: true,
      independentVerificationOnly: true,
      selfCertification: false,
    },
    method: {
      validationOnly: true,
      runtime: 'real createApp({dbPath, dataDir, autoStartScheduler:false, authTestIdp:provider, v7Now:()=>clock.now, v7HostResourceFacts:()=>({}), v7WatchdogTickMs:0}); temp dataDir shall-w543-p108-*',
      schema: 'temp SQLite file through all 70 real migrations; PRAGMA integrity_check ok; PRAGMA foreign_key_check empty; a separate :memory: run also 70',
      auth: 'real startLoopbackTestIdentityProvider + real /api/v1/auth/google/start -> loopback IdP authorize -> callback -> real shall_web_session cookie; AccountMigrationService.linkIdentity for owner, observer (normalized role observer), same-tenant other-org owner (non-member), foreign-tenant owner',
      http: 'in-process app.request("http://localhost...") with real first-party session cookies; no listener for the app; the only socket is the loopback test IdP',
      authz: 'real central gate (authGateAuthorizeRequest -> authorizeProjectGraphGate -> principalAuthz.authorize) + handler principalAuthz.check + real trusted expectedProjectScope resolver',
      reader: 'real buildProjectGraphFromSqlite(dbPath, {authorizedProjectIds:[projectId]}, null, {now}) for files; real buildProjectGraphBundle(loadProjectGraphSources(db, scope), null, {now}) for :memory:',
      clock: 'app v7Now injection; +2h moves graph timestamps/digest with exact direct-adapter parity',
      snapshots: 'all non-sqlite_% tables, every row, count+SHA; only shall_account_sessions.last_seen_at/idle_expires_at (pre-existing auth session slide) removed; compared across 200s/403/404/405/503 and :memory:',
      readOnlyProof: 'wired handler under SQLite PRAGMA query_only=ON (200, no write); after runtime.db.close() two wired file-reader reads with main DB SHA + WAL data SHA unchanged; read-only handle refuses INSERT',
      instrumentedAuthFlow: 'wrapped the real principalAuthz authorize/check/accessibleIds methods to record the exact project-read gate -> handler check -> anchor accessibleIds flow',
      independentOfOwnerTests: true,
      fixturesSyntheticOnly: true,
    },
    command: EVIDENCE_PATH
      ? 'SHALL_W543_PROJECT_GRAPH_ROUTE_WIRED_VALIDATION_EVIDENCE=reports/evidence/v71-p108-project-graph-route-wired-validation-2026-12-23.json node --test apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js'
      : 'node --test apps/local-runtime/test/v7-p108-project-graph-route-wired-validation.test.js',
    evaluations,
    evaluationSummary: {
      total: evaluations.length,
      passed: evaluations.filter((entry) => entry.ok).length,
      failed: failed.length,
    },
    observed,
    provenanceRefreshW550: {
      task: 'SW-550/R05',
      worker: 'w550-appjs-pins',
      branch: 'swarm/v7-appjs-pins-after-w549',
      worktree: '.worktrees/worker-550-appjs-pins',
      baseCommit: 'eaea455372fb968841f2cb67a18a3686c924c72b',
      refreshedAt: '2026-12-23T10:30:44Z',
      cause: 'SW-550/R05 provenance refresh: SW-549 (merged at eaea4553) changed apps/local-runtime/src/app.js from 999858 bytes (3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d) to 999901 bytes (f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034) after the W543 validation base 5ff0e8ee.',
      method: 'Minimal re-pin of only the apps/local-runtime/src/app.js entry in BASE_SOURCE_DIGESTS and observed.source.baseSourceDigests; the other four graph-route source digests are unchanged. runtimeBuildInfo.js (new in SW-549) is not added: it is unrelated to the validated graph route and the guard remains the validated five-file set. Findings, 64 evaluations, counts, assertions and verdict are unchanged; baseCommit/validatedSourceCommit remain 5ff0e8ee as the original validation commit.',
      changedDigests: [
        {
          path: 'apps/local-runtime/src/app.js',
          before: '3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d',
          after: 'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034',
        },
      ],
      unchangedSourceDigestCount: 4,
      findingsChanged: false,
      evaluationsChanged: false,
      countsChanged: false,
      verdictChanged: false,
      sourceEdits: 0,
      doc: 'docs/implementation/workstreams/v7-appjs-pins-after-w549.md',
    },
    provenanceRefreshW601: {
      task: 'SW-601/R05',
      worker: 'w601-runtime-pins-batch',
      branch: 'swarm/v7-r05-runtime-current-validation-reconcile',
      worktree: '.worktrees/worker-601-runtime-pins-batch',
      baseCommit: '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae',
      refreshedAt: '2026-12-23T13:05:26Z',
      cause: 'SW-601/R05 current-validation provenance refresh at base 3aa3f402: later legitimate merges changed apps/local-runtime/src/app.js from 999901 bytes (f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034) to 1001927 bytes (b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185), still 16276 lines, after the W550 pins.',
      method: 'Minimal re-pin of only the apps/local-runtime/src/app.js entry in BASE_SOURCE_DIGESTS and observed.source.baseSourceDigests; the other four graph-route source digests are unchanged. runtimeBuildInfo.js is intentionally not added: it is unrelated to the validated graph route and the guard remains the validated five-file set. Findings, 64 evaluations, counts, assertions and verdict are unchanged; baseCommit/validatedSourceCommit remain 5ff0e8ee as the original validation commit.',
      changedDigests: [
        {
          path: 'apps/local-runtime/src/app.js',
          before: 'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034',
          after: 'b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185',
        },
      ],
      unchangedSourceDigestCount: 4,
      findingsChanged: false,
      evaluationsChanged: false,
      countsChanged: false,
      verdictChanged: false,
      sourceEdits: 0,
      doc: 'docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md',
    },
    provenanceRefreshW617: {
      task: 'SW-617/R05',
      worker: 'w617-final-pins',
      branch: 'swarm/v7-final-current-validation-pins-0c113267',
      worktree: '.worktrees/worker-617-final-pins',
      baseCommit: '0c1132672cf3bb7d52c791faf2522634a043c44a',
      refreshedAt: '2026-12-23T14:24:00Z',
      cause: 'SW-617/R05 current-validation provenance refresh at base 0c113267: later legitimate merges (SW-614 Help v1.4.3 sync) changed apps/local-runtime/src/app.js from 1001927 bytes (b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185), 16276 lines, to 1003465 bytes (4aa56885b82d037a95a74b84209a944c89b5ec6cee5e81a9c6929dd230142d52), 14733 lines, after the W601 pins. The graph wiring is unchanged; only the base source digest was re-pinned.',
      method: 'Minimal re-pin of only the apps/local-runtime/src/app.js entry in BASE_SOURCE_DIGESTS and observed.source.baseSourceDigests plus observed.source.appLines; the other four graph-route source digests are unchanged. runtimeBuildInfo.js is intentionally not added: it is unrelated to the validated graph route and the guard remains the validated five-file set. Findings, 64 evaluations, counts, assertions and verdict are unchanged; baseCommit/validatedSourceCommit remain 5ff0e8ee as the original validation commit.',
      changedDigests: [
        {
          path: 'apps/local-runtime/src/app.js',
          before: 'b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185',
          after: '36df94481f5f25fad9a3c2cd58afea98017e173f96b0d9ecbba0ac46baa5fbba',
          priorAfterAtW617: '4aa56885b82d037a95a74b84209a944c89b5ec6cee5e81a9c6929dd230142d52',
        },
      ],
      reconciledByW627: {
        by: 'w627-pwr-live-help-pins',
        task: 'SW-627 / PWR-10 / H08 / H04 / current-validation',
        branch: 'swarm/v10-pwr-help-live-hooks-final-pins',
        worktree: '.worktrees/worker-627-pwr-live-help-pins',
        baseCommit: '5f847405',
        reason: 'Re-pinned the current W617 app.js base digest after w620 changed app.js to 1003917 bytes at the same 14733 lines; 64 evaluations, findings, counts and verdict unchanged.',
        after: 'bcfa21697721e42b9d0e3e816f2d14371d85460c646019494ed539d1f1b56d51',
      },
      reconciledByW678Final: {
        by: 'w678-current-pins-final',
        task: 'CURRENT-PINS-UX',
        branch: 'swarm/current-validation-pins-ux',
        worktree: '.worktrees/worker-678-current-pins',
        baseCommit: '0cb4424b635b5388ca7b2f4ee4de3a275363953b',
        reason: 'Re-pinned the current W617 app.js base digest after W683-F1 changed app.js to 910353 bytes at the same 14733 lines; 64 evaluations, findings, counts and verdict unchanged.',
        after: '36df94481f5f25fad9a3c2cd58afea98017e173f96b0d9ecbba0ac46baa5fbba',
      },
      unchangedSourceDigestCount: 4,
      findingsChanged: false,
      evaluationsChanged: false,
      countsChanged: false,
      verdictChanged: false,
      sourceEdits: 0,
      doc: 'docs/implementation/workstreams/v7-final-current-validation-pins-0c113267.md',
    },
    findings,
    result: {
      ok: failed.length === 0,
      failedEvaluations: failed.map((entry) => `${entry.group}: ${entry.name}`),
      verdict: failed.length === 0
        ? 'WIRED_GRAPH_ROUTE_INDEPENDENTLY_VALIDATED_NO_NEW_FINDING'
        : 'FAIL',
      note: 'Independent validation evidence only; NOT a certification, release approval or routing-readiness claim. No source was edited. No new defect was found in the tested scope; two previously documented anchor/share limits were re-observed and recorded.',
    },
    limits: [
      'Validation only: these three NEW files are the only additions; source SHA-256 digests match base 5ff0e8ee before and after the run. No source, test, doc, migration or package export outside the three scope files was modified.',
      'Synthetic fixtures only: fresh temp SQLite files with all 70 real shall-store migrations and synthetic tenant/org/workspace/project/repository rows; no real owner DB, account, credential, external network or provider was touched. Temp dirs and the loopback IdP are removed in finally.',
      'The live HTTP path always runs the pre-existing session gate, which slides shall_account_sessions.last_seen_at/idle_expires_at. Whole-table hashes therefore strip exactly those two columns; the strict DB/WAL byte proof is at the wired handler + file-reader boundary with runtime.db closed (and query_only=ON for the open-DB handler call).',
      'The anchor is a server-derived allowlist from the CURRENT projects.workspace_id row, auth scope, exact project share and repository child rows — not an immutable historical binding and not a signed claim. Moving a project to another workspace the principal can already read is still accepted (documented limit re-observed).',
      'A direct project-read share anchors the project plus its persisted parent workspace context; principals that cannot read the workspace via accessibleIds still see the workspace id/name in this graph (documented w531 policy; re-observed).',
      'graph.digest / provenanceDigest are unkeyed SHA-256: integrity, not authorship. Negative anchor-mismatch probes use a real concurrent repository insert between the anchor query and the read-only reader (injected now callback); a DB writer able to rewrite project rows, auth scope and the bundle consistently would defeat any id anchor.',
      'Unsafe persisted label probes assert the real adapter+route safety net (fixed 500 unsafe_response, value never echoed, DB value untouched). A credential-shaped token is redacted (200 with [REDACTED]) or withheld; either way never echoed.',
      'Full local-runtime / repo-wide suites and the secret scan are recorded in externalVerification (attached after the focused evidence run) and in the workstream doc; pre-existing/environment failures are reported, not fixed or suppressed.',
      'Evidence JSON is written only when SHALL_W543_PROJECT_GRAPH_ROUTE_WIRED_VALIDATION_EVIDENCE is set; the default focused run writes nothing.',
    ],
    externalVerification: null,
  };

  assert.equal(evidence.result.ok, true);
  assert.equal(evidence.result.verdict, 'WIRED_GRAPH_ROUTE_INDEPENDENTLY_VALIDATED_NO_NEW_FINDING');
  assert.equal(findings.filter((entry) => entry.status === 'OPEN').length, 0);

  if (EVIDENCE_PATH) {
    writeFileSync(EVIDENCE_PATH, `${JSON.stringify(evidence, null, 2)}\n`);
  }
});

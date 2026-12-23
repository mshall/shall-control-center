// V7.1 P1-08 — SW-447/P1-08/R05 INDEPENDENT validation of the read-only project health route.
//
// VALIDATION ONLY: no source edits. This file exercises the real route module
// (apps/local-runtime/src/projectHealthRoute.js) and the real adapter
// (apps/local-runtime/src/projectHealthAdapter.js) at base f93819de against a
// temp SQLite file built with the real 67 migrations and synthetic rows.
// Auth contexts are frozen fake objects in the shape the server-derived auth
// gate stores on the request; no server, cookie/session lifecycle, network,
// provider or real owner data is involved.
//
// Findings F1-F4 and gaps G1-G3 were recorded in
// docs/implementation/workstreams/v71-p108-project-health-route-audit.md and
// reports/evidence/v71-p108-project-health-route-validation-2026-12-23.json.
// F1-F4 are now fixed in projectHealthRoute.js; the "FINDING Fn" tests assert
// the fixed behaviour.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { PROJECT_HEALTH_SCHEMA, digestProjectHealth } from '../../../packages/shall-product/src/projectHealth.js';
import { WORKSPACE_LIFECYCLE_STATE_KEY } from '../../../packages/shall-product/src/workspaceLifecycle.js';
import {
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_VERSION,
  ProjectHealthAdapterError,
  assessProjectHealthFromSqlite,
} from '../src/projectHealthAdapter.js';
import {
  PROJECT_HEALTH_ROUTE_ERROR_CODES as CODES,
  PROJECT_HEALTH_ROUTE_LIMITATIONS,
  PROJECT_HEALTH_ROUTE_MAX_ID_LENGTH,
  PROJECT_HEALTH_ROUTE_METHOD,
  PROJECT_HEALTH_ROUTE_PATH,
  PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA,
  PROJECT_HEALTH_ROUTE_VERSION,
  createProjectHealthRouteHandler,
  createProjectMembershipAuthorizer,
  registerProjectHealthRoute,
} from '../src/projectHealthRoute.js';

const ADAPTER_SOURCE = fileURLToPath(new URL('../src/projectHealthAdapter.js', import.meta.url));
const ROUTE_SOURCE = fileURLToPath(new URL('../src/projectHealthRoute.js', import.meta.url));
const APP_SOURCE = fileURLToPath(new URL('../src/app.js', import.meta.url));

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const RECENT_DAY = new Date(NOW - 1 * DAY).toISOString();
const SEEDED_AT = '2026-12-01T00:00:00.000Z';
const MIGRATION_COUNT = 67;

const TENANT = 'tenant-w447';
const FOREIGN_TENANT = 'tenant-foreign-w447';
const ORG = 'org-w447';
const OTHER_ORG = 'org-w447-other';
const FOREIGN_ORG = 'org-w447-foreign';
const WORKSPACE = 'ws-w447';
const OTHER_WORKSPACE = 'ws-w447-other';
const FOREIGN_WORKSPACE = 'ws-w447-foreign';
const PROJECT_ID = 'p-health-w447';
const OTHER_PROJECT_ID = 'p-other-w447';
const FOREIGN_PROJECT_ID = 'p-foreign-w447';
const MISSING_PROJECT_ID = 'p-w447-does-not-exist';

const PROMPT_TEXT_SENTINEL = 'W447_PROMPT_TEXT_SECRET_SENTINEL';
const PROMPT_TITLE_SENTINEL = 'W447_PROMPT_TITLE_SECRET_SENTINEL';
const PROMPT_OUTPUT_SENTINEL = 'W447_PROMPT_OUTPUT_SECRET_SENTINEL';
const PROMPT_ERROR_SENTINEL = 'W447_PROMPT_ERROR_SECRET_SENTINEL';
const VERIFY_TITLE_SENTINEL = 'W447_VERIFY_TITLE_SECRET_SENTINEL';
const VERIFY_DETAIL_SENTINEL = 'W447_VERIFY_DETAIL_SECRET_SENTINEL';
const PROACTIVE_SUMMARY_SENTINEL = 'W447_PROACTIVE_SUMMARY_SECRET_SENTINEL';
const LOCAL_PATH_SENTINEL = '/Users/w447-private/secret-repo';
const REPO_PASSWORD_SENTINEL = 'W447RepoPassword98765';
const REPO_URL_SENTINEL = `https://w447user:${REPO_PASSWORD_SENTINEL}@example.invalid/acme/health.git`;
const GHP_SENTINEL = 'ghp_W447SyntheticSecretToken1234';
const DISPLAY_NAME_SENTINEL = 'W447 Private Display Name';
const EMAIL_SENTINEL = 'w447-private-owner@example.invalid';

const OWNER_USER = 'user-owner-w447';
const OWNER_ACCOUNT = 'acct-owner-w447';
const OBSERVER_USER = 'user-observer-w447';
const OBSERVER_ACCOUNT = 'acct-observer-w447';
const NOREAD_USER = 'user-noread-w447';
const NOREAD_ACCOUNT = 'acct-noread-w447';
const NOMEMBER_USER = 'user-nonmember-w447';
const NOMEMBER_ACCOUNT = 'acct-nonmember-w447';
const OTHER_ORG_USER = 'user-otherorg-w447';
const OTHER_ORG_ACCOUNT = 'acct-otherorg-w447';
const FOREIGN_USER = 'user-foreign-w447';
const FOREIGN_ACCOUNT = 'acct-foreign-w447';

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function sessionContext(userId, accountId, tenantId = TENANT) {
  return deepFreeze({
    kind: 'session',
    principal: {
      accountId,
      userId,
      tenantId,
      status: 'active',
      displayName: DISPLAY_NAME_SENTINEL,
      email: EMAIL_SENTINEL,
      platformRole: 'owner',
      roles: ['org_owner'],
      isOwner: true,
    },
    session: {
      id: `sess-${accountId}`,
      accountId,
      revokedAt: null,
    },
  });
}

const OWNER_CONTEXT = sessionContext(OWNER_USER, OWNER_ACCOUNT);
const OBSERVER_CONTEXT = sessionContext(OBSERVER_USER, OBSERVER_ACCOUNT);
const NOREAD_CONTEXT = sessionContext(NOREAD_USER, NOREAD_ACCOUNT);
const NOMEMBER_CONTEXT = sessionContext(NOMEMBER_USER, NOMEMBER_ACCOUNT);
const OTHER_ORG_CONTEXT = sessionContext(OTHER_ORG_USER, OTHER_ORG_ACCOUNT);
const FOREIGN_CONTEXT = sessionContext(FOREIGN_USER, FOREIGN_ACCOUNT, FOREIGN_TENANT);

const sha256File = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

function snapshotDir(dir) {
  const files = readdirSync(dir).sort();
  const hashes = {};
  for (const name of files) hashes[name] = sha256File(join(dir, name));
  return { files, hashes };
}

function tempDbPath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w447-project-health-route-'));
  const path = join(dir, 'health.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    migrate(db);
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
  return path;
}

function addUser(db, id, tenantId, role, displayName) {
  db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, tenantId, `${id}@example.invalid`, displayName, role, 'active');
}

function addAccount(db, accountId, userId, status = 'active') {
  db.prepare('INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(accountId, userId, status, SEEDED_AT, SEEDED_AT);
}

function addMembership(db, membershipId, accountId, orgId, role, status = 'active') {
  db.prepare(
    'INSERT INTO shall_account_memberships (id, account_id, organization_id, status, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?)',
  ).run(membershipId, accountId, orgId, status, SEEDED_AT, SEEDED_AT);
  db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?, ?, ?)')
    .run(membershipId, role, SEEDED_AT);
}

function seedFixture(db) {
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, TENANT, 'W447 Tenant');
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)')
    .run(FOREIGN_TENANT, FOREIGN_TENANT, 'W447 Foreign Tenant');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W447 Org');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)')
    .run(OTHER_ORG, TENANT, 'W447 Other Org');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)')
    .run(FOREIGN_ORG, FOREIGN_TENANT, 'W447 Foreign Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run(WORKSPACE, ORG, 'W447 Workspace');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)')
    .run(OTHER_WORKSPACE, OTHER_ORG, 'W447 Other Workspace');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)')
    .run(FOREIGN_WORKSPACE, FOREIGN_ORG, 'W447 Foreign Workspace');

  addUser(db, OWNER_USER, TENANT, 'org_owner', 'W447 Owner');
  addUser(db, OBSERVER_USER, TENANT, 'observer', 'W447 Observer');
  addUser(db, NOREAD_USER, TENANT, 'engineer', 'W447 No-read Role');
  addUser(db, NOMEMBER_USER, TENANT, 'observer', 'W447 Non Member');
  addUser(db, OTHER_ORG_USER, TENANT, 'org_owner', 'W447 Other Org Owner');
  addUser(db, FOREIGN_USER, FOREIGN_TENANT, 'org_owner', 'W447 Foreign Owner');

  addAccount(db, OWNER_ACCOUNT, OWNER_USER);
  addAccount(db, OBSERVER_ACCOUNT, OBSERVER_USER);
  addAccount(db, NOREAD_ACCOUNT, NOREAD_USER);
  addAccount(db, NOMEMBER_ACCOUNT, NOMEMBER_USER);
  addAccount(db, OTHER_ORG_ACCOUNT, OTHER_ORG_USER);
  addAccount(db, FOREIGN_ACCOUNT, FOREIGN_USER);

  addMembership(db, 'mem-owner-w447', OWNER_ACCOUNT, ORG, 'org_owner');
  addMembership(db, 'mem-observer-w447', OBSERVER_ACCOUNT, ORG, 'observer');
  // A membership that exists and is active but carries only an unknown/removed
  // role: roleCan(role, 'read') is false -> 403 (not 404).
  addMembership(db, 'mem-noread-w447', NOREAD_ACCOUNT, ORG, 'guest_contractor');
  addMembership(db, 'mem-otherog-w447', OTHER_ORG_ACCOUNT, OTHER_ORG, 'org_owner');
  addMembership(db, 'mem-foreign-w447', FOREIGN_ACCOUNT, FOREIGN_ORG, 'org_owner');

  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(PROJECT_ID, WORKSPACE, `Health Project ${GHP_SENTINEL}`, 'existing');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(OTHER_PROJECT_ID, OTHER_WORKSPACE, 'Other Project', 'existing');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(FOREIGN_PROJECT_ID, FOREIGN_WORKSPACE, 'Foreign Project', 'existing');

  db.prepare(
    'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('repo-w447', PROJECT_ID, 'github', 'acme', 'health-app', REPO_URL_SENTINEL, 'main', LOCAL_PATH_SENTINEL);

  db.prepare(
    'INSERT INTO prompt_runs (id, project_id, prompt_text, status, title, output_text, error, created_at, started_at, completed_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'run-w447-1', PROJECT_ID, PROMPT_TEXT_SENTINEL, 'completed', PROMPT_TITLE_SENTINEL,
    PROMPT_OUTPUT_SENTINEL, PROMPT_ERROR_SENTINEL, RECENT_DAY, RECENT_DAY, RECENT, RECENT,
  );

  db.prepare(
    'INSERT INTO verification_runs (id, project_id, prompt_id, title, status, reviewer, created_at, completed_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('vr-w447-1', PROJECT_ID, null, VERIFY_TITLE_SENTINEL, 'open', 'Independent Reviewer', RECENT_DAY, null, RECENT);
  db.prepare(
    'INSERT INTO verification_findings (id, run_id, severity, title, detail, reproducible_evidence, status, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'vf-w447-1', 'vr-w447-1', 'high', VERIFY_TITLE_SENTINEL, VERIFY_DETAIL_SENTINEL,
    VERIFY_DETAIL_SENTINEL, 'open', RECENT, RECENT,
  );

  db.prepare(
    'INSERT INTO proactive_findings (id, fingerprint, project_id, category, severity, title, summary, evidence_json, confidence, status, owner, first_detected_at, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'pf-w447-1', 'fp-w447-1', PROJECT_ID, 'risk', 'high', PROACTIVE_SUMMARY_SENTINEL,
    PROACTIVE_SUMMARY_SENTINEL, JSON.stringify([PROACTIVE_SUMMARY_SENTINEL]), 1, 'open', null,
    RECENT, RECENT, RECENT,
  );
}

/** Create a fully migrated + seeded temp SQLite file. */
function makeFixture(t) {
  const path = tempDbPath(t);
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA foreign_keys = ON');
    seedFixture(db);
  } finally {
    db.close();
  }
  return path;
}

function withWriter(path, fn) {
  const db = new DatabaseSync(path);
  try {
    fn(db);
  } finally {
    db.close();
  }
}

/**
 * The app.js wiring shape: DB-membership authorizer against a read-only handle
 * + real read-only SQLite adapter reader + injected clock. Every dependency is
 * counted and appended to `events` so ordering is observable.
 */
function makeHarness(t, path, options = {}) {
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const membershipAuthorizer = createProjectMembershipAuthorizer({ db });
  const calls = { authorize: 0, read: 0, now: 0 };
  const events = [];
  const readCalls = [];
  const authorizeImpl = options.authorizeProject ?? ((ctx, projectId) => membershipAuthorizer(ctx, projectId));
  const readImpl = options.readProjectHealth
    ?? ((projectId, opts) => assessProjectHealthFromSqlite(path, projectId, opts));
  const nowImpl = options.nowImpl ?? (() => new Date(NOW));
  const handler = createProjectHealthRouteHandler({
    authorizeProject: (ctx, projectId) => {
      calls.authorize += 1;
      events.push('authorize');
      return authorizeImpl(ctx, projectId);
    },
    readProjectHealth: (projectId, opts) => {
      calls.read += 1;
      events.push('read');
      readCalls.push({ projectId, argKeys: Object.keys(opts ?? {}), now: opts?.now });
      return readImpl(projectId, opts);
    },
    now: () => {
      calls.now += 1;
      events.push('now');
      return nowImpl();
    },
  });
  return { handler, calls, events, readCalls, db };
}

function get(handler, authContext, projectId = PROJECT_ID, extra = {}) {
  return handler({ method: 'GET', authContext, projectId, ...extra });
}

// ---------------------------------------------------------------------------
// 1. Real fixture + happy path
// ---------------------------------------------------------------------------

test('fixture: real 67-migration temp SQLite with real project/membership/role rows, read-only handle refuses writes', (t) => {
  const path = makeFixture(t);
  assert.deepEqual(readdirSync(join(path, '..')), ['health.sqlite']);
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, MIGRATION_COUNT);
  assert.equal(db.prepare('SELECT journal_mode AS mode FROM pragma_journal_mode').get().mode, 'delete');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projects').get().n, 3);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 6);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n, 6);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_memberships').get().n, 5);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_membership_roles').get().n, 5);

  assert.equal(
    db.prepare(
      'SELECT m.status AS status, r.role AS role FROM shall_account_memberships m '
      + 'JOIN shall_account_membership_roles r ON r.membership_id = m.id WHERE m.id = ?',
    ).get('mem-noread-w447').role,
    'guest_contractor',
  );
  assert.equal(db.prepare('SELECT status AS s FROM projects WHERE id = ?').get(PROJECT_ID).s, 'active');
  assert.throws(() => db.exec("UPDATE projects SET name = 'changed' WHERE id = 'p-health-w447'"));
});

test('owner (org_owner) and observer (observer role) read 200: verified-session actor, allowlisted report, one clock call, reader after authz, bytes unchanged', async (t) => {
  const path = makeFixture(t);
  const dir = join(path, '..');
  const before = snapshotDir(dir);
  assert.deepEqual(before.files, ['health.sqlite']);
  const h = makeHarness(t, path);

  const ownerOutcome = await get(h.handler, OWNER_CONTEXT, PROJECT_ID, {
    // Request-supplied identity/timestamps/role must be ignored.
    now: '1999-01-01T00:00:00.000Z',
    evaluatedAt: '1999-01-01T00:00:00.000Z',
    actor: { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT },
    role: 'org_owner', isOwner: true, tenantId: TENANT,
  });
  assert.equal(ownerOutcome.status, 200);
  assert.equal(ownerOutcome.headers['cache-control'], 'no-store');

  const body = ownerOutcome.body;
  assert.equal(body.schema, PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.version, PROJECT_HEALTH_ROUTE_VERSION);
  assert.deepEqual(body.route, { method: PROJECT_HEALTH_ROUTE_METHOD, path: PROJECT_HEALTH_ROUTE_PATH });
  assert.equal(body.readOnly, true);
  assert.equal(body.projectId, PROJECT_ID);
  assert.deepEqual(body.actor, { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT });
  assert.equal(body.adapter.schema, PROJECT_HEALTH_ADAPTER_SCHEMA);
  assert.equal(body.adapter.version, PROJECT_HEALTH_ADAPTER_VERSION);

  assert.equal(body.report.schema, PROJECT_HEALTH_SCHEMA);
  assert.equal(body.report.kind, 'shall.project-health');
  assert.equal(body.report.version, 1);
  assert.equal(body.report.evaluatedAt, NOW_ISO);
  assert.match(body.report.digest, /^[0-9a-f]{64}$/);
  assert.equal(body.report.access.readOnly, true);
  assert.equal(body.report.access.executesActions, false);
  assert.equal(body.report.access.mutatesProject, false);
  assert.equal(body.report.access.grantsAuthorization, false);
  assert.equal(body.report.project.id, PROJECT_ID);
  assert.notEqual(body.report.status, 'healthy');
  for (const dimension of ['ci', 'dependencies', 'coverage', 'security']) {
    assert.equal(body.report.dimensions[dimension].status, 'unknown', `${dimension} must stay unknown`);
  }
  assert.ok(body.report.reasons.some((reason) => reason.code === 'ci_evidence_missing'));
  assert.ok(body.report.reasons.some((reason) => reason.code === 'security_evidence_missing'));
  assert.ok(body.report.dimensions.checks.checks.some((check) => check.id === 'prompt_run:run-w447-1'));

  assert.equal(body.provenance.schema, PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(body.provenance.version, 1);
  assert.equal(body.provenance.readOnly, true);
  for (const limitation of PROJECT_HEALTH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(limitation));
  for (const limitation of PROJECT_HEALTH_ADAPTER_LIMITATIONS) assert.ok(body.limitations.includes(limitation));
  assert.equal('input' in body, false);
  assert.equal('sources' in body, false);
  assert.equal('localPath' in body, false);
  assert.equal('limitations' in body.adapter, false);

  const observerOutcome = await get(h.handler, OBSERVER_CONTEXT);
  assert.equal(observerOutcome.status, 200);
  assert.deepEqual(observerOutcome.body.actor, {
    source: 'verified_session', userId: OBSERVER_USER, accountId: OBSERVER_ACCOUNT,
  });
  // Same persisted state + injected now -> same report digest for both readers.
  assert.equal(observerOutcome.body.report.digest, body.report.digest);
  assert.equal(observerOutcome.body.report.evaluatedAt, NOW_ISO);

  assert.equal(h.calls.authorize, 2);
  assert.equal(h.calls.now, 2);
  assert.equal(h.calls.read, 2);
  assert.deepEqual(h.events, ['authorize', 'now', 'read', 'authorize', 'now', 'read']);
  assert.equal(h.readCalls.length, 2);
  for (const call of h.readCalls) {
    assert.equal(call.projectId, PROJECT_ID);
    assert.equal(call.now, NOW_ISO);
    assert.deepEqual(call.argKeys, ['now']);
  }

  assert.deepEqual(snapshotDir(dir), before);
});

// ---------------------------------------------------------------------------
// 2. Auth context + authorization ordering / membership matrix
// ---------------------------------------------------------------------------

test('401: missing or invalid verified-session contexts reject before authorizer, clock and reader (invalid auth wins over POST/405)', async (t) => {
  const path = makeFixture(t);
  const h = makeHarness(t, path);
  const variant = (fn) => {
    const context = structuredClone(OWNER_CONTEXT);
    fn(context);
    return context;
  };
  const cases = [
    [undefined, CODES.authRequired],
    [null, CODES.authRequired],
    ['a string', CODES.authInvalid],
    [42, CODES.authInvalid],
    [{}, CODES.authInvalid],
    [variant((c) => { c.kind = 'legacy-bootstrap'; }), CODES.authInvalid],
    [variant((c) => { c.principal = null; }), CODES.authInvalid],
    [variant((c) => { c.session = null; }), CODES.authInvalid],
    [variant((c) => { c.principal.userId = ''; }), CODES.authInvalid],
    [variant((c) => { c.principal.userId = '   '; }), CODES.authInvalid],
    [variant((c) => { c.principal.accountId = ''; }), CODES.authInvalid],
    [variant((c) => { c.principal.status = 'suspended'; }), CODES.authInvalid],
    [variant((c) => { c.session.accountId = 'acct-forged-w447'; }), CODES.authInvalid],
    [variant((c) => { c.session.revokedAt = SEEDED_AT; }), CODES.authInvalid],
  ];
  for (const [context, code] of cases) {
    const outcome = await get(h.handler, context);
    assert.equal(outcome.status, 401, `context ${JSON.stringify(context)} must be 401`);
    assert.equal(outcome.body.code, code);
    assert.equal(outcome.headers['cache-control'], 'no-store');
    assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
  }
  // Auth is checked before the method: unauthenticated POST is 401, not 405.
  const unauthPost = await h.handler({ method: 'POST', authContext: null, projectId: PROJECT_ID });
  assert.equal(unauthPost.status, 401);
  assert.equal(unauthPost.body.code, CODES.authRequired);

  assert.equal(h.calls.authorize, 0);
  assert.equal(h.calls.now, 0);
  assert.equal(h.calls.read, 0);
  assert.deepEqual(h.events, []);
});

test('membership matrix: owner/observer 200, non-member/other-org/foreign/missing 404, role-without-read 403; denials never reach the reader', async (t) => {
  const path = makeFixture(t);
  const h = makeHarness(t, path);

  assert.equal((await get(h.handler, OWNER_CONTEXT)).status, 200);
  assert.equal((await get(h.handler, OBSERVER_CONTEXT)).status, 200);
  assert.equal(h.calls.authorize, 2);
  assert.equal(h.calls.read, 2);
  assert.equal(h.calls.now, 2);

  const denials = [
    ['non-member', NOMEMBER_CONTEXT, PROJECT_ID],
    ['other-org member of the same tenant', OTHER_ORG_CONTEXT, PROJECT_ID],
    ['foreign-tenant member', FOREIGN_CONTEXT, PROJECT_ID],
    ['owner asking an other-org project', OWNER_CONTEXT, OTHER_PROJECT_ID],
    ['owner asking a foreign project', OWNER_CONTEXT, FOREIGN_PROJECT_ID],
    ['owner asking a missing project', OWNER_CONTEXT, MISSING_PROJECT_ID],
  ];
  const outcomes = [];
  for (const [label, context, projectId] of denials) {
    const outcome = await get(h.handler, context, projectId);
    assert.equal(outcome.status, 404, label);
    assert.equal(outcome.body.code, CODES.notFound, label);
    assert.equal(outcome.headers['cache-control'], 'no-store', label);
    outcomes.push(outcome);
  }
  // Foreign / non-member / missing project bodies are indistinguishable.
  for (const outcome of outcomes) assert.deepEqual(outcome.body, outcomes[0].body);
  for (const outcome of outcomes) {
    const text = JSON.stringify(outcome.body);
    assert.equal(text.includes(OTHER_PROJECT_ID), false);
    assert.equal(text.includes(FOREIGN_PROJECT_ID), false);
    assert.equal(text.includes(MISSING_PROJECT_ID), false);
  }

  const noRead = await get(h.handler, NOREAD_CONTEXT);
  assert.equal(noRead.status, 403);
  assert.equal(noRead.body.code, CODES.forbidden);
  assert.equal(JSON.stringify(noRead.body).includes(OWNER_USER), false);

  // Request-supplied actor/role/owner/tenant/headers cannot elevate a non-member.
  const forged = await h.handler({
    method: 'GET', authContext: NOMEMBER_CONTEXT, projectId: PROJECT_ID,
    actor: { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT },
    principal: OWNER_CONTEXT.principal, role: 'org_owner', isOwner: true,
    ownerId: OWNER_USER, userId: OWNER_USER, accountId: OWNER_ACCOUNT, tenantId: TENANT,
    headers: { authorization: 'Bearer forged', cookie: 'shall_web_session=forged' },
  });
  assert.equal(forged.status, 404);
  assert.equal(forged.body.code, CODES.notFound);
  assert.equal(JSON.stringify(forged.body).includes(OWNER_USER), false);

  // Denials and the forged attempt must not have touched clock/reader.
  assert.equal(h.calls.authorize, 10);
  assert.equal(h.calls.read, 2);
  assert.equal(h.calls.now, 2);

  // Forged actor fields on an allowed observer call never replace the session.
  const allowed = await h.handler({
    method: 'GET', authContext: OBSERVER_CONTEXT, projectId: PROJECT_ID,
    actor: { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT },
    role: 'org_owner', isOwner: true,
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(allowed.body.actor, {
    source: 'verified_session', userId: OBSERVER_USER, accountId: OBSERVER_ACCOUNT,
  });

  // Positive control after every denial: the owner can still read its project.
  const positive = await get(h.handler, OWNER_CONTEXT);
  assert.equal(positive.status, 200);
  assert.equal(positive.body.projectId, PROJECT_ID);
  assert.equal(h.calls.authorize, 12);
  assert.equal(h.calls.read, 4);
  assert.equal(h.calls.now, 4);
});

test('revoked membership -> 404; archived workspace, archived project and suspended account -> 403; no clock or reader call', async (t) => {
  const path = makeFixture(t);
  const h = makeHarness(t, path);

  // Revoke the observer membership; the same handler instance re-reads DB rows.
  withWriter(path, (db) => db.prepare(
    "UPDATE shall_account_memberships SET status = 'revoked' WHERE id = 'mem-observer-w447'",
  ).run());
  const revoked = await get(h.handler, OBSERVER_CONTEXT);
  assert.equal(revoked.status, 404);
  assert.equal(revoked.body.code, CODES.notFound);
  assert.equal(h.calls.read, 0);
  assert.equal(h.calls.now, 0);

  // Archive the owner's workspace through the real lifecycle state key.
  withWriter(path, (db) => db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(WORKSPACE_LIFECYCLE_STATE_KEY, JSON.stringify({
    version: 1,
    defaultsByOrg: {},
    archived: { [WORKSPACE]: { archivedAt: RECENT, archivedBy: OWNER_USER } },
  }), RECENT));
  const archived = await get(h.handler, OWNER_CONTEXT);
  assert.equal(archived.status, 403);
  assert.equal(archived.body.code, CODES.forbidden);
  assert.equal(h.calls.read, 0);
  assert.equal(h.calls.now, 0);

  // Remove the lifecycle marker, then archive the project row itself.
  withWriter(path, (db) => {
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(WORKSPACE_LIFECYCLE_STATE_KEY);
    db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(PROJECT_ID);
  });
  const archivedProject = await get(h.handler, OWNER_CONTEXT);
  assert.equal(archivedProject.status, 403);
  assert.equal(archivedProject.body.code, CODES.forbidden);
  assert.equal(h.calls.read, 0);
  assert.equal(h.calls.now, 0);

  // Restore the project, suspend the owner account -> 403 (not 404).
  withWriter(path, (db) => {
    db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(PROJECT_ID);
    db.prepare("UPDATE shall_accounts SET status = 'suspended' WHERE id = ?").run(OWNER_ACCOUNT);
  });
  const suspended = await get(h.handler, OWNER_CONTEXT);
  assert.equal(suspended.status, 403);
  assert.equal(suspended.body.code, CODES.forbidden);
  assert.equal(h.calls.read, 0);
  assert.equal(h.calls.now, 0);

  // Restore the account -> positive control 200.
  withWriter(path, (db) => db.prepare(
    "UPDATE shall_accounts SET status = 'active' WHERE id = ?",
  ).run(OWNER_ACCOUNT));
  const positive = await get(h.handler, OWNER_CONTEXT);
  assert.equal(positive.status, 200);
  assert.equal(h.calls.read, 1);
  assert.equal(h.calls.now, 1);
  assert.equal(h.calls.authorize, 5);
});

// ---------------------------------------------------------------------------
// 3. Method, project id, injected clock
// ---------------------------------------------------------------------------

test('405 / 400: only GET with one clean path segment reaches authorization; methods checked before id; Allow: GET; no clock or reader call', async (t) => {
  const path = makeFixture(t);
  const h = makeHarness(t, path);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const outcome = await h.handler({ method, authContext: OWNER_CONTEXT, projectId: PROJECT_ID });
    assert.equal(outcome.status, 405, `${method} must be 405`);
    assert.equal(outcome.body.code, CODES.methodNotAllowed);
    assert.equal(outcome.headers.allow, 'GET');
    assert.equal(outcome.headers['cache-control'], 'no-store');
  }
  // Method wins over a malformed id.
  const postBadId = await h.handler({ method: 'POST', authContext: OWNER_CONTEXT, projectId: '' });
  assert.equal(postBadId.status, 405);

  const badIds = [
    undefined, null, '', ' ', ' p-health-w447', 'p-health-w447 ', 'p/health', 'p\\health',
    '../p-health-w447', '.', '..', 'x'.repeat(PROJECT_HEALTH_ROUTE_MAX_ID_LENGTH + 1),
    'p-health\u0000w447', 'p-health\nw447', 42, {},
  ];
  for (const projectId of badIds) {
    // Call directly (not via get()) so an explicit `projectId: undefined` is
    // not replaced by the helper's default parameter.
    const outcome = await h.handler({ method: 'GET', authContext: OWNER_CONTEXT, projectId });
    assert.equal(outcome.status, 400, `projectId ${JSON.stringify(projectId)} must be 400`);
    assert.equal(outcome.body.code, CODES.invalidProjectId);
    assert.equal(outcome.headers['cache-control'], 'no-store');
  }
  assert.equal(h.calls.authorize, 0);
  assert.equal(h.calls.now, 0);
  assert.equal(h.calls.read, 0);
});

test('single injected now: clock is called exactly once per authorized request and only after authz; the reader gets the canonical ISO instant and request timestamps are ignored', async (t) => {
  const path = makeFixture(t);
  let clockMs = NOW;
  const h = makeHarness(t, path, { nowImpl: () => new Date(clockMs) });

  const first = await get(h.handler, OWNER_CONTEXT, PROJECT_ID, {
    now: '1999-01-01T00:00:00.000Z',
    evaluatedAt: '1999-01-01T00:00:00.000Z',
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.report.evaluatedAt, NOW_ISO);
  assert.equal(h.calls.now, 1);
  assert.equal(h.readCalls[0].now, NOW_ISO);

  clockMs = NOW + HOUR;
  const second = await get(h.handler, OWNER_CONTEXT);
  assert.equal(second.status, 200);
  assert.equal(second.body.report.evaluatedAt, new Date(NOW + HOUR).toISOString());
  assert.equal(h.calls.now, 2);
  assert.equal(h.readCalls[1].now, new Date(NOW + HOUR).toISOString());
  assert.notEqual(second.body.report.digest, first.body.report.digest);

  // Number, ISO-with-zone and Date clocks normalize to the same ISO instant.
  for (const value of [NOW, NOW_ISO, '2026-12-23T14:00:00+04:00']) {
    const form = makeHarness(t, path, { nowImpl: () => value });
    const outcome = await get(form.handler, OWNER_CONTEXT);
    assert.equal(outcome.status, 200, `clock form ${String(value)}`);
    assert.equal(outcome.body.report.evaluatedAt, NOW_ISO);
    assert.equal(form.calls.now, 1);
    assert.equal(form.calls.read, 1);
  }
});

// ---------------------------------------------------------------------------
// 4. Reader result validation: malformed bundles, malformed digests, tampering
// ---------------------------------------------------------------------------

test('invalid reader bundles and malformed digests are rejected 500 invalid_reader_result with no partial report', async (t) => {
  const path = makeFixture(t);
  const valid = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });
  assert.equal(valid.report.digest, digestProjectHealth(valid.report));
  assert.equal(valid.report.evaluatedAt, NOW_ISO);

  const mutated = (fn) => {
    const copy = structuredClone(valid);
    fn(copy);
    return copy;
  };
  const cases = [
    ['digest too short', mutated((b) => { b.report.digest = 'a'.repeat(63); })],
    ['digest too long', mutated((b) => { b.report.digest = 'a'.repeat(65); })],
    ['digest uppercase', mutated((b) => { b.report.digest = 'A'.repeat(64); })],
    ['digest non-hex', mutated((b) => { b.report.digest = 'g'.repeat(64); })],
    ['digest padded', mutated((b) => { b.report.digest = ` ${valid.report.digest}`; })],
    ['digest missing', mutated((b) => { delete b.report.digest; })],
    ['digest non-string', mutated((b) => { b.report.digest = 123; })],
    ['evaluatedAt mismatch', mutated((b) => { b.report.evaluatedAt = new Date(NOW - 1).toISOString(); })],
    ['evaluatedAt request-style timestamp', mutated((b) => { b.report.evaluatedAt = '1999-01-01T00:00:00.000Z'; })],
    ['access.readOnly false', mutated((b) => { b.report.access.readOnly = false; })],
    ['access.executesActions true', mutated((b) => { b.report.access.executesActions = true; })],
    ['access.mutatesProject true', mutated((b) => { b.report.access.mutatesProject = true; })],
    ['access.grantsAuthorization true', mutated((b) => { b.report.access.grantsAuthorization = true; })],
    ['access missing', mutated((b) => { delete b.report.access; })],
    ['report.kind wrong', mutated((b) => { b.report.kind = 'not.project-health'; })],
    ['report.schema wrong', mutated((b) => { b.report.schema = 'shall.other.v1'; })],
    ['report.version wrong', mutated((b) => { b.report.version = 2; })],
    ['report missing', mutated((b) => { delete b.report; })],
    ['bundle.schema wrong', mutated((b) => { b.schema = 'shall.other.adapter'; })],
    ['bundle.version wrong', mutated((b) => { b.version = 2; })],
    ['bundle.readOnly false', mutated((b) => { b.readOnly = false; })],
    ['provenance.schema wrong', mutated((b) => { b.provenance.schema = 'shall.other.provenance'; })],
    ['provenance.version wrong', mutated((b) => { b.provenance.version = 2; })],
    ['provenance.readOnly false', mutated((b) => { b.provenance.readOnly = false; })],
    ['provenance missing', mutated((b) => { delete b.provenance; })],
    ['limitations empty', mutated((b) => { b.limitations = []; })],
    ['limitations blank string', mutated((b) => { b.limitations = ['   ']; })],
    ['limitations non-string entry', mutated((b) => { b.limitations = ['ok', 42]; })],
    ['limitations too long', mutated((b) => { b.limitations = ['x'.repeat(501)]; })],
    ['limitations not an array', mutated((b) => { b.limitations = 'ok'; })],
    ['bundle null', null],
    ['bundle string', 'not an object'],
    ['bundle empty object', {}],
  ];

  // Positive control: the untouched real bundle is accepted.
  const good = makeHarness(t, path, { readProjectHealth: () => valid });
  const accepted = await get(good.handler, OWNER_CONTEXT);
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.report.digest, valid.report.digest);

  for (const [name, bundle] of cases) {
    const h = makeHarness(t, path, { readProjectHealth: () => bundle });
    const outcome = await get(h.handler, OWNER_CONTEXT);
    assert.equal(outcome.status, 500, name);
    assert.equal(outcome.body.code, CODES.invalidReaderResult, name);
    assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error'], name);
    assert.equal(outcome.headers['cache-control'], 'no-store', name);
    assert.equal('report' in outcome.body, false, name);
    assert.equal(h.calls.read, 1, name);
    assert.equal(h.calls.now, 1, name);
    assert.equal(JSON.stringify(outcome.body).includes('/Users/'), false, name);
  }
});

test('FINDING F1 (fixed): a tampered report body keeping the original format-valid digest is rejected 500 invalid_reader_result', async (t) => {
  const path = makeFixture(t);
  const valid = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });
  const originalDigest = valid.report.digest;
  assert.equal(digestProjectHealth(valid.report), originalDigest);
  assert.notEqual(valid.report.status, 'healthy');

  const tampered = structuredClone(valid);
  tampered.report.status = 'healthy';
  // The digest is now stale: it does NOT match the tampered body.
  assert.notEqual(digestProjectHealth(tampered.report), tampered.report.digest);

  const h = makeHarness(t, path, { readProjectHealth: () => tampered });
  const outcome = await get(h.handler, OWNER_CONTEXT);
  // Fixed behaviour: the stale digest is detected and no report is served.
  assert.equal(outcome.status, 500);
  assert.equal(outcome.body.code, CODES.invalidReaderResult);
  assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
  assert.equal(outcome.headers['cache-control'], 'no-store');
  assert.equal('report' in outcome.body, false);
  assert.equal(h.calls.read, 1);
});

test('FINDING F2 (fixed): a reader bundle for another project is rejected 500 invalid_reader_result under this path id', async (t) => {
  const path = makeFixture(t);
  const otherBundle = assessProjectHealthFromSqlite(path, OTHER_PROJECT_ID, { now: NOW_ISO });
  assert.equal(otherBundle.report.project.id, OTHER_PROJECT_ID);
  assert.equal(otherBundle.provenance.projectId, OTHER_PROJECT_ID);

  const h = makeHarness(t, path, { readProjectHealth: () => otherBundle });
  const outcome = await get(h.handler, OWNER_CONTEXT, PROJECT_ID);
  // Fixed behaviour: path/authz said PROJECT_ID and the other-project bundle
  // is rejected even though its own digest is valid.
  assert.equal(outcome.status, 500);
  assert.equal(outcome.body.code, CODES.invalidReaderResult);
  assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
  assert.equal(outcome.headers['cache-control'], 'no-store');
  assert.equal('report' in outcome.body, false);
  assert.equal(h.calls.read, 1);

  // The real authorizer denies the owner direct access to OTHER_PROJECT_ID (404).
  const direct = makeHarness(t, path);
  const denied = await get(direct.handler, OWNER_CONTEXT, OTHER_PROJECT_ID);
  assert.equal(denied.status, 404);
  assert.equal(denied.body.code, CODES.notFound);
});

test('FINDING F3 (fixed): an out-of-range finite numeric clock yields 500 invalid_configuration', async (t) => {
  const path = makeFixture(t);
  for (const value of [8_640_000_000_000_001, 1e20]) {
    const h = makeHarness(t, path, { nowImpl: () => value });
    const outcome = await get(h.handler, OWNER_CONTEXT);
    assert.equal(outcome.status, 500);
    assert.equal(outcome.body.code, CODES.invalidConfiguration);
    assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
    assert.equal(outcome.headers['cache-control'], 'no-store');
    assert.equal(h.calls.now, 1);
    assert.equal(h.calls.authorize, 1);
    assert.equal(h.calls.read, 0);
  }
});

// ---------------------------------------------------------------------------
// 5. Content-free response + unsafe-content safety net
// ---------------------------------------------------------------------------

test('content-free 200: stored prose, repository path/URL, credentials and session display/email never appear; unsafe final content is withheld; extra bundle fields dropped', async (t) => {
  const path = makeFixture(t);
  const h = makeHarness(t, path);
  const outcome = await get(h.handler, OWNER_CONTEXT);
  assert.equal(outcome.status, 200);
  const text = JSON.stringify(outcome.body);
  for (const sentinel of [
    PROMPT_TEXT_SENTINEL, PROMPT_TITLE_SENTINEL, PROMPT_OUTPUT_SENTINEL, PROMPT_ERROR_SENTINEL,
    VERIFY_TITLE_SENTINEL, VERIFY_DETAIL_SENTINEL, PROACTIVE_SUMMARY_SENTINEL,
    LOCAL_PATH_SENTINEL, REPO_URL_SENTINEL, REPO_PASSWORD_SENTINEL, GHP_SENTINEL,
    DISPLAY_NAME_SENTINEL, EMAIL_SENTINEL,
  ]) {
    assert.equal(text.includes(sentinel), false, `response leaked ${sentinel}`);
  }
  for (const field of ['prompt_text', 'output_text', 'local_path', 'reproducible_evidence', 'evidence_json']) {
    assert.equal(text.includes(field), false, `response leaked field ${field}`);
  }
  assert.equal(text.includes('/Users/w447-private'), false);
  assert.equal(outcome.body.report.redaction.applied, true);
  assert.ok(outcome.body.report.redaction.redactedValues > 0);
  assert.equal(outcome.body.report.project.name.includes('ghp_'), false);
  assert.ok(outcome.body.report.project.name.includes('[REDACTED]'));
  assert.equal('input' in outcome.body, false);
  assert.equal('sources' in outcome.body, false);

  const valid = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });

  // Extra sibling bundle fields are not copied into the allowlisted response.
  const extra = makeHarness(t, path, {
    readProjectHealth: () => ({ ...valid, secretExtra: '/Users/w447-private/secret', input: { raw: true } }),
  });
  const extraOutcome = await get(extra.handler, OWNER_CONTEXT);
  assert.equal(extraOutcome.status, 200);
  assert.equal(JSON.stringify(extraOutcome.body).includes('secretExtra'), false);
  assert.equal(JSON.stringify(extraOutcome.body).includes('w447-private'), false);
  assert.equal('input' in extraOutcome.body, false);

  // A valid-looking bundle whose report carries an absolute path is withheld.
  const withPath = structuredClone(valid);
  withPath.report.project.name = '/Users/w447-private/leaked-repo';
  const pathHarness = makeHarness(t, path, { readProjectHealth: () => withPath });
  const pathOutcome = await get(pathHarness.handler, OWNER_CONTEXT);
  assert.equal(pathOutcome.status, 500);
  assert.equal(pathOutcome.body.code, CODES.unsafeResponse);
  assert.equal(JSON.stringify(pathOutcome.body).includes('w447-private'), false);

  // A valid-looking bundle whose report carries a credential token is withheld.
  const withSecret = structuredClone(valid);
  withSecret.report.project.name = 'project ghp_W447SyntheticSecretToken1234';
  const secretHarness = makeHarness(t, path, { readProjectHealth: () => withSecret });
  const secretOutcome = await get(secretHarness.handler, OWNER_CONTEXT);
  assert.equal(secretOutcome.status, 500);
  assert.equal(secretOutcome.body.code, CODES.unsafeResponse);
  assert.equal(JSON.stringify(secretOutcome.body).includes('W447SyntheticSecretToken1234'), false);
});

test('FINDING F4 (fixed): the unsafe-response safety net catches /workspace, D:/, ~/ and file:/ path forms', async (t) => {
  const path = makeFixture(t);
  const valid = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });
  const probes = [
    '/workspace/w447-private/leak',
    'D:/data/w447-private/leak',
    '~/private-folder/w447-private',
    'file:/w447-private/leak',
  ];
  for (const probe of probes) {
    const bundle = structuredClone(valid);
    bundle.report.project.name = probe;
    bundle.report.digest = digestProjectHealth(bundle.report);
    const h = makeHarness(t, path, { readProjectHealth: () => bundle });
    const outcome = await get(h.handler, OWNER_CONTEXT);
    // Fixed behaviour: detected by UNSAFE_PATTERNS and withheld.
    assert.equal(outcome.status, 500, probe);
    assert.equal(outcome.body.code, CODES.unsafeResponse, probe);
    assert.equal(JSON.stringify(outcome.body).includes('w447-private'), false, probe);
  }

  // Persisted variant through the real reader: a project label containing an
  // unlisted path form flows through evaluation and is echoed 200.
  withWriter(path, (db) => db.prepare('UPDATE projects SET name = ? WHERE id = ?')
    .run('/workspace/w447-private/persisted-label', PROJECT_ID));
  const real = makeHarness(t, path);
  const realOutcome = await get(real.handler, OWNER_CONTEXT);
  assert.equal(realOutcome.status, 500);
  assert.equal(realOutcome.body.code, CODES.unsafeResponse);
  assert.equal(JSON.stringify(realOutcome.body).includes('/workspace/w447-private'), false);
});

// ---------------------------------------------------------------------------
// 6. Failure mapping: 503 / 500 / 404 / 403 / 401, no raw text
// ---------------------------------------------------------------------------

test('reader failures map to fixed 503 / 404 / 500 codes without echoing raw errors, paths, SQL or ids', async (t) => {
  const path = makeFixture(t);
  const failures = [
    [new ProjectHealthAdapterError('project_health/sqlite_read_failed', 'could not read /Users/w447-private/secret.db SELECT'), 503, CODES.stateUnavailable],
    [new ProjectHealthAdapterError('project_health/sqlite_open_failed', 'unable to open /Users/w447-private/secret.db'), 503, CODES.stateUnavailable],
    [new ProjectHealthAdapterError('project_health/invalid_db', 'invalid db /Users/w447-private/secret.db'), 503, CODES.stateUnavailable],
    [new ProjectHealthAdapterError('project_health/invalid_db_path', 'invalid path /Users/w447-private/secret.db'), 503, CODES.stateUnavailable],
    [new ProjectHealthAdapterError('project_health/invalid_integration_state', 'invalid JSON at /Users/w447-private/x'), 503, CODES.stateCorrupt],
    [new ProjectHealthAdapterError('project_health/invalid_sources', 'invalid sources /Users/w447-private/x'), 503, CODES.stateCorrupt],
    [new ProjectHealthAdapterError('invalid_input', 'invalid input'), 503, CODES.stateCorrupt],
    [new ProjectHealthAdapterError('invalid_health', 'invalid health'), 503, CODES.stateCorrupt],
    [new ProjectHealthAdapterError('previous_digest_mismatch', 'previous digest mismatch'), 503, CODES.stateCorrupt],
    [new ProjectHealthAdapterError('project_health/project_not_found', 'project was not found'), 404, CODES.projectNotFound],
    [new ProjectHealthAdapterError('project_health/invalid_options', 'deliveries must be ...'), 500, CODES.invalidConfiguration],
    [Object.assign(new Error('SELECT * FROM secrets; /Users/w447-private/leak'), { code: 'missing_clock' }), 500, CODES.invalidConfiguration],
    [new Error('boom: /Users/w447-private/leak'), 500, CODES.internalError],
    [{ code: 'project_health/sqlite_read_failed', message: 'SELECT sqlite_master /Users/w447-private/leak' }, 503, CODES.stateUnavailable],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 26, message: 'file is not a database /Users/w447-private/leak' }, 503, CODES.stateCorrupt],
    [{ code: 'ERR_SQLITE_ERROR', errcode: 5, message: 'database is locked /Users/w447-private/leak' }, 503, CODES.stateUnavailable],
    [Object.assign(new Error('secret detail authz/not-found'), { code: 'authz/not-found' }), 404, CODES.notFound],
    [Object.assign(new Error('secret detail authz/forbidden'), { code: 'authz/forbidden' }), 403, CODES.forbidden],
  ];
  for (const [error, status, code] of failures) {
    const h = makeHarness(t, path, { readProjectHealth: () => { throw error; } });
    const outcome = await get(h.handler, OWNER_CONTEXT);
    assert.equal(outcome.status, status, `expected ${status} for ${String(error?.code)}`);
    assert.equal(outcome.body.code, code);
    assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
    const text = JSON.stringify(outcome.body);
    for (const needle of ['/Users/w447-private', 'w447-private', 'SELECT', 'sqlite', 'could not read', 'secret detail', 'boom']) {
      assert.equal(text.includes(needle), false, `error body leaked ${needle}`);
    }
    assert.equal(outcome.headers['cache-control'], 'no-store');
    assert.equal(h.calls.now, 1);
    assert.equal(h.calls.read, 1);
  }
});

test('invalid injected clocks -> 500 invalid_configuration with no reader call and no leaked path; raw thrown clock error is contained', async (t) => {
  const path = makeFixture(t);
  const badClocks = [
    () => 'not-a-timestamp',
    () => '2026-12-23T10:00:00',
    () => new Date(Number.NaN),
    () => null,
    () => undefined,
    () => ({}),
    () => { throw new Error('clock exploded at /Users/w447-private/clock'); },
  ];
  for (const nowImpl of badClocks) {
    const h = makeHarness(t, path, { nowImpl });
    const outcome = await get(h.handler, OWNER_CONTEXT);
    assert.equal(outcome.status, 500);
    assert.equal(outcome.body.code, CODES.invalidConfiguration);
    assert.deepEqual(Object.keys(outcome.body).sort(), ['code', 'error']);
    assert.equal(JSON.stringify(outcome.body).includes('w447-private'), false);
    assert.equal(h.calls.now, 1);
    assert.equal(h.calls.read, 0);
    assert.equal(h.calls.authorize, 1);
    assert.equal(outcome.headers['cache-control'], 'no-store');
  }
});

test('a corrupt SQLite file (real bytes) fails closed with no path/sqlite text, no reader call and no-store', async (t) => {
  const path = makeFixture(t);
  writeFileSync(path, Buffer.from('this is not a sqlite database file at all '.repeat(64), 'utf8'));

  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  let reads = 0;
  let nows = 0;
  const handler = createProjectHealthRouteHandler({
    authorizeProject: createProjectMembershipAuthorizer({ db }),
    readProjectHealth: (projectId, opts) => {
      reads += 1;
      return assessProjectHealthFromSqlite(path, projectId, opts);
    },
    now: () => { nows += 1; return new Date(NOW); },
  });
  const outcome = await get(handler, OWNER_CONTEXT);
  assert.ok([503, 500].includes(outcome.status), `corrupt DB must fail closed, got ${outcome.status}`);
  if (outcome.status === 503) {
    assert.ok([CODES.stateCorrupt, CODES.stateUnavailable].includes(outcome.body.code));
  } else {
    assert.equal(outcome.body.code, CODES.internalError);
  }
  const text = JSON.stringify(outcome.body);
  assert.equal(text.includes(path), false);
  assert.equal(text.includes('not a sqlite database'), false);
  assert.equal(text.toLowerCase().includes('sqlite'), false);
  assert.equal(reads, 0);
  assert.equal(nows, 0);
  assert.equal(outcome.headers['cache-control'], 'no-store');
});

test('throwing or malformed authorizer results fail closed before the reader; no raw error text is echoed', async (t) => {
  const path = makeFixture(t);
  const authorizers = [
    () => { throw new Error('auth db exploded at /Users/w447-private/auth.db'); },
    () => null,
    () => ({ allowed: 'true' }),
    () => ({}),
    () => [],
  ];
  for (const authorizeProject of authorizers) {
    const h = makeHarness(t, path, { authorizeProject });
    const outcome = await get(h.handler, OWNER_CONTEXT);
    assert.ok(outcome.status === 500 || outcome.status === 403, 'must fail closed');
    assert.equal(h.calls.read, 0);
    assert.equal(h.calls.now, 0);
    const text = JSON.stringify(outcome.body);
    assert.equal(text.includes('w447-private'), false);
    assert.equal(text.includes('exploded'), false);
  }
});

// ---------------------------------------------------------------------------
// 7. Hono registration (in-process only) + unwired boundary
// ---------------------------------------------------------------------------

test('registerProjectHealthRoute (in-process Hono): GET owner/observer 200, missing auth 401, POST 405 + Allow, non-member 404', async (t) => {
  const path = makeFixture(t);
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const app = new Hono();
  app.use('*', async (c, next) => {
    const who = c.req.header('x-w447-test-auth');
    c.set('authContext', who === 'owner' ? OWNER_CONTEXT
      : who === 'observer' ? OBSERVER_CONTEXT
        : who === 'nonmember' ? NOMEMBER_CONTEXT : null);
    await next();
  });
  registerProjectHealthRoute(app, {
    authorizeProject: createProjectMembershipAuthorizer({ db }),
    readProjectHealth: (projectId, { now }) => assessProjectHealthFromSqlite(path, projectId, { now }),
    now: () => new Date(NOW),
  });
  const url = `/api/v1/v7/projects/${PROJECT_ID}/health`;

  let response = await app.request(url, { headers: { 'x-w447-test-auth': 'owner' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  let body = await response.json();
  assert.equal(body.schema, PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.projectId, PROJECT_ID);
  assert.equal(body.actor.userId, OWNER_USER);
  assert.equal(body.report.evaluatedAt, NOW_ISO);

  response = await app.request(url, { headers: { 'x-w447-test-auth': 'observer' } });
  assert.equal(response.status, 200);
  body = await response.json();
  assert.equal(body.actor.userId, OBSERVER_USER);

  response = await app.request(url);
  assert.equal(response.status, 401);
  body = await response.json();
  assert.equal(body.code, CODES.authRequired);

  response = await app.request(url, { headers: { 'x-w447-test-auth': 'nonmember' } });
  assert.equal(response.status, 404);
  body = await response.json();
  assert.equal(body.code, CODES.notFound);

  response = await app.request(url, { method: 'POST', headers: { 'x-w447-test-auth': 'owner' } });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
  body = await response.json();
  assert.equal(body.code, CODES.methodNotAllowed);

  // Unknown route is still the router's 404 (only the single health path is registered).
  response = await app.request('/api/v1/v7/projects/p-health-w447', {
    headers: { 'x-w447-test-auth': 'owner' },
  });
  assert.equal(response.status, 404);
});

test('gap G1: route is not wired into app.js at the validated base (imports/registration/path absent)', () => {
  const appText = readFileSync(APP_SOURCE, 'utf8');
  assert.equal(appText.includes('projectHealthRoute'), false);
  assert.equal(appText.includes('projectHealthAdapter'), false);
  assert.equal(appText.includes('/api/v1/v7/projects/'), false);
  // The route module is real source, not a stub.
  const routeText = readFileSync(ROUTE_SOURCE, 'utf8');
  assert.ok(routeText.includes('createProjectHealthRouteHandler'));
  assert.ok(routeText.includes('createProjectMembershipAuthorizer'));
  // The adapter opens SQLite read-only.
  const adapterText = readFileSync(ADAPTER_SOURCE, 'utf8');
  assert.ok(adapterText.includes('readOnly: true'));
});

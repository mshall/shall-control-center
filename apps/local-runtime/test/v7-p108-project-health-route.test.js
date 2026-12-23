// V7.1 P1-08 / SW-431 — owner-only project health route handler tests.
//
// Auth is a fake session context in the exact shape the app's central auth
// gate stores on the request; the project/membership rows are REAL SQLite rows
// created by the real 67-migration schema in a temp file. The reader is the
// real projectHealthAdapter over that file (read-only connection). No app.js
// edit, HTTP server (beyond an in-process Hono registration test), provider or
// owner data is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { migrate } from '../../../packages/shall-store/src/migrate.js';
import { PROJECT_HEALTH_SCHEMA } from '../../../packages/shall-product/src/projectHealth.js';
import {
  PROJECT_HEALTH_ADAPTER_LIMITATIONS,
  PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA,
  PROJECT_HEALTH_ADAPTER_SCHEMA,
  PROJECT_HEALTH_ADAPTER_VERSION,
  ProjectHealthAdapterError,
  assessProjectHealthFromSqlite,
  buildProjectHealthBundle,
  loadProjectHealthSources,
} from '../src/projectHealthAdapter.js';
import {
  PROJECT_HEALTH_ROUTE_ERROR_CODES,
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

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const RECENT_DAY = new Date(NOW - 1 * DAY).toISOString();
const SEEDED_AT = '2026-12-01T00:00:00.000Z';

const TENANT = 'tenant-w431';
const FOREIGN_TENANT = 'tenant-foreign-w431';
const ORG = 'org-w431';
const OTHER_ORG = 'org-w431-other';
const FOREIGN_ORG = 'org-w431-foreign';
const WORKSPACE = 'ws-w431';
const OTHER_WORKSPACE = 'ws-w431-other';
const FOREIGN_WORKSPACE = 'ws-w431-foreign';
const PROJECT_ID = 'p-health-w431';
const OTHER_PROJECT_ID = 'p-other-w431';
const FOREIGN_PROJECT_ID = 'p-foreign-w431';

const PROMPT_BODY_SENTINEL = 'W431_PROMPT_BODY_SECRET_SENTINEL';
const PROMPT_TITLE_SENTINEL = 'W431_PROMPT_TITLE_SECRET_SENTINEL';
const PROMPT_OUTPUT_SENTINEL = 'W431_PROMPT_OUTPUT_SECRET_SENTINEL';
const PROMPT_ERROR_SENTINEL = 'W431_PROMPT_ERROR_SECRET_SENTINEL';
const VERIFY_TITLE_SENTINEL = 'W431_VERIFY_TITLE_SECRET_SENTINEL';
const VERIFY_DETAIL_SENTINEL = 'W431_VERIFY_DETAIL_SECRET_SENTINEL';
const PROACTIVE_SUMMARY_SENTINEL = 'W431_PROACTIVE_SUMMARY_SECRET_SENTINEL';
const LOCAL_PATH_SENTINEL = '/Users/w431-private/secret-repo';
const REPO_PASSWORD_SENTINEL = 'W431RepoPassword98765';
const REPO_URL_SENTINEL = `https://w431user:${REPO_PASSWORD_SENTINEL}@example.invalid/acme/health.git`;
const GHP_SENTINEL = 'ghp_W431SyntheticSecretToken1234';

const OWNER_USER = 'user-owner-w431';
const OWNER_ACCOUNT = 'acct-owner-w431';
const MEMBER_USER = 'user-member-w431';
const MEMBER_ACCOUNT = 'acct-member-w431';
const NOROLE_USER = 'user-norole-w431';
const NOROLE_ACCOUNT = 'acct-norole-w431';
const NOMEMBER_USER = 'user-nomember-w431';
const NOMEMBER_ACCOUNT = 'acct-nomember-w431';
const OTHER_ORG_USER = 'user-otherorg-w431';
const OTHER_ORG_ACCOUNT = 'acct-otherorg-w431';
const FOREIGN_USER = 'user-foreign-w431';
const FOREIGN_ACCOUNT = 'acct-foreign-w431';
const LEGACY_USER = 'user-legacy-w431';

function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeDeep(child);
  }
  return value;
}

function sessionContext(accountId, userId, tenantId = TENANT) {
  return freezeDeep({
    kind: 'session',
    principal: {
      accountId,
      userId,
      tenantId,
      displayName: 'W431 Private Display Name',
      email: 'w431-private-owner@example.invalid',
      platformRole: 'owner',
      status: 'active',
      roles: ['org_owner'],
      isOwner: true,
    },
    session: {
      id: `session-${accountId}`,
      accountId,
      revokedAt: null,
    },
  });
}

const OWNER_CONTEXT = sessionContext(OWNER_ACCOUNT, OWNER_USER);
const MEMBER_CONTEXT = sessionContext(MEMBER_ACCOUNT, MEMBER_USER);
const NOROLE_CONTEXT = sessionContext(NOROLE_ACCOUNT, NOROLE_USER);
const NOMEMBER_CONTEXT = sessionContext(NOMEMBER_ACCOUNT, NOMEMBER_USER);
const OTHER_ORG_CONTEXT = sessionContext(OTHER_ORG_ACCOUNT, OTHER_ORG_USER);
const FOREIGN_CONTEXT = sessionContext(FOREIGN_ACCOUNT, FOREIGN_USER, FOREIGN_TENANT);
const LEGACY_CONTEXT = sessionContext('acct-missing-legacy-w431', LEGACY_USER);

const SHA = (value) => createHash('sha256').update(value).digest('hex');
const SHA_FILE = (path) => SHA(readFileSync(path));

function tempDbPath(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w431-project-health-route-'));
  const path = join(dir, 'health.db');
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
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)').run(TENANT, TENANT, 'W431 Tenant');
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?, ?, ?)')
    .run(FOREIGN_TENANT, FOREIGN_TENANT, 'W431 Foreign Tenant');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run(ORG, TENANT, 'W431 Org');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)')
    .run(OTHER_ORG, TENANT, 'W431 Other Org');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)')
    .run(FOREIGN_ORG, FOREIGN_TENANT, 'W431 Foreign Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run(WORKSPACE, ORG, 'W431 Workspace');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)')
    .run(OTHER_WORKSPACE, OTHER_ORG, 'W431 Other Workspace');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)')
    .run(FOREIGN_WORKSPACE, FOREIGN_ORG, 'W431 Foreign Workspace');

  addUser(db, OWNER_USER, TENANT, 'org_owner', 'W431 Owner');
  addUser(db, MEMBER_USER, TENANT, 'observer', 'W431 Member');
  addUser(db, NOROLE_USER, TENANT, 'engineer', 'W431 No Read Role');
  addUser(db, NOMEMBER_USER, TENANT, 'observer', 'W431 Non Member');
  addUser(db, OTHER_ORG_USER, TENANT, 'org_owner', 'W431 Other Org Owner');
  addUser(db, FOREIGN_USER, FOREIGN_TENANT, 'org_owner', 'W431 Foreign Owner');
  addUser(db, LEGACY_USER, TENANT, 'org_owner', 'W431 Legacy Owner');

  // Legacy org_members rows (used only by the no-account legacy fallback).
  for (const [userId, orgId, role] of [
    [OWNER_USER, ORG, 'org_owner'],
    [LEGACY_USER, ORG, 'org_owner'],
    [FOREIGN_USER, FOREIGN_ORG, 'org_owner'],
  ]) {
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?, ?, ?)').run(orgId, userId, role);
  }

  addAccount(db, OWNER_ACCOUNT, OWNER_USER);
  addAccount(db, MEMBER_ACCOUNT, MEMBER_USER);
  addAccount(db, NOROLE_ACCOUNT, NOROLE_USER);
  addAccount(db, NOMEMBER_ACCOUNT, NOMEMBER_USER);
  addAccount(db, OTHER_ORG_ACCOUNT, OTHER_ORG_USER);
  addAccount(db, FOREIGN_ACCOUNT, FOREIGN_USER);

  addMembership(db, 'mem-owner-w431', OWNER_ACCOUNT, ORG, 'org_owner');
  addMembership(db, 'mem-member-w431', MEMBER_ACCOUNT, ORG, 'observer');
  addMembership(db, 'mem-norole-w431', NOROLE_ACCOUNT, ORG, 'guest_contractor');
  addMembership(db, 'mem-otherog-w431', OTHER_ORG_ACCOUNT, OTHER_ORG, 'org_owner');
  addMembership(db, 'mem-foreign-w431', FOREIGN_ACCOUNT, FOREIGN_ORG, 'org_owner');

  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(PROJECT_ID, WORKSPACE, `Health Project ${GHP_SENTINEL}`, 'existing');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(OTHER_PROJECT_ID, OTHER_WORKSPACE, 'Other Project', 'existing');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind) VALUES (?, ?, ?, ?)')
    .run(FOREIGN_PROJECT_ID, FOREIGN_WORKSPACE, 'Foreign Project', 'existing');

  db.prepare(
    'INSERT INTO repositories (id, project_id, provider, owner, name, url, default_branch, local_path) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('repo-w431', PROJECT_ID, 'github', 'acme', 'health-app', REPO_URL_SENTINEL, 'main', LOCAL_PATH_SENTINEL);

  db.prepare(
    'INSERT INTO prompt_runs (id, project_id, prompt_text, status, title, output_text, error, created_at, started_at, completed_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'run-w431-1', PROJECT_ID, PROMPT_BODY_SENTINEL, 'completed', PROMPT_TITLE_SENTINEL,
    PROMPT_OUTPUT_SENTINEL, PROMPT_ERROR_SENTINEL, RECENT_DAY, RECENT_DAY, RECENT, RECENT,
  );

  db.prepare(
    'INSERT INTO verification_runs (id, project_id, prompt_id, title, status, reviewer, created_at, completed_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run('vr-w431-1', PROJECT_ID, null, VERIFY_TITLE_SENTINEL, 'open', 'Independent Reviewer', RECENT_DAY, null, RECENT);
  db.prepare(
    'INSERT INTO verification_findings (id, run_id, severity, title, detail, reproducible_evidence, status, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'vf-w431-1', 'vr-w431-1', 'high', VERIFY_TITLE_SENTINEL, VERIFY_DETAIL_SENTINEL,
    VERIFY_DETAIL_SENTINEL, 'open', RECENT, RECENT,
  );

  db.prepare(
    'INSERT INTO proactive_findings (id, fingerprint, project_id, category, severity, title, summary, evidence_json, confidence, status, owner, first_detected_at, created_at, updated_at) '
    + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(
    'pf-w431-1', 'fp-w431-1', PROJECT_ID, 'risk', 'high', PROACTIVE_SUMMARY_SENTINEL,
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

function readOnlyDb(t, path) {
  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  return db;
}

/** The app.js wiring shape: DB-membership authorizer + read-only SQLite adapter. */
function makeHandler(t, path, options = {}) {
  const db = readOnlyDb(t, path);
  const calls = { authorize: 0, read: 0, now: 0 };
  const deps = {
    authorizeProject: options.authorizeProject ?? ((ctx, projectId) => {
      calls.authorize += 1;
      return createProjectMembershipAuthorizer({ db })(ctx, projectId);
    }),
    readProjectHealth: options.readProjectHealth ?? ((projectId, opts) => {
      calls.read += 1;
      return assessProjectHealthFromSqlite(path, projectId, opts);
    }),
    now: options.now ?? (() => { calls.now += 1; return new Date(NOW); }),
  };
  const handler = createProjectHealthRouteHandler(deps);
  return { handler, calls, db };
}

function get(handler, context, projectId = PROJECT_ID, extra = {}) {
  return handler({ method: 'GET', authContext: context, projectId, ...extra });
}

function assertUnsafeTextAbsent(text) {
  assert.equal(text.includes('/Users/w431-private'), false);
  assert.equal(text.includes(LOCAL_PATH_SENTINEL), false);
  assert.equal(text.includes(REPO_PASSWORD_SENTINEL), false);
  assert.equal(text.includes(GHP_SENTINEL), false);
}

// ---------------------------------------------------------------------------
// 1. Happy path: active org membership + read role + read-only adapter
// ---------------------------------------------------------------------------

test('route exports, owner GET succeeds with an allowlisted content-free report and read-only provenance', async (t) => {
  assert.equal(PROJECT_HEALTH_ROUTE_PATH, '/api/v1/v7/projects/:projectId/health');
  assert.equal(PROJECT_HEALTH_ROUTE_METHOD, 'GET');
  assert.equal(PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA, 'shall.projectHealthRoute.response.v1');
  assert.equal(PROJECT_HEALTH_ROUTE_VERSION, 1);
  assert.ok(Array.isArray(PROJECT_HEALTH_ROUTE_LIMITATIONS) && PROJECT_HEALTH_ROUTE_LIMITATIONS.length > 0);
  assert.ok(Array.isArray(PROJECT_HEALTH_ADAPTER_LIMITATIONS) && PROJECT_HEALTH_ADAPTER_LIMITATIONS.length > 0);

  const path = makeFixture(t);
  const before = SHA_FILE(path);
  const { handler, calls } = makeHandler(t, path);

  const outcome = await get(handler, OWNER_CONTEXT);
  assert.equal(outcome.status, 200);
  assert.equal(outcome.headers['cache-control'], 'no-store');
  assert.equal(calls.authorize, 1);
  assert.equal(calls.read, 1);
  assert.equal(calls.now, 1);

  const body = outcome.body;
  assert.equal(body.schema, PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.version, 1);
  assert.deepEqual(body.route, { method: 'GET', path: PROJECT_HEALTH_ROUTE_PATH });
  assert.equal(body.readOnly, true);
  assert.deepEqual(body.actor, { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT });
  assert.equal(body.projectId, PROJECT_ID);
  assert.equal(body.adapter.schema, PROJECT_HEALTH_ADAPTER_SCHEMA);
  assert.equal(body.adapter.version, PROJECT_HEALTH_ADAPTER_VERSION);

  assert.equal(body.report.schema, PROJECT_HEALTH_SCHEMA);
  assert.equal(body.report.kind, 'shall.project-health');
  assert.equal(body.report.evaluatedAt, NOW_ISO);
  assert.match(body.report.digest, /^[0-9a-f]{64}$/);
  assert.equal(body.report.access.readOnly, true);
  assert.equal(body.report.access.executesActions, false);
  assert.equal(body.report.access.mutatesProject, false);
  assert.equal(body.report.access.grantsAuthorization, false);
  assert.notEqual(body.report.status, 'healthy');
  // CI / dependencies / coverage / security are not persisted -> unknown, never passed.
  for (const dim of ['ci', 'dependencies', 'coverage', 'security']) {
    assert.equal(body.report.dimensions[dim].status, 'unknown', `${dim} must stay unknown`);
  }
  assert.ok(body.report.reasons.some((reason) => reason.code === 'ci_evidence_missing'));
  assert.ok(body.report.reasons.some((reason) => reason.code === 'security_evidence_missing'));

  assert.equal(body.provenance.schema, PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA);
  assert.equal(body.provenance.version, 1);
  assert.equal(body.provenance.readOnly, true);
  for (const limitation of PROJECT_HEALTH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(limitation));
  for (const limitation of PROJECT_HEALTH_ADAPTER_LIMITATIONS) assert.ok(body.limitations.includes(limitation));

  // No raw adapter inputs/sources or derived internals are present.
  assert.equal('input' in body, false);
  assert.equal('sources' in body, false);
  assert.equal('promptRuns' in body, false);
  assert.equal('verificationFindings' in body, false);
  assert.equal('localPath' in body, false);
  assert.equal('limitations' in body.adapter, false);

  // Nothing was written (file content unchanged after the read-only route call).
  assert.equal(SHA_FILE(path), before);
});

test('a non-owner organization member with a read-granting role (observer) can read; legacy org_members fallback also reads', async (t) => {
  const path = makeFixture(t);
  const { handler } = makeHandler(t, path);

  const member = await get(handler, MEMBER_CONTEXT, PROJECT_ID, {
    actor: { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT },
    userId: OWNER_USER, accountId: OWNER_ACCOUNT, role: 'org_owner', isOwner: true,
  });
  assert.equal(member.status, 200);
  // Request-supplied actor fields never replace the server-derived session actor.
  assert.equal(member.body.actor.accountId, MEMBER_ACCOUNT);
  assert.equal(member.body.actor.userId, MEMBER_USER);

  const legacy = await get(handler, LEGACY_CONTEXT);
  assert.equal(legacy.status, 200);
  assert.equal(legacy.body.actor.userId, LEGACY_USER);
});

// ---------------------------------------------------------------------------
// 2. Server-derived auth + DB membership denial semantics
// ---------------------------------------------------------------------------

test('auth context failures are 401 and never authorize or read', async (t) => {
  const path = makeFixture(t);
  let authorizeCalls = 0;
  let readCalls = 0;
  const { handler } = makeHandler(t, path, {
    authorizeProject: () => { authorizeCalls += 1; return { allowed: true }; },
    readProjectHealth: () => { readCalls += 1; return null; },
  });

  const cases = [
    [undefined, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired],
    [null, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired],
    [{ ...OWNER_CONTEXT, kind: 'legacy-bootstrap' }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
    [{ ...OWNER_CONTEXT, principal: { ...OWNER_CONTEXT.principal, accountId: '' } }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
    [{ ...OWNER_CONTEXT, principal: { ...OWNER_CONTEXT.principal, userId: '' } }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
    [{ ...OWNER_CONTEXT, principal: { ...OWNER_CONTEXT.principal, status: 'suspended' } }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
    [{ ...OWNER_CONTEXT, session: { ...OWNER_CONTEXT.session, accountId: 'acct-other' } }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
    [{ ...OWNER_CONTEXT, session: { ...OWNER_CONTEXT.session, revokedAt: SEEDED_AT } }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
    [{ ...OWNER_CONTEXT, session: null }, PROJECT_HEALTH_ROUTE_ERROR_CODES.authInvalid],
  ];
  for (const [context, code] of cases) {
    const outcome = await handler({ method: 'GET', authContext: context, projectId: PROJECT_ID });
    assert.equal(outcome.status, 401, `context ${String(code)} must be 401`);
    assert.equal(outcome.body.code, code);
    assert.equal(outcome.headers['cache-control'], 'no-store');
  }
  assert.equal(authorizeCalls, 0);
  assert.equal(readCalls, 0);
});

test('DB membership authorization: no membership 404, role without read 403, other org/tenant 404, missing 404', async (t) => {
  const path = makeFixture(t);
  const { handler, calls } = makeHandler(t, path);

  const noRead = await get(handler, NOROLE_CONTEXT);
  assert.equal(noRead.status, 403);
  assert.equal(noRead.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.forbidden);
  assert.equal(calls.read, 0);
  assert.equal('message' in noRead.body, false);

  for (const context of [NOMEMBER_CONTEXT, OTHER_ORG_CONTEXT, FOREIGN_CONTEXT]) {
    const denied = await get(handler, context);
    assert.equal(denied.status, 404, `${context.principal.userId} must not learn the project exists`);
    assert.equal(denied.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
  }
  // Server-derived only: request-supplied actor/role/owner/tenant fields cannot
  // elevate a non-member above its DB membership.
  const forged = await handler({
    method: 'GET', authContext: NOMEMBER_CONTEXT, projectId: PROJECT_ID,
    actor: { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT },
    principal: OWNER_CONTEXT.principal, role: 'org_owner', isOwner: true,
    ownerId: OWNER_USER, accountId: OWNER_ACCOUNT, userId: OWNER_USER, tenantId: TENANT,
    headers: { authorization: 'Bearer forged', cookie: 'shall_web_session=forged' },
  });
  assert.equal(forged.status, 404);
  assert.equal(forged.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
  assert.equal(JSON.stringify(forged.body).includes(OWNER_USER), false);
  assert.equal(calls.read, 0);

  // Foreign project via an otherwise authorized owner: 404 indistinguishable
  // from a project id that does not exist at all.
  const foreign = await get(handler, OWNER_CONTEXT, FOREIGN_PROJECT_ID);
  const missing = await get(handler, OWNER_CONTEXT, 'p-does-not-exist-w431');
  assert.equal(foreign.status, 404);
  assert.equal(missing.status, 404);
  assert.deepEqual(foreign.body, missing.body);
  assert.equal(JSON.stringify(foreign.body).includes(FOREIGN_PROJECT_ID), false);
  assert.equal(calls.read, 0);

  // Other org's project in the same tenant must also be undiscoverable.
  const otherOrg = await get(handler, OWNER_CONTEXT, OTHER_PROJECT_ID);
  assert.equal(otherOrg.status, 404);
  assert.equal(calls.read, 0);

  // Positive control after all denials: the owner can still read its project.
  const owner = await get(handler, OWNER_CONTEXT);
  assert.equal(owner.status, 200);
  assert.equal(calls.read, 1);
  assert.equal(owner.body.report.project.id, PROJECT_ID);
});

test('revoked membership and archived workspace/project fail closed', async (t) => {
  const path = makeFixture(t);
  const db = new DatabaseSync(path);
  try {
    // Revoke the observer membership: no active membership -> 404 not found.
    db.prepare("UPDATE shall_account_memberships SET status = 'revoked' WHERE id = 'mem-member-w431'").run();
  } finally {
    db.close();
  }
  const { handler, calls } = makeHandler(t, path);

  const revoked = await get(handler, MEMBER_CONTEXT);
  assert.equal(revoked.status, 404);
  assert.equal(revoked.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.notFound);
  assert.equal(calls.read, 0);

  // Then archive the owner's workspace via the real lifecycle state key.
  const writer = new DatabaseSync(path);
  try {
    writer.prepare(
      'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
    ).run('workspace_lifecycle_v1', JSON.stringify({
      version: 1,
      defaultsByOrg: {},
      archived: { [WORKSPACE]: { archivedAt: RECENT, archivedBy: OWNER_USER } },
    }), RECENT);
  } finally {
    writer.close();
  }

  const archived = await get(handler, OWNER_CONTEXT);
  assert.equal(archived.status, 403);
  assert.equal(archived.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.forbidden);
  assert.equal(calls.read, 0);
});

// ---------------------------------------------------------------------------
// 3. GET only, injected clock, reader contract
// ---------------------------------------------------------------------------

test('GET only: other methods are 405 with Allow: GET; malformed project ids are 400 before any read', async (t) => {
  const path = makeFixture(t);
  const { handler, calls } = makeHandler(t, path);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']) {
    const outcome = await handler({ method, authContext: OWNER_CONTEXT, projectId: PROJECT_ID });
    assert.equal(outcome.status, 405, `${method} must be 405`);
    assert.equal(outcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.methodNotAllowed);
    assert.equal(outcome.headers.allow, 'GET');
  }
  assert.equal(calls.authorize, 0);
  assert.equal(calls.read, 0);

  const badIds = [
    undefined, null, '', ' ', ' p-health-w431', 'p-health-w431 ', 'p/health', 'p\\health',
    '../p-health-w431', 'x'.repeat(PROJECT_HEALTH_ROUTE_MAX_ID_LENGTH + 1), 'p-health\u0000w431',
    'p-health\nw431', 42, {},
  ];
  for (const projectId of badIds) {
    const outcome = await handler({ method: 'GET', authContext: OWNER_CONTEXT, projectId });
    assert.equal(outcome.status, 400, `projectId ${JSON.stringify(projectId)} must be 400`);
    assert.equal(outcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidProjectId);
  }
  assert.equal(calls.authorize, 0);
  assert.equal(calls.read, 0);
});

test('the injected now() is authoritative: request timestamps are ignored and report.evaluatedAt must match', async (t) => {
  const path = makeFixture(t);
  let clock = NOW;
  const { handler, calls } = makeHandler(t, path, { now: () => { calls.now += 1; return new Date(clock); } });

  const first = await handler({
    method: 'GET', authContext: OWNER_CONTEXT, projectId: PROJECT_ID,
    now: '1999-01-01T00:00:00.000Z', evaluatedAt: '1999-01-01T00:00:00.000Z',
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.report.evaluatedAt, NOW_ISO);
  assert.equal(calls.now, 1);

  clock = NOW + HOUR;
  const second = await get(handler, OWNER_CONTEXT);
  assert.equal(second.status, 200);
  assert.equal(second.body.report.evaluatedAt, new Date(NOW + HOUR).toISOString());
  assert.equal(calls.now, 2);

  // Invalid / throwing injected clocks fail closed with a fixed configuration error.
  for (const badNow of [() => 'not-a-timestamp', () => new Date(NaN), () => { throw new Error('/Users/w431-secret/clock'); }, () => null]) {
    const { handler: bad } = makeHandler(t, path, { now: badNow });
    const outcome = await get(bad, OWNER_CONTEXT);
    assert.equal(outcome.status, 500);
    assert.equal(outcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration);
    assert.equal(JSON.stringify(outcome.body).includes('/Users/'), false);
  }
});

test('reader bundles are validated: non-readOnly, wrong schema and mismatched evaluatedAt are 500 invalid_reader_result', async (t) => {
  const path = makeFixture(t);
  const valid = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });

  const mutated = (fn) => {
    const copy = structuredClone(valid);
    fn(copy);
    return copy;
  };
  const badBundles = [
    mutated((b) => { b.readOnly = false; }),
    mutated((b) => { b.schema = 'not.the.adapter'; }),
    mutated((b) => { b.version = 999; }),
    mutated((b) => { b.report.access.readOnly = false; }),
    mutated((b) => { b.report.evaluatedAt = new Date(NOW - DAY).toISOString(); }),
    mutated((b) => { b.report.schema = 'shall.other.v1'; }),
    mutated((b) => { b.provenance.schema = 'shall.other'; }),
    mutated((b) => { b.limitations = []; }),
    mutated((b) => { b.limitations = ['ok', 42]; }),
    null, 'not an object', { schema: PROJECT_HEALTH_ADAPTER_SCHEMA },
  ];
  for (const bundle of badBundles) {
    const { handler } = makeHandler(t, path, { readProjectHealth: () => bundle });
    const outcome = await get(handler, OWNER_CONTEXT);
    assert.equal(outcome.status, 500, `bundle ${JSON.stringify(bundle)?.slice(0, 80)} must be rejected`);
    assert.equal(outcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidReaderResult);
  }
});

test('reader failures fail closed with fixed messages and never echo raw errors, paths or SQL', async (t) => {
  const path = makeFixture(t);
  const failures = [
    [new ProjectHealthAdapterError('project_health/sqlite_read_failed', 'could not read project: /Users/w431-private/secret.db'), 503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable],
    [new ProjectHealthAdapterError('project_health/sqlite_open_failed', 'unable to open: /Users/w431-private/secret.db'), 503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable],
    [new ProjectHealthAdapterError('project_health/invalid_integration_state', 'invalid JSON at /Users/w431-private/x'), 503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt],
    [new ProjectHealthAdapterError('project_health/project_not_found', 'project was not found'), 404, PROJECT_HEALTH_ROUTE_ERROR_CODES.projectNotFound],
    [new ProjectHealthAdapterError('project_health/invalid_options', 'deliveries must be ...'), 500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration],
    [Object.assign(new Error('SELECT * FROM secrets; /Users/w431-private/leak'), { code: 'missing_clock' }), 500, PROJECT_HEALTH_ROUTE_ERROR_CODES.invalidConfiguration],
    [new Error('boom: /Users/w431-private/leak'), 500, PROJECT_HEALTH_ROUTE_ERROR_CODES.internalError],
    [{ code: 'project_health/sqlite_read_failed', message: 'SELECT sqlite_master /Users/w431-private/leak' }, 503, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable],
  ];
  for (const [error, status, code] of failures) {
    const { handler } = makeHandler(t, path, { readProjectHealth: () => { throw error; } });
    const outcome = await get(handler, OWNER_CONTEXT);
    assert.equal(outcome.status, status);
    assert.equal(outcome.body.code, code);
    const text = JSON.stringify(outcome.body);
    assert.equal(text.includes('/Users/w431-private'), false);
    assert.equal(text.includes('sqlite_master'), false);
    assert.equal(text.includes('SELECT'), false);
    assert.equal(text.includes('could not read project'), false);
    assert.equal(outcome.headers['cache-control'], 'no-store');
  }
});

// ---------------------------------------------------------------------------
// 4. Content-free response and final safety net
// ---------------------------------------------------------------------------

test('content-free: stored prompt/verification/proactive content, repository path/URL and secrets never reach the response', async (t) => {
  const path = makeFixture(t);
  const { handler } = makeHandler(t, path);

  const outcome = await get(handler, OWNER_CONTEXT);
  assert.equal(outcome.status, 200);
  const text = JSON.stringify(outcome.body);
  for (const sentinel of [
    PROMPT_BODY_SENTINEL, PROMPT_TITLE_SENTINEL, PROMPT_OUTPUT_SENTINEL, PROMPT_ERROR_SENTINEL,
    VERIFY_TITLE_SENTINEL, VERIFY_DETAIL_SENTINEL, PROACTIVE_SUMMARY_SENTINEL,
    LOCAL_PATH_SENTINEL, REPO_URL_SENTINEL, REPO_PASSWORD_SENTINEL, GHP_SENTINEL,
  ]) {
    assert.equal(text.includes(sentinel), false, `response leaked ${sentinel}`);
  }
  assertUnsafeTextAbsent(text);
  assert.equal(text.includes('prompt_text'), false);
  assert.equal(text.includes('output_text'), false);
  assert.equal(text.includes('local_path'), false);
  assert.equal(text.includes('reproducible_evidence'), false);
  assert.equal(text.includes('evidence_json'), false);

  // The evaluator redacted the credential-shaped project name.
  assert.equal(outcome.body.report.redaction.applied, true);
  assert.ok(outcome.body.report.redaction.redactedValues > 0);
  assert.equal(outcome.body.report.project.name.includes('ghp_'), false);
  assert.ok(outcome.body.report.project.name.includes('[REDACTED]'));

  // The report still exposes the safe health evidence (ids + statuses only).
  assert.ok(outcome.body.report.reasons.some((reason) => reason.code === 'high_risk_open'));
  assert.ok(outcome.body.report.reasons.some((reason) => reason.code === 'risk_owner_missing'));
  assert.ok(outcome.body.report.dimensions.checks.checks.some((check) => check.id === 'prompt_run:run-w431-1'));
  assert.ok(outcome.body.provenance.observed.promptRuns.rows === 1);
});

test('extra bundle fields and reader-provided limitations are not echoed unvalidated; unsafe final content is withheld', async (t) => {
  const path = makeFixture(t);
  const valid = assessProjectHealthFromSqlite(path, PROJECT_ID, { now: NOW_ISO });

  // Extra sibling bundle fields are dropped: only the allowlisted response is built.
  const { handler: extra } = makeHandler(t, path, {
    readProjectHealth: () => ({ ...valid, secretExtra: '/Users/w431-private/secret', input: { raw: true } }),
  });
  const extraOutcome = await get(extra, OWNER_CONTEXT);
  assert.equal(extraOutcome.status, 200);
  assert.equal(JSON.stringify(extraOutcome.body).includes('secretExtra'), false);
  assert.equal(JSON.stringify(extraOutcome.body).includes('w431-private'), false);
  assert.equal('input' in extraOutcome.body, false);

  // A valid-looking bundle whose report carries an absolute path fails closed.
  const withPath = structuredClone(valid);
  withPath.report.project.name = '/Users/w431-private/leaked-repo';
  const { handler: pathHandler } = makeHandler(t, path, { readProjectHealth: () => withPath });
  const pathOutcome = await get(pathHandler, OWNER_CONTEXT);
  assert.equal(pathOutcome.status, 500);
  assert.equal(pathOutcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.unsafeResponse);
  assert.equal(JSON.stringify(pathOutcome.body).includes('w431-private'), false);

  // A valid-looking bundle whose report carries a credential token fails closed.
  const withSecret = structuredClone(valid);
  withSecret.report.project.name = 'project ghp_W431SyntheticSecretToken1234';
  const { handler: secretHandler } = makeHandler(t, path, { readProjectHealth: () => withSecret });
  const secretOutcome = await get(secretHandler, OWNER_CONTEXT);
  assert.equal(secretOutcome.status, 500);
  assert.equal(secretOutcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.unsafeResponse);
  assert.equal(JSON.stringify(secretOutcome.body).includes('W431SyntheticSecretToken1234'), false);
});

// ---------------------------------------------------------------------------
// 5. Corrupt database + fail-closed exceptions
// ---------------------------------------------------------------------------

test('a corrupt SQLite file fails closed with a fixed 503 and no paths/messages', async (t) => {
  const path = makeFixture(t);
  // Replace the database bytes with garbage after the membership seed exists.
  writeFileSync(path, Buffer.from('this is not a sqlite database file at all '.repeat(64), 'utf8'));

  const db = new DatabaseSync(path, { readOnly: true });
  t.after(() => { try { db.close(); } catch { /* already closed */ } });
  const authorizeProject = createProjectMembershipAuthorizer({ db });
  const handler = createProjectHealthRouteHandler({
    authorizeProject,
    readProjectHealth: (projectId, { now }) => assessProjectHealthFromSqlite(path, projectId, { now }),
    now: () => new Date(NOW),
  });

  const outcome = await get(handler, OWNER_CONTEXT);
  assert.ok([503, 500].includes(outcome.status), `corrupt DB must fail closed, got ${outcome.status}`);
  if (outcome.status === 503) {
    assert.ok([PROJECT_HEALTH_ROUTE_ERROR_CODES.stateCorrupt, PROJECT_HEALTH_ROUTE_ERROR_CODES.stateUnavailable]
      .includes(outcome.body.code));
  } else {
    assert.equal(outcome.body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.internalError);
  }
  const text = JSON.stringify(outcome.body);
  assert.equal(text.includes(path), false);
  assert.equal(text.includes('not a sqlite database'), false);
  assert.equal(text.includes('sqlite'), false);
  assert.equal(outcome.headers['cache-control'], 'no-store');
});

test('throwing or malformed authorization results fail closed before any read; no raw error text is echoed', async (t) => {
  const path = makeFixture(t);
  const throwers = [
    () => { throw new Error('auth db exploded at /Users/w431-private/auth.db'); },
    () => null,
    () => ({ allowed: 'true' }),
    () => ({}),
  ];
  for (const authorizeProject of throwers) {
    let reads = 0;
    const { handler } = makeHandler(t, path, {
      authorizeProject,
      readProjectHealth: () => { reads += 1; return null; },
    });
    const outcome = await get(handler, OWNER_CONTEXT);
    assert.ok(outcome.status === 500 || outcome.status === 403, 'must fail closed');
    assert.equal(reads, 0);
    const text = JSON.stringify(outcome.body);
    assert.equal(text.includes('w431-private'), false);
    assert.equal(text.includes('exploded'), false);
  }

  // A thrown PrincipalAuthorization-style error maps to fixed 403/404 codes.
  for (const [code, status] of [['authz/not-found', 404], ['authz/forbidden', 403]]) {
    const { handler } = makeHandler(t, path, {
      authorizeProject: () => { throw Object.assign(new Error(`secret detail ${code}`), { code, status }); },
    });
    const outcome = await get(handler, OWNER_CONTEXT);
    assert.equal(outcome.status, status);
    assert.equal(JSON.stringify(outcome.body).includes('secret detail'), false);
  }
});

// ---------------------------------------------------------------------------
// 6. Thin Hono registration (in-process; no server, no app.js)
// ---------------------------------------------------------------------------

test('registerProjectHealthRoute mounts the GET handler and passes the decoded path param + server auth context', async (t) => {
  const path = makeFixture(t);
  const db = readOnlyDb(t, path);
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('authContext', c.req.header('x-w431-test-auth') === 'owner' ? OWNER_CONTEXT : null);
    await next();
  });
  registerProjectHealthRoute(app, {
    authorizeProject: createProjectMembershipAuthorizer({ db }),
    readProjectHealth: (projectId, { now }) => assessProjectHealthFromSqlite(path, projectId, { now }),
    now: () => new Date(NOW),
  });
  const url = `/api/v1/v7/projects/${PROJECT_ID}/health`;

  let response = await app.request(url, { headers: { 'x-w431-test-auth': 'owner' } });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  let body = await response.json();
  assert.equal(body.schema, PROJECT_HEALTH_ROUTE_RESPONSE_SCHEMA);
  assert.equal(body.projectId, PROJECT_ID);
  assert.equal(body.actor.userId, OWNER_USER);
  assert.equal(body.report.evaluatedAt, NOW_ISO);

  response = await app.request(url);
  assert.equal(response.status, 401);
  body = await response.json();
  assert.equal(body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.authRequired);

  response = await app.request(url, { method: 'POST', headers: { 'x-w431-test-auth': 'owner' } });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
  body = await response.json();
  assert.equal(body.code, PROJECT_HEALTH_ROUTE_ERROR_CODES.methodNotAllowed);

  response = await app.request(`/api/v1/v7/projects/${OTHER_PROJECT_ID}/health`, {
    headers: { 'x-w431-test-auth': 'owner' },
  });
  assert.equal(response.status, 404);

  // Unknown route is still the router's 404 (this module registers only the
  // single health path).
  response = await app.request('/api/v1/v7/projects/p-health-w431', {
    headers: { 'x-w431-test-auth': 'owner' },
  });
  assert.equal(response.status, 404);
});

// ---------------------------------------------------------------------------
// 7. Wiring helper: direct handler deps must be functions (fail at construction)
// ---------------------------------------------------------------------------

test('createProjectHealthRouteHandler requires authorizeProject, readProjectHealth and an injected now clock', () => {
  assert.throws(() => createProjectHealthRouteHandler(), TypeError);
  assert.throws(() => createProjectHealthRouteHandler({
    readProjectHealth: () => null, now: () => new Date(NOW),
  }), TypeError);
  assert.throws(() => createProjectHealthRouteHandler({
    authorizeProject: () => ({ allowed: true }), now: () => new Date(NOW),
  }), TypeError);
  assert.throws(() => createProjectHealthRouteHandler({
    authorizeProject: () => ({ allowed: true }), readProjectHealth: () => null,
  }), TypeError);
  // No ambient clock fallback: constructing with Date.now is explicit by the caller.
  const handler = createProjectHealthRouteHandler({
    authorizeProject: () => ({ allowed: true }),
    readProjectHealth: () => null,
    now: () => new Date(NOW),
  });
  assert.equal(typeof handler, 'function');
  // The adapter bundle used in tests really is the read-only adapter output.
  assert.equal(PROJECT_HEALTH_ADAPTER_SCHEMA, 'shall.projectHealthAdapter.v1');
  assert.equal(PROJECT_HEALTH_ADAPTER_PROVENANCE_SCHEMA, 'shall.projectHealthAdapter.provenance.v1');
});

test('buildProjectHealthBundle accepts the injected clock without touching the wall clock', (t) => {
  // A controlled clock far in the past must be the one the evaluator uses.
  const path = makeFixture(t);
  const db = readOnlyDb(t, path);
  const past = Date.parse('1999-01-01T00:00:00.000Z');
  const sources = loadProjectHealthSources(db, PROJECT_ID);
  const bundle = buildProjectHealthBundle(sources, { now: past });
  assert.equal(bundle.report.evaluatedAt, new Date(past).toISOString());
  assert.equal(bundle.readOnly, true);
});

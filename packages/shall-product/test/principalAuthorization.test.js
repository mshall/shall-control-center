// V6.4 §5 principal authorization core — synthetic fixture on a REAL migrated SQLite store.
//
// Every test builds tenants A/B/C with accounts, normalized memberships/roles and resource
// rows, then mints real first-party sessions through AccountMigrationService. No HTTP
// middleware, app.js route or existing file is touched by this workstream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { AccountMigrationService } from '../src/accountMigration.js';
import {
  PrincipalAuthorizationService,
  PrincipalAuthorizationError,
  LEGACY_MIGRATION_EXPLICIT,
  AUTHZ_ACTIONS,
  AUTHZ_RESOURCE_TYPES,
  AUTHZ_ROLE_ACTIONS,
  AUTHZ_SHAREABLE_RESOURCE_TYPES,
  roleCan,
} from '../src/principalAuthorization.js';

const FIXED = '2026-12-21T12:00:00.000Z';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const USERS = ['u_a', 'u_admin', 'u_eng', 'u_obs', 'u_b', 'u_c'];

// ---------------------------------------------------------------------------
// fixture
// ---------------------------------------------------------------------------

function makeWorld(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-principal-authz-'));
  const db = openStore(join(dir, 'store.db'));
  let nowMs = Date.parse(FIXED);
  const clock = () => new Date(nowMs);
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  });
  migrate(db);

  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES
      ('t_a','a','Tenant A'), ('t_b','b','Tenant B'), ('t_c','c','Tenant C');
    -- u_obs deliberately has legacy users.role = org_owner (and an org_owner-looking
    -- password/email) while its normalized membership is observer: DB membership roles only.
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u_a','t_a','a@synthetic.invalid','A Owner','org_owner','active'),
      ('u_admin','t_a','admin@synthetic.invalid','A Admin','org_admin','active'),
      ('u_eng','t_a','eng@synthetic.invalid','A Engineer','engineer','active'),
      ('u_obs','t_a','obs@synthetic.invalid','A Observer','org_owner','active'),
      ('u_b','t_b','b@synthetic.invalid','B Owner','org_owner','active'),
      ('u_c','t_c','c@synthetic.invalid','C Owner','org_owner','active');
    INSERT INTO organizations (id, tenant_id, name) VALUES
      ('o_a','t_a','Org A'), ('o_b','t_b','Org B'), ('o_c','t_c','Org C');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o_a','u_a','org_owner'), ('o_a','u_admin','org_admin'), ('o_a','u_eng','engineer'), ('o_a','u_obs','observer'),
      ('o_b','u_b','org_owner'), ('o_c','u_c','org_owner');
    INSERT INTO workspaces (id, org_id, name) VALUES
      ('w_a1','o_a','A One'), ('w_a2','o_a','A Two'), ('w_a_arch','o_a','A Archived'),
      ('w_b1','o_b','B One'), ('w_c1','o_c','C One');
    INSERT INTO projects (id, workspace_id, name, kind, status) VALUES
      ('p_a1','w_a1','A Project 1','greenfield','active'),
      ('p_a2','w_a2','A Project 2','greenfield','active'),
      ('p_a_arch','w_a1','A Archived Project','greenfield','archived'),
      ('p_a_archws','w_a_arch','A Project In Archived Workspace','greenfield','active'),
      ('p_b1','w_b1','B Project 1','greenfield','active'),
      ('p_b2','w_b1','B Project 2','greenfield','active'),
      ('p_c1','w_c1','C Project 1','greenfield','active');
    INSERT INTO conversations (id, project_id, archived, deleted_at) VALUES
      ('c_a1','p_a1',0,NULL), ('c_a_arch','p_a1',1,NULL), ('c_a_del','p_a1',0,'${FIXED}'), ('c_a2','p_a2',0,NULL),
      ('c_b1','p_b1',0,NULL), ('c_b2','p_b2',0,NULL), ('c_c1','p_c1',0,NULL);
    INSERT INTO prompt_runs (id, project_id, conversation_id, prompt_text) VALUES
      ('pr_a1','p_a1','c_a1','A prompt one'),
      ('pr_a_plain','p_a1',NULL,'A prompt plain'),
      ('pr_a_archconv','p_a1','c_a_arch','A prompt archived conversation'),
      ('pr_a2','p_a2',NULL,'A prompt two'),
      ('pr_a_arch','p_a_arch',NULL,'A prompt archived project'),
      ('pr_b1','p_b1','c_b1','B prompt one'),
      ('pr_b2','p_b2','c_b2','B prompt two'),
      ('pr_c1','p_c1','c_c1','C prompt one');
    INSERT INTO game_projects (id, project_id, name, concept, status, created_at, updated_at) VALUES
      ('g_a1','p_a1','A Game One','concept','concept','${FIXED}','${FIXED}'),
      ('g_a2','p_a2','A Game Two','concept','concept','${FIXED}','${FIXED}'),
      ('g_a_arch','p_a1','A Game Archived','concept','archived','${FIXED}','${FIXED}'),
      ('g_b1','p_b1','B Game One','concept','concept','${FIXED}','${FIXED}'),
      ('g_b2','p_b2','B Game Two','concept','concept','${FIXED}','${FIXED}'),
      ('g_c1','p_c1','C Game One','concept','concept','${FIXED}','${FIXED}');
    INSERT INTO artifacts (id, project_id, prompt_id, title) VALUES
      ('art_a1','p_a1','pr_a1','Art A1'),
      ('art_a2','p_a2',NULL,'Art A2'),
      ('art_a_prompt_only',NULL,'pr_a1','Art A prompt only'),
      ('art_a_orphan',NULL,NULL,'Art A orphan'),
      ('art_a_mismatch','p_a1','pr_a2','Art A mismatch'),
      ('art_b1','p_b1','pr_b1','Art B1'),
      ('art_b2','p_b2',NULL,'Art B2'),
      ('art_c1','p_c1',NULL,'Art C1');
    INSERT INTO approvals (id, kind, scope, scope_id, payload_hash) VALUES
      ('ap_a_proj','test','project','p_a1','h'),
      ('ap_a_proj2','test','project','p_a2','h'),
      ('ap_a_conv','test','conversation','c_a1','h'),
      ('ap_a_prompt','test','prompt','pr_a1','h'),
      ('ap_a_task','test','task','wi_a1','h'),
      ('ap_a_goal','test','goal','goal_a1','h'),
      ('ap_a_device','test','device','dev_a','h'),
      ('ap_a_workspace','test','workspace','w_a1','h'),
      ('ap_a_unknown','test','mystery','x','h'),
      ('ap_b1','test','project','p_b1','h'),
      ('ap_c1','test','project','p_c1','h');
    INSERT INTO devices (id, user_id, name, state, revoked_at) VALUES
      ('dev_a','u_a','A Device','online',NULL),
      ('dev_admin','u_admin','Admin Device','online',NULL),
      ('dev_revoked','u_a','A Revoked Device','revoked','${FIXED}'),
      ('dev_b','u_b','B Device','online',NULL),
      ('dev_c','u_c','C Device','online',NULL);
    INSERT INTO repositories (id, project_id, name, url) VALUES
      ('repo_a1','p_a1','repo-a1','https://example.invalid/repo-a1'),
      ('repo_b1','p_b1','repo-b1','https://example.invalid/repo-b1');
    INSERT INTO work_items (id, project_id, kind, title) VALUES
      ('wi_a1','p_a1','task','A task one'), ('wi_a2','p_a2','task','A task two'),
      ('wi_a_deleted','p_a1','task','A deleted task'),
      ('wi_b1','p_b1','task','B task one'), ('wi_c1','p_c1','task','C task one');
    UPDATE work_items SET deleted_at = '${FIXED}' WHERE id = 'wi_a_deleted';
    INSERT INTO goals (id, owner_user_id, tenant_id, workspace_id, project_id, title, created_by, created_at, updated_at) VALUES
      ('goal_a1','u_a','t_a','w_a1','p_a1','Goal A1','u_a','${FIXED}','${FIXED}'),
      ('goal_a2','u_a','t_a','w_a2','p_a2','Goal A2','u_a','${FIXED}','${FIXED}'),
      ('goal_a_ws','u_a','t_a','w_a1',NULL,'Goal A workspace','u_a','${FIXED}','${FIXED}'),
      ('goal_b1','u_b','t_b','w_b1','p_b1','Goal B1','u_b','${FIXED}','${FIXED}'),
      ('goal_c1','u_c','t_c','w_c1','p_c1','Goal C1','u_c','${FIXED}','${FIXED}');
    INSERT INTO game_cost_events (id, game_id, kind, amount_cents, created_at) VALUES
      ('gce_a1','g_a1','recorded',10,'${FIXED}'), ('gce_a2','g_a2','recorded',20,'${FIXED}'),
      ('gce_b1','g_b1','recorded',30,'${FIXED}'), ('gce_c1','g_c1','recorded',40,'${FIXED}');
    INSERT INTO cost_records (id, ts, source, amount_cents, kind) VALUES
      ('cr_global','${FIXED}','synthetic',5,'estimated');
  `);

  const memoryInsert = db.prepare(`INSERT INTO memory_entries
    (id, project_id, scope, scope_ref, title, content, kind, status, created_by)
    VALUES (?,?,?,?,?,?,'explicit_owner_instruction',?,?)`);
  const memories = [
    ['mem_a_proj', 'p_a1', 'project', null, 'approved', 'u_a'],
    ['mem_a_personal_a', null, 'personal', null, 'approved', 'u_a'],
    ['mem_a_personal_admin', null, 'personal', null, 'approved', 'u_admin'],
    ['mem_a_ws', null, 'workspace', 'w_a1', 'approved', 'u_a'],
    ['mem_a_deleted', 'p_a1', 'project', null, 'deleted', 'u_a'],
    ['mem_a_global', null, 'global_engineering', null, 'approved', 'u_a'],
    ['mem_a_repo', null, 'repository', 'repo_a1', 'approved', 'u_a'],
    ['mem_a_conv', null, 'conversation', 'c_a1', 'approved', 'u_a'],
    ['mem_a_org', null, 'organization', 'o_a', 'approved', 'u_a'],
    ['mem_b_proj', 'p_b1', 'project', null, 'approved', 'u_b'],
    ['mem_b_personal', null, 'personal', null, 'approved', 'u_b'],
    ['mem_c_proj', 'p_c1', 'project', null, 'approved', 'u_c'],
  ];
  for (const [id, projectId, scope, scopeRef, status, createdBy] of memories) {
    memoryInsert.run(id, projectId, scope, scopeRef, `title ${id}`, `body ${id}`, status, createdBy);
  }

  // The workspaceLifecycle archive marker (w_a_arch is archived, w_a1/w_a2/w_b1/w_c1 active).
  db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?,?,?)').run(
    'workspace_lifecycle_v1',
    JSON.stringify({ archived: { w_a_arch: { archivedAt: FIXED, archivedBy: 'u_a' } } }),
    FIXED,
  );

  const accounts = new AccountMigrationService(db, { now: clock });
  for (const userId of USERS) accounts.ensureAccountForUser(userId);

  const grants = [];
  const shareProvider = ({ accountId }) => grants.filter((grant) => grant.accountId === accountId);
  const authz = new PrincipalAuthorizationService(db, { accountMigration: accounts, now: clock, shareProvider });

  let tokenCounter = 0;
  const tokensFor = new Map();
  function mintToken(userId) {
    const created = accounts.createSession({ accountId: `acc_${userId}` });
    tokenCounter += 1;
    tokensFor.set(created.token, { userId, token: created.token, sessionId: created.sessionId });
    return created;
  }
  function contextFor(userId) {
    const created = mintToken(userId);
    return authz.authenticateRequest({ headers: { authorization: `Bearer ${created.token}` } });
  }

  return {
    db, accounts, authz, grants, clock,
    advance(ms) { nowMs += ms; },
    now: () => nowMs,
    mintToken, contextFor, tokensFor,
    existingMints: () => tokenCounter,
  };
}

function expectCode(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PrincipalAuthorizationError, `expected PrincipalAuthorizationError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

function expectDenied(result, code, status) {
  assert.equal(result.allowed, false, `expected denial${code ? ` (${code})` : ''}`);
  if (code !== undefined) assert.equal(result.code, code);
  if (status !== undefined) assert.equal(result.status, status);
}

const A_ALLOWED = [
  ['workspace', 'w_a1'], ['workspace', 'w_a2'], ['project', 'p_a1'], ['project', 'p_a2'],
  ['conversation', 'c_a1'], ['conversation', 'c_a2'],
  ['prompt', 'pr_a1'], ['prompt', 'pr_a2'], ['prompt', 'pr_a_plain'], ['queue', 'pr_a1'],
  ['game', 'g_a1'], ['artifact', 'art_a1'], ['artifact', 'art_a_prompt_only'],
  ['approval', 'ap_a_proj'], ['approval', 'ap_a_conv'], ['approval', 'ap_a_prompt'],
  ['approval', 'ap_a_task'], ['approval', 'ap_a_goal'], ['approval', 'ap_a_device'], ['approval', 'ap_a_workspace'],
  ['device', 'dev_a'], ['memory', 'mem_a_proj'], ['memory', 'mem_a_personal_a'], ['memory', 'mem_a_ws'],
  ['memory', 'mem_a_conv'], ['memory', 'mem_a_repo'], ['memory', 'mem_a_org'], ['memory', 'mem_a_global'],
  ['work_item', 'wi_a1'], ['goal', 'goal_a1'], ['goal', 'goal_a_ws'],
];
const B_ALLOWED = [
  ['workspace', 'w_b1'], ['project', 'p_b1'], ['project', 'p_b2'], ['conversation', 'c_b1'], ['conversation', 'c_b2'],
  ['prompt', 'pr_b1'], ['prompt', 'pr_b2'], ['queue', 'pr_b1'], ['game', 'g_b1'], ['artifact', 'art_b1'],
  ['approval', 'ap_b1'], ['device', 'dev_b'], ['memory', 'mem_b_proj'], ['memory', 'mem_b_personal'],
  ['work_item', 'wi_b1'], ['goal', 'goal_b1'],
];
const A_ARCHIVED_OR_REVOKED = [
  ['workspace', 'w_a_arch'], ['project', 'p_a_arch'], ['project', 'p_a_archws'], ['conversation', 'c_a_arch'],
  ['conversation', 'c_a_del'], ['prompt', 'pr_a_archconv'], ['prompt', 'pr_a_arch'], ['queue', 'pr_a_archconv'],
  ['game', 'g_a_arch'], ['device', 'dev_revoked'], ['memory', 'mem_a_deleted'],
  ['work_item', 'wi_a_deleted'],
];

// ---------------------------------------------------------------------------
// 1. principal derivation + self-asserted input
// ---------------------------------------------------------------------------

test('principal comes from a live DB session; self-asserted headers and principal fields are ignored', (t) => {
  const w = makeWorld(t);
  const { authz } = w;

  expectCode(() => authz.authenticateRequest({ headers: {} }), 'session/missing', 401);
  expectCode(() => authz.authenticateRequest({ headers: { authorization: 'Bearer not-a-session' } }), 'session/invalid', 401);
  expectCode(() => authz.authorize(null, { type: 'project', id: 'p_a1' }), 'authz/context-required', 401);
  expectCode(
    () => authz.authorize({ principal: { accountId: 'acc_u_b', userId: 'u_b', roles: ['org_owner'], isOwner: true } }, { type: 'project', id: 'p_b1' }),
    'authz/context-required', 401,
  );

  const created = w.mintToken('u_a');
  const bearer = `Bearer ${created.token}`;
  const ctx = authz.authenticateRequest({ headers: { authorization: bearer, 'content-type': 'application/json', 'x-request-id': 'r1' } });
  assert.equal(ctx.kind, 'session');
  assert.equal(ctx.principal.accountId, 'acc_u_a');
  assert.equal(ctx.principal.userId, 'u_a');
  assert.equal(ctx.session.id, created.sessionId);

  // Any caller-supplied identity header is rejected outright, even alongside a valid session.
  for (const [name, value] of [
    ['x-shall-owner-id', 'u_b'], ['x-shall-roles', 'org_owner'], ['x-shall-role', 'org_owner'],
    ['x-shall-user-id', 'u_b'], ['x-shall-account-id', 'acc_u_b'], ['x-user-email', 'b@synthetic.invalid'],
    ['x-forwarded-user', 'u_b'], ['x-owner-id', 'u_b'], ['remote-user', 'u_b'], ['x-shall-permissions', '*'],
  ]) {
    expectCode(
      () => authz.authenticateRequest({ headers: { authorization: bearer, [name]: value } }),
      'principal/self-asserted-identity', 400,
    );
  }

  // A forged principal object cannot add roles: the session row decides who the caller is and
  // memberships/roles are re-read from normalized DB rows on every call.
  const ctxObs = w.contextFor('u_obs');
  assert.equal(ctxObs.principal.platformRole, 'org_owner', 'legacy users.role trap is visible but not authoritative');
  assert.equal(ctxObs.principal.isOwner, false, 'isOwner is computed from normalized membership roles');
  assert.equal(authz.check(ctxObs, { type: 'project', id: 'p_a1' }).allowed, true);
  ctxObs.principal.roles = ['org_owner'];
  ctxObs.principal.isOwner = true;
  ctxObs.principal.platformRole = 'platform_admin';
  ctxObs.principal.userId = 'u_a';
  ctxObs.principal.email = 'a@synthetic.invalid';
  const forgedRoles = authz.check(ctxObs, { type: 'project', id: 'p_a1', action: 'write' });
  expectDenied(forgedRoles, 'authz/forbidden', 403);
  assert.equal(authz.check(ctxObs, { type: 'project', id: 'p_a1' }).allowed, true, 'session account is still u_obs');

  // Mixing one account's principal fields with another account's session fails closed.
  const ctxB = w.contextFor('u_b');
  const mixed = { kind: 'session', session: { id: ctx.session.id }, principal: ctxB.principal };
  expectCode(() => authz.authorize(mixed, { type: 'project', id: 'p_a1' }), 'session/invalid', 401);

  // resolveSession(token) yields the same DB-derived context shape.
  const resolved = authz.resolveSession(created.token);
  assert.equal(resolved.kind, 'session');
  assert.equal(resolved.principal.accountId, 'acc_u_a');
  assert.equal(resolved.session.id, created.sessionId);
});

// ---------------------------------------------------------------------------
// 2. A/B/C isolation across every resource type
// ---------------------------------------------------------------------------

test('A/B/C isolation: single-resource checks allow own scope only and deny cross-tenant id guesses', (t) => {
  const w = makeWorld(t);
  const { authz } = w;
  const ctxA = w.contextFor('u_a');
  const ctxB = w.contextFor('u_b');
  const ctxC = w.contextFor('u_c');

  for (const [type, id] of A_ALLOWED) {
    assert.equal(authz.check(ctxA, { type, id }).allowed, true, `A should read ${type}:${id}`);
    const fromB = authz.check(ctxB, { type, id });
    const fromC = authz.check(ctxC, { type, id });
    if (fromB.allowed || fromC.allowed) assert.fail(`A row leaked: ${type}:${id}`);
  }
  for (const [type, id] of B_ALLOWED) {
    assert.equal(authz.check(ctxB, { type, id }).allowed, true, `B should read ${type}:${id}`);
    assert.equal(authz.check(ctxA, { type, id }).allowed, false, `B row leaked to A: ${type}:${id}`);
    assert.equal(authz.check(ctxC, { type, id }).allowed, false, `B row leaked to C: ${type}:${id}`);
  }

  // Cross-tenant ID guesses are indistinguishable from missing rows (404, no existence leak).
  for (const [type, id] of [['project', 'p_b1'], ['workspace', 'w_b1'], ['conversation', 'c_b1'], ['prompt', 'pr_b1'], ['game', 'g_b1'], ['artifact', 'art_b1'], ['approval', 'ap_b1'], ['device', 'dev_b'], ['memory', 'mem_b_proj'], ['work_item', 'wi_b1'], ['goal', 'goal_b1']]) {
    expectDenied(authz.check(ctxA, { type, id }), 'authz/not-found', 404);
  }
  // A non-existent id is the same 404.
  for (const type of ['workspace', 'project', 'conversation', 'prompt', 'game', 'artifact', 'approval', 'device', 'memory', 'work_item', 'goal']) {
    expectDenied(authz.check(ctxA, { type, id: `no_such_${type}` }), 'authz/not-found', 404);
  }

  // Unscoped/inconsistent artifacts and an unresolvable approval scope fail closed.
  expectDenied(authz.check(ctxA, { type: 'artifact', id: 'art_a_orphan' }), 'authz/unscoped-resource', 403);
  expectDenied(authz.check(ctxA, { type: 'artifact', id: 'art_a_mismatch' }), 'authz/inconsistent-parent', 409);
  expectDenied(authz.check(ctxA, { type: 'approval', id: 'ap_a_unknown' }), 'authz/not-found', 404);
});

// ---------------------------------------------------------------------------
// 3. list / count / paginate filter before count and slice
// ---------------------------------------------------------------------------

test('accessible lists, counts and pages filter the authorized collection before counting/slicing', (t) => {
  const w = makeWorld(t);
  const { authz } = w;
  const ctxA = w.contextFor('u_a');
  const ctxB = w.contextFor('u_b');

  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'workspace' }), ['w_a1', 'w_a2']);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'project' }), ['p_a1', 'p_a2']);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'conversation' }), ['c_a1', 'c_a2']);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'prompt' }), ['pr_a1', 'pr_a_plain', 'pr_a2'].sort());
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'queue' }), authz.accessibleIds(ctxA, { type: 'prompt' }));
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'game' }), ['g_a1', 'g_a2']);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'artifact' }), ['art_a1', 'art_a2', 'art_a_prompt_only']);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'device' }), ['dev_a']);
  assert.deepEqual(
    authz.accessibleIds(ctxA, { type: 'memory' }),
    ['mem_a_proj', 'mem_a_personal_a', 'mem_a_ws', 'mem_a_conv', 'mem_a_repo', 'mem_a_org', 'mem_a_global'].sort(),
  );
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'work_item' }), ['wi_a1', 'wi_a2']);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'goal' }), ['goal_a1', 'goal_a2', 'goal_a_ws']);
  assert.deepEqual(
    authz.accessibleIds(ctxA, { type: 'approval' }),
    ['ap_a_proj', 'ap_a_proj2', 'ap_a_conv', 'ap_a_prompt', 'ap_a_task', 'ap_a_goal', 'ap_a_device', 'ap_a_workspace'].sort(),
  );

  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'project' }), ['p_b1', 'p_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'workspace' }), ['w_b1']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'memory' }), ['mem_b_personal', 'mem_b_proj'].sort());

  // Totals are derived from authorized rows only (A owns 3 projects, one archived; B has 2).
  assert.equal(authz.countAccessible(ctxA, { type: 'project' }), 2);
  assert.equal(authz.countAccessible(ctxB, { type: 'project' }), 2);
  assert.equal(authz.countAccessible(ctxA, { type: 'artifact' }), 3);
  assert.equal(authz.countAccessible(ctxA, { type: 'memory' }), 7);

  const page0 = authz.paginateAccessible(ctxB, { type: 'project', limit: 1, offset: 0 });
  assert.equal(page0.total, 2);
  assert.equal(page0.items.length, 1);
  assert.equal(page0.hasMore, true);
  assert.equal(page0.offset, 0);
  assert.equal(page0.limit, 1);
  const page1 = authz.paginateAccessible(ctxB, { type: 'project', limit: 1, offset: 1 });
  assert.equal(page1.total, 2);
  assert.equal(page1.items.length, 1);
  assert.equal(page1.hasMore, false);
  assert.equal(page1.offset, 1);
  assert.notEqual(page0.items[0].id, page1.items[0].id);
  assert.deepEqual([page0.items[0].id, page1.items[0].id].sort(), ['p_b1', 'p_b2']);
  const page2 = authz.paginateAccessible(ctxB, { type: 'project', limit: 1, offset: 2 });
  assert.deepEqual(page2.items, []);
  assert.equal(page2.total, 2);
  assert.equal(page2.hasMore, false);

  const allA = authz.paginateAccessible(ctxA, { type: 'project', limit: 500, offset: 0 });
  assert.equal(allA.total, 2);
  assert.deepEqual(allA.items.map((r) => r.id).sort(), ['p_a1', 'p_a2']);
  assert.equal(allA.items.some((r) => r.id.startsWith('p_b') || r.id === 'p_a_arch'), false);

  const summary = authz.summary(ctxA);
  assert.equal(summary.project, 2);
  assert.equal(summary.workspace, 2);
  assert.equal(summary.conversation, 2);
  assert.equal(summary.prompt, 3);
  assert.equal(summary.queue, 3);
  assert.equal(summary.game, 2);
  assert.equal(summary.artifact, 3);
  assert.equal(summary.approval, 8);
  assert.equal(summary.device, 1);
  assert.equal(summary.memory, 7);
  assert.equal(summary.work_item, 2);
  assert.equal(summary.goal, 3);

  // Consistency: for every row in every listable canonical table, authorize() == list membership.
  const typeTables = {
    workspace: 'workspaces', project: 'projects', conversation: 'conversations', prompt: 'prompt_runs',
    queue: 'prompt_runs', game: 'game_projects', artifact: 'artifacts', approval: 'approvals',
    device: 'devices', memory: 'memory_entries', work_item: 'work_items', goal: 'goals',
  };
  for (const ctx of [ctxA, ctxB]) {
    for (const [type, table] of Object.entries(typeTables)) {
      const ids = authz.accessibleIds(ctx, { type });
      const all = w.db.prepare(`SELECT id FROM ${table}`).all().map((r) => r.id);
      const allowedSet = new Set(ids);
      assert.equal(ids.length, new Set(ids).size, `duplicate ids in accessibleIds(${type})`);
      for (const id of all) {
        assert.equal(authz.check(ctx, { type, id }).allowed, allowedSet.has(id), `list/check disagreement for ${type}:${id}`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// 4. immediate revocation (membership, role, session, account)
// ---------------------------------------------------------------------------

test('revoked membership, downgraded roles, revoked session and suspended account deny immediately', (t) => {
  const w = makeWorld(t);
  const { authz, db, accounts } = w;
  const ctx = w.contextFor('u_eng');
  const membershipId = db.prepare("SELECT id FROM shall_account_memberships WHERE account_id = 'acc_u_eng' AND organization_id = 'o_a'").get().id;

  // engineer: read + write allowed.
  assert.equal(authz.check(ctx, { type: 'project', id: 'p_a1' }).allowed, true);
  assert.equal(authz.check(ctx, { type: 'project', id: 'p_a1', action: 'write' }).allowed, true);

  // Remove the role row only: active membership still exists, so the denial is 403 forbidden.
  db.prepare("DELETE FROM shall_account_membership_roles WHERE membership_id = ? AND role = 'engineer'").run(membershipId);
  expectDenied(authz.check(ctx, { type: 'project', id: 'p_a1' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctx, { type: 'project', id: 'p_a1', action: 'write' }), 'authz/forbidden', 403);
  assert.deepEqual(authz.accessibleIds(ctx, { type: 'project' }), []);
  assert.equal(authz.paginateAccessible(ctx, { type: 'project' }).total, 0);

  // Restore the role -> the SAME context object is authorized again (no stale cache either way).
  db.prepare("INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?, 'engineer', ?)").run(membershipId, FIXED);
  assert.equal(authz.check(ctx, { type: 'project', id: 'p_a1' }).allowed, true);

  // Revoke the membership itself: no active membership => indistinguishable from no access (404).
  db.prepare("UPDATE shall_account_memberships SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE id = ?").run(FIXED, FIXED, membershipId);
  expectDenied(authz.check(ctx, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  expectDenied(authz.check(ctx, { type: 'conversation', id: 'c_a1' }), 'authz/not-found', 404);
  assert.equal(authz.check(ctx, { type: 'memory', id: 'mem_a_personal_admin' }).allowed, false);
  assert.equal(authz.paginateAccessible(ctx, { type: 'project' }).total, 0);

  // Restore membership -> allowed again with the same context object.
  db.prepare("UPDATE shall_account_memberships SET status = 'active', revoked_at = NULL, updated_at = ? WHERE id = ?").run(FIXED, membershipId);
  assert.equal(authz.check(ctx, { type: 'project', id: 'p_a1' }).allowed, true);

  // Revoking the session row takes effect on the next call with the SAME context.
  accounts.revokeSession({ sessionId: ctx.session.id, reason: 'test-revoke' });
  expectDenied(authz.check(ctx, { type: 'project', id: 'p_a1' }), 'session/revoked', 401);
  expectCode(() => authz.authorize(ctx, { type: 'project', id: 'p_a1' }), 'session/revoked', 401);

  // A fresh session still works after the membership was restored, but suspending the account
  // denies the next authorization as well.
  const ctx2 = w.contextFor('u_eng');
  assert.equal(authz.check(ctx2, { type: 'project', id: 'p_a1' }).allowed, true);
  db.prepare("UPDATE shall_accounts SET status = 'suspended', updated_at = ? WHERE id = 'acc_u_eng'").run(FIXED);
  expectDenied(authz.check(ctx2, { type: 'project', id: 'p_a1' }), 'principal/inactive', 403);
  db.prepare("UPDATE shall_accounts SET status = 'active', updated_at = ? WHERE id = 'acc_u_eng'").run(FIXED);
  assert.equal(authz.check(ctx2, { type: 'project', id: 'p_a1' }).allowed, true);
  db.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u_eng'").run();
  expectDenied(authz.check(ctx2, { type: 'project', id: 'p_a1' }), 'principal/inactive', 403);
});

// ---------------------------------------------------------------------------
// 5. explicit shared scope — a single workspace, least privilege, immediate revoke
// ---------------------------------------------------------------------------

test('explicit workspace share gives B only that workspace (read), never A-only siblings; revoke/expiry is immediate', (t) => {
  const w = makeWorld(t);
  const { authz, grants } = w;
  const ctxB = w.contextFor('u_b');
  const ctxC = w.contextFor('u_c');
  const ctxA = w.contextFor('u_a');

  expectDenied(authz.check(ctxB, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  expectDenied(authz.check(ctxC, { type: 'workspace', id: 'w_a1' }), 'authz/not-found', 404);

  grants.push({ accountId: 'acc_u_b', resourceType: 'workspace', resourceId: 'w_a1', actions: ['read'] });

  // The shared workspace and its descendants are readable ...
  const sharedAllowed = [
    ['workspace', 'w_a1'], ['project', 'p_a1'], ['conversation', 'c_a1'], ['prompt', 'pr_a1'], ['prompt', 'pr_a_plain'],
    ['queue', 'pr_a1'], ['game', 'g_a1'], ['artifact', 'art_a1'], ['artifact', 'art_a_prompt_only'],
    ['approval', 'ap_a_proj'], ['approval', 'ap_a_conv'], ['approval', 'ap_a_prompt'], ['approval', 'ap_a_task'],
    ['approval', 'ap_a_goal'], ['approval', 'ap_a_workspace'],
    ['memory', 'mem_a_proj'], ['memory', 'mem_a_ws'], ['memory', 'mem_a_conv'], ['memory', 'mem_a_repo'],
    ['work_item', 'wi_a1'], ['goal', 'goal_a1'], ['goal', 'goal_a_ws'],
  ];
  for (const [type, id] of sharedAllowed) {
    assert.equal(authz.check(ctxB, { type, id }).allowed, true, `workspace share should allow ${type}:${id}`);
  }
  // ... but not sibling workspaces/projects, org-wide/personal memories, other users' devices,
  // or resources whose parent is archived.
  const stillDenied = [
    ['workspace', 'w_a2'], ['project', 'p_a2'], ['conversation', 'c_a2'], ['prompt', 'pr_a2'], ['game', 'g_a2'],
    ['artifact', 'art_a2'], ['approval', 'ap_a_proj2'], ['memory', 'mem_a_personal_a'], ['memory', 'mem_a_org'],
    ['memory', 'mem_a_global'], ['work_item', 'wi_a2'], ['goal', 'goal_a2'], ['device', 'dev_a'],
    ['approval', 'ap_a_device'], ['workspace', 'w_a_arch'], ['project', 'p_a_arch'], ['conversation', 'c_a_arch'],
    ['artifact', 'art_a_mismatch'], ['artifact', 'art_a_orphan'],
  ];
  for (const [type, id] of stillDenied) {
    assert.equal(authz.check(ctxB, { type, id }).allowed, false, `workspace share must not allow ${type}:${id}`);
  }
  // A guess at a project in A's OTHER workspace (same organization as the shared one) is a 404.
  expectDenied(authz.check(ctxB, { type: 'project', id: 'p_a2' }), 'authz/not-found', 404);
  expectDenied(authz.check(ctxB, { type: 'conversation', id: 'c_a2' }), 'authz/not-found', 404);
  // Read-only: write/execute/share/export stay denied for the shared workspace.
  for (const action of ['write', 'delete', 'execute', 'share', 'export', 'cost']) {
    assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1', action }).allowed, false, `read-only share must not allow ${action}`);
  }
  assert.equal(authz.check(ctxB, { type: 'workspace', id: 'w_a1', action: 'write' }).allowed, false);

  // The list sets contain exactly B's own scope + the single shared workspace subtree.
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'workspace' }), ['w_a1', 'w_b1']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'project' }), ['p_a1', 'p_b1', 'p_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'conversation' }), ['c_a1', 'c_b1', 'c_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'prompt' }), ['pr_a1', 'pr_a_plain', 'pr_b1', 'pr_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'game' }), ['g_a1', 'g_b1', 'g_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'artifact' }), ['art_a1', 'art_a_prompt_only', 'art_b1', 'art_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'device' }), ['dev_b']);
  assert.deepEqual(
    authz.accessibleIds(ctxB, { type: 'memory' }),
    ['mem_a_proj', 'mem_a_ws', 'mem_a_conv', 'mem_a_repo', 'mem_b_proj', 'mem_b_personal'].sort(),
  );
  assert.deepEqual(
    authz.accessibleIds(ctxB, { type: 'approval' }),
    ['ap_a_proj', 'ap_a_conv', 'ap_a_prompt', 'ap_a_task', 'ap_a_goal', 'ap_a_workspace', 'ap_b1'].sort(),
  );
  assert.equal(authz.accessibleIds(ctxB, { type: 'prompt' }).some((id) => id === 'pr_a2'), false);

  // C is excluded while B has the shared workspace.
  for (const [type, id] of [['workspace', 'w_a1'], ['project', 'p_a1'], ['conversation', 'c_a1'], ['prompt', 'pr_a1'], ['memory', 'mem_a_proj']]) {
    assert.equal(authz.check(ctxC, { type, id }).allowed, false, `C must remain excluded from ${type}:${id}`);
  }
  // A's own view is unchanged by sharing.
  assert.equal(authz.check(ctxA, { type: 'project', id: 'p_a1' }).allowed, true);

  // Explicitly adding write to the grant allows write, then removing it denies again.
  grants[0].actions = ['read', 'write'];
  assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1', action: 'write' }).allowed, true);
  grants[0].actions = ['read'];
  assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1', action: 'write' }).allowed, false);

  // Expired / revoked grants are ignored immediately.
  grants[0].expiresAt = new Date(w.now()).toISOString();
  expectDenied(authz.check(ctxB, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  grants[0].expiresAt = new Date(w.now() + HOUR).toISOString();
  assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1' }).allowed, true);
  grants[0].revokedAt = FIXED;
  expectDenied(authz.check(ctxB, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  delete grants[0].revokedAt;

  // A grant addressed to a different account is ignored even if the provider returns it.
  grants[0].accountId = 'acc_u_c';
  expectDenied(authz.check(ctxB, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  grants[0].accountId = 'acc_u_b';

  // Removing the grant denies with the SAME context object — no re-login needed.
  assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1' }).allowed, true);
  grants.length = 0;
  expectDenied(authz.check(ctxB, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'project' }), ['p_b1', 'p_b2']);
});

// ---------------------------------------------------------------------------
// 6. project-scope share stays inside one project
// ---------------------------------------------------------------------------

test('a project-scope share stays inside one project (not its workspace or sibling projects)', (t) => {
  const w = makeWorld(t);
  const { authz, grants } = w;
  const ctxB = w.contextFor('u_b');
  grants.push({ accountId: 'acc_u_b', resourceType: 'project', resourceId: 'p_a1', actions: ['read'] });

  for (const [type, id] of [
    ['project', 'p_a1'], ['conversation', 'c_a1'], ['prompt', 'pr_a1'], ['game', 'g_a1'], ['artifact', 'art_a1'],
    ['approval', 'ap_a_proj'], ['memory', 'mem_a_proj'], ['work_item', 'wi_a1'], ['goal', 'goal_a1'],
  ]) {
    assert.equal(authz.check(ctxB, { type, id }).allowed, true, `project share should allow ${type}:${id}`);
  }
  for (const [type, id] of [
    ['workspace', 'w_a1'], ['project', 'p_a2'], ['conversation', 'c_a2'], ['memory', 'mem_a_ws'], ['memory', 'mem_a_org'],
    ['approval', 'ap_a_proj2'], ['goal', 'goal_a_ws'], ['device', 'dev_a'],
  ]) {
    assert.equal(authz.check(ctxB, { type, id }).allowed, false, `project share must not allow ${type}:${id}`);
  }
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'project' }), ['p_a1', 'p_b1', 'p_b2']);
  assert.deepEqual(authz.accessibleIds(ctxB, { type: 'workspace' }), ['w_b1']);
  assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1', action: 'write' }).allowed, false);
});

// ---------------------------------------------------------------------------
// 7. roles: non-owner admin, owner-only actions, legacy users.role is not a grant
// ---------------------------------------------------------------------------

test('non-owner org_admin gets scoped admin actions but not owner-only share/cost; users.role is never a grant', (t) => {
  const w = makeWorld(t);
  const { authz } = w;
  const ctxAdmin = w.contextFor('u_admin');
  const ctxEng = w.contextFor('u_eng');
  const ctxObs = w.contextFor('u_obs');

  for (const action of ['read', 'write', 'delete', 'execute', 'approve', 'manage', 'export']) {
    assert.equal(authz.check(ctxAdmin, { type: 'project', id: 'p_a1', action }).allowed, true, `org_admin should ${action}`);
  }
  expectDenied(authz.check(ctxAdmin, { type: 'project', id: 'p_a1', action: 'share' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxAdmin, { type: 'cost', scope: { projectId: 'p_a1' }, action: 'cost' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxAdmin, { type: 'cost', id: 'gce_a1', action: 'read' }), 'authz/forbidden', 403);
  // No cross-org authority: A's admin has no membership in B.
  expectDenied(authz.check(ctxAdmin, { type: 'project', id: 'p_b1' }), 'authz/not-found', 404);
  // Being an admin does not make another user's device readable: devices are user-owned.
  assert.equal(authz.check(ctxAdmin, { type: 'device', id: 'dev_admin' }).allowed, true);
  expectDenied(authz.check(ctxAdmin, { type: 'device', id: 'dev_a' }), 'authz/not-found', 404);

  // engineer: read/write/execute; no export/share.
  for (const action of ['read', 'write', 'execute']) {
    assert.equal(authz.check(ctxEng, { type: 'project', id: 'p_a1', action }).allowed, true, `engineer should ${action}`);
  }
  expectDenied(authz.check(ctxEng, { type: 'project', id: 'p_a1', action: 'export' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxEng, { type: 'project', id: 'p_a1', action: 'share' }), 'authz/forbidden', 403);
  assert.equal(authz.check(ctxEng, { type: 'device', id: 'dev_a' }).allowed, false);

  // u_obs: users.role='org_owner' (legacy trap) but normalized membership role is observer.
  assert.equal(ctxObs.principal.platformRole, 'org_owner');
  assert.equal(authz.check(ctxObs, { type: 'project', id: 'p_a1' }).allowed, true);
  expectDenied(authz.check(ctxObs, { type: 'project', id: 'p_a1', action: 'write' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxObs, { type: 'project', id: 'p_a1', action: 'execute' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxObs, { type: 'project', id: 'p_a1', action: 'export' }), 'authz/forbidden', 403);
  assert.equal(authz.check(ctxObs, { type: 'device', id: 'dev_admin' }).allowed, false);

  // Role matrix sanity.
  assert.equal(roleCan('org_owner', 'share'), true);
  assert.equal(roleCan('org_owner', 'cost'), true);
  assert.equal(roleCan('org_admin', 'share'), false);
  assert.equal(roleCan('org_admin', 'cost'), false);
  assert.equal(roleCan('observer', 'write'), false);
  assert.equal(roleCan('engineer', 'read'), true);
  assert.equal(roleCan('platform_admin', 'read'), false);
  assert.equal(roleCan('not-a-role', 'read'), false);
});

// ---------------------------------------------------------------------------
// 8. archived / deleted / revoked resources
// ---------------------------------------------------------------------------

test('archived projects/workspaces/conversations, revoked devices and deleted memories are denied and filtered', (t) => {
  const w = makeWorld(t);
  const { authz, db } = w;
  const ctxA = w.contextFor('u_a');

  for (const [type, id] of A_ARCHIVED_OR_REVOKED) {
    const result = authz.check(ctxA, { type, id });
    expectDenied(result);
    assert.ok(
      result.code === 'authz/resource-archived' || result.code === 'authz/resource-revoked',
      `expected archived/revoked denial for ${type}:${id}, got ${result.code}`,
    );
  }
  expectDenied(authz.check(ctxA, { type: 'workspace', id: 'w_a_arch' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'project', id: 'p_a_arch' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'project', id: 'p_a_archws' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'conversation', id: 'c_a_arch' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'conversation', id: 'c_a_del' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'prompt', id: 'pr_a_archconv' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'game', id: 'g_a_arch' }), 'authz/resource-archived', 403);
  expectDenied(authz.check(ctxA, { type: 'device', id: 'dev_revoked' }), 'authz/resource-revoked', 403);
  expectDenied(authz.check(ctxA, { type: 'memory', id: 'mem_a_deleted' }), 'authz/resource-revoked', 403);

  const projects = authz.accessibleIds(ctxA, { type: 'project' });
  assert.deepEqual(projects, ['p_a1', 'p_a2']);
  assert.equal(projects.includes('p_a_arch') || projects.includes('p_a_archws'), false);
  assert.equal(authz.accessibleIds(ctxA, { type: 'workspace' }).includes('w_a_arch'), false);
  assert.equal(authz.accessibleIds(ctxA, { type: 'conversation' }).some((id) => ['c_a_arch', 'c_a_del'].includes(id)), false);
  assert.equal(authz.accessibleIds(ctxA, { type: 'prompt' }).includes('pr_a_archconv'), false);
  assert.equal(authz.accessibleIds(ctxA, { type: 'memory' }).includes('mem_a_deleted'), false);
  assert.equal(authz.accessibleIds(ctxA, { type: 'device' }).includes('dev_revoked'), false);

  // Corrupt workspace lifecycle state fails closed (everything workspace-scoped is denied).
  const saved = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'workspace_lifecycle_v1'").get().value_json;
  db.prepare("UPDATE workforce_settings SET value_json = '{not-json' WHERE key = 'workspace_lifecycle_v1'").run();
  assert.equal(authz.check(ctxA, { type: 'project', id: 'p_a1' }).allowed, false);
  assert.equal(authz.check(ctxA, { type: 'workspace', id: 'w_a1' }).allowed, false);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'project' }), []);
  assert.equal(authz.paginateAccessible(ctxA, { type: 'project' }).total, 0);
  db.prepare("UPDATE workforce_settings SET value_json = ? WHERE key = 'workspace_lifecycle_v1'").run(saved);
  assert.equal(authz.check(ctxA, { type: 'project', id: 'p_a1' }).allowed, true);

  // Deleting a role while the workspace is active (role change covered in test 4) also revokes
  // share creation and cost, not just read; re-confirm from a fresh context that access returns.
  const ctxFresh = w.contextFor('u_a');
  assert.equal(authz.check(ctxFresh, { type: 'project', id: 'p_a1', action: 'share' }).allowed, true);
});

// ---------------------------------------------------------------------------
// 9. session lifecycle: idle/absolute expiry, explicit lock, locked_at column
// ---------------------------------------------------------------------------

test('session idle/absolute expiry and lock checks (callback + locked_at column) deny authorization', (t) => {
  const w = makeWorld(t);
  const { authz, accounts, db } = w;

  const s1 = accounts.createSession({ accountId: 'acc_u_a' });
  const ctx1 = authz.authenticateRequest({ headers: { authorization: `Bearer ${s1.token}` } });
  assert.equal(authz.check(ctx1, { type: 'project', id: 'p_a1' }).allowed, true);
  w.advance(30 * MINUTE); // authenticateRequest(resolveSession) slid idle expiry to now + 30m
  expectDenied(authz.check(ctx1, { type: 'project', id: 'p_a1' }), 'session/expired-idle', 401);
  expectCode(() => authz.authenticateRequest({ headers: { authorization: `Bearer ${s1.token}` } }), 'session/expired-idle', 401);

  // Absolute expiry (idle TTL == absolute TTL so absolute is the first check to fire).
  const s2 = accounts.createSession({ accountId: 'acc_u_a', idleTtlMs: 12 * HOUR, absoluteTtlMs: 12 * HOUR });
  const ctx2 = authz.authenticateRequest({ headers: { authorization: `Bearer ${s2.token}` } });
  assert.equal(authz.check(ctx2, { type: 'project', id: 'p_a1' }).allowed, true);
  w.advance(12 * HOUR);
  expectDenied(authz.check(ctx2, { type: 'project', id: 'p_a1' }), 'session/expired-absolute', 401);

  // Optional trusted lock callback (e.g. an in-memory lock store keyed by session id).
  const locked = new Set();
  const locking = new PrincipalAuthorizationService(db, {
    accountMigration: accounts,
    now: w.clock,
    isSessionLocked: (row) => locked.has(row.id),
  });
  const s3 = accounts.createSession({ accountId: 'acc_u_a' });
  const ctx3 = locking.authenticateRequest({ headers: { authorization: `Bearer ${s3.token}` } });
  assert.equal(locking.check(ctx3, { type: 'project', id: 'p_a1' }).allowed, true);
  locked.add(s3.sessionId);
  expectDenied(locking.check(ctx3, { type: 'project', id: 'p_a1' }), 'session/locked', 401);
  locked.delete(s3.sessionId);
  assert.equal(locking.check(ctx3, { type: 'project', id: 'p_a1' }).allowed, true);

  // A throwing lock checker fails closed.
  const throwing = new PrincipalAuthorizationService(db, {
    accountMigration: accounts,
    now: w.clock,
    isSessionLocked: () => { throw new Error('lock store unavailable'); },
  });
  // Listing a session with a failing lock checker also fails closed as locked.
  expectCode(() => throwing.resolveSession(s3.token), 'session/locked', 401);
  expectCode(() => throwing.authenticateRequest({ headers: { authorization: `Bearer ${s3.token}` } }), 'session/locked', 401);

  // Forward compatibility: when the session table gains a locked_at column, a non-null value
  // locks the session on the next call (the core reads the fresh row every time).
  db.exec('ALTER TABLE shall_account_sessions ADD COLUMN locked_at TEXT');
  const s4 = accounts.createSession({ accountId: 'acc_u_a' });
  const ctx4 = authz.authenticateRequest({ headers: { authorization: `Bearer ${s4.token}` } });
  assert.equal(authz.check(ctx4, { type: 'project', id: 'p_a1' }).allowed, true);
  db.prepare('UPDATE shall_account_sessions SET locked_at = ? WHERE id = ?').run(FIXED, s4.sessionId);
  expectDenied(authz.check(ctx4, { type: 'project', id: 'p_a1' }), 'session/locked', 401);
  db.prepare('UPDATE shall_account_sessions SET locked_at = NULL WHERE id = ?').run(s4.sessionId);
  assert.equal(authz.check(ctx4, { type: 'project', id: 'p_a1' }).allowed, true);
});

// ---------------------------------------------------------------------------
// 10. execution target coherence
// ---------------------------------------------------------------------------

test('execution target: projectId must match the authorized workspace and named children must match that project', (t) => {
  const w = makeWorld(t);
  const { authz, grants } = w;
  const ctxA = w.contextFor('u_a');
  const ctxEng = w.contextFor('u_eng');
  const ctxObs = w.contextFor('u_obs');
  const ctxB = w.contextFor('u_b');

  const ok = authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1' });
  assert.equal(ok.allowed, true);
  assert.equal(ok.workspaceId, 'w_a1');
  assert.equal(ok.projectId, 'p_a1');

  // Both workspaces are authorized for A, but the project belongs to w_a2 — mismatch refuses.
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a2' }),
    'authz/project-workspace-mismatch', 409,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a2', projectId: 'p_a1' }),
    'authz/project-workspace-mismatch', 409,
  );
  expectCode(() => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_missing' }), 'authz/not-found', 404);
  expectCode(() => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_missing', projectId: 'p_a1' }), 'authz/project-workspace-mismatch', 409);
  expectCode(() => authz.assertExecutionTarget(ctxA, { projectId: 'p_a1' }), 'authz/invalid-request', 400);
  expectCode(() => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1' }), 'authz/invalid-request', 400);

  // Archived project / archived workspace targets are refused.
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a_arch' }),
    'authz/resource-archived', 403,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a_arch', projectId: 'p_a_archws' }),
    'authz/resource-archived', 403,
  );

  // Role checks apply to execution as well; observer is a member but may not execute.
  assert.equal(authz.assertExecutionTarget(ctxEng, { workspaceId: 'w_a1', projectId: 'p_a1' }).allowed, true);
  expectCode(() => authz.assertExecutionTarget(ctxObs, { workspaceId: 'w_a1', projectId: 'p_a1' }), 'authz/forbidden', 403);

  // B may not use A's workspace without a share ...
  expectCode(() => authz.assertExecutionTarget(ctxB, { workspaceId: 'w_a1', projectId: 'p_a1' }), 'authz/not-found', 404);
  // ... a read-only shared workspace still cannot execute ...
  grants.push({ accountId: 'acc_u_b', resourceType: 'workspace', resourceId: 'w_a1', actions: ['read'] });
  assert.equal(authz.check(ctxB, { type: 'workspace', id: 'w_a1' }).allowed, true);
  expectCode(() => authz.assertExecutionTarget(ctxB, { workspaceId: 'w_a1', projectId: 'p_a1' }), 'authz/not-found', 404);
  // ... an explicit execute grant lets B execute only inside that shared workspace.
  grants[0].actions = ['read', 'execute'];
  assert.equal(authz.assertExecutionTarget(ctxB, { workspaceId: 'w_a1', projectId: 'p_a1' }).allowed, true);
  expectCode(
    () => authz.assertExecutionTarget(ctxB, { workspaceId: 'w_a1', projectId: 'p_a2' }),
    'authz/project-workspace-mismatch', 409,
  );
  grants.length = 0;

  // Child coherence: prompt/conversation/game must belong to the same project.
  assert.equal(
    authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', promptId: 'pr_a1', conversationId: 'c_a1', gameId: 'g_a1' }).allowed,
    true,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', promptId: 'pr_a2' }),
    'authz/execution-target-mismatch', 409,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', conversationId: 'c_a2' }),
    'authz/execution-target-mismatch', 409,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', gameId: 'g_a2' }),
    'authz/execution-target-mismatch', 409,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', promptId: 'pr_a2', conversationId: 'c_a1' }),
    'authz/execution-target-mismatch', 409,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', promptId: 'pr_a_archconv' }),
    'authz/resource-archived', 403,
  );
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', promptId: 'no_such_prompt' }),
    'authz/not-found', 404,
  );
  // A prompt in the right project but a different conversation than the one named: mismatch.
  expectCode(
    () => authz.assertExecutionTarget(ctxA, { workspaceId: 'w_a1', projectId: 'p_a1', promptId: 'pr_a1', conversationId: 'c_a2' }),
    'authz/execution-target-mismatch', 409,
  );
});

// ---------------------------------------------------------------------------
// 11. search aggregates
// ---------------------------------------------------------------------------

test('search aggregate: searchScope/filter only expose authorized items and paginate filters before counting', (t) => {
  const w = makeWorld(t);
  const { authz } = w;
  const ctxA = w.contextFor('u_a');
  const ctxB = w.contextFor('u_b');

  const scopeA = authz.searchScope(ctxA);
  assert.deepEqual(scopeA.workspaceIds, ['w_a1', 'w_a2']);
  assert.deepEqual(scopeA.projectIds, ['p_a1', 'p_a2']);
  assert.deepEqual(scopeA.promptIds, ['pr_a1', 'pr_a_plain', 'pr_a2'].sort());
  assert.deepEqual(scopeA.deviceIds, ['dev_a']);
  for (const key of Object.keys(scopeA)) {
    assert.equal(scopeA[key].some((id) => id.includes('_b') || id.includes('p_b') || id.includes('w_b')), false, `${key} leaked B ids`);
  }
  assert.equal(scopeA.projectIds.includes('p_b1'), false);
  assert.equal(scopeA.workspaceIds.includes('w_b1'), false);

  const mixed = [
    { type: 'project', id: 'p_a1', label: 'A project' },
    { type: 'project', id: 'p_b1', label: 'B project' },
    { type: 'queue', id: 'pr_a1', label: 'A queue item' },
    { type: 'queue', id: 'pr_b1', label: 'B queue item' },
    { type: 'workspace', id: 'w_a1', label: 'A workspace' },
    { type: 'workspace', id: 'w_b1', label: 'B workspace' },
    { type: 'approval', id: 'ap_a_proj', label: 'A approval' },
    { type: 'approval', id: 'ap_b1', label: 'B approval' },
    { type: 'device', id: 'dev_a', label: 'A device' },
    { type: 'device', id: 'dev_b', label: 'B device' },
    { type: 'memory', id: 'mem_a_proj', label: 'A memory' },
    { type: 'memory', id: 'mem_b_proj', label: 'B memory' },
    { type: 'project', id: 'p_a_arch', label: 'A archived' },
    { type: 'project', id: 'p_a_missing', label: 'missing' },
    { type: 'bogus', id: 'p_a1', label: 'unknown type' },
    null,
    'not-an-object',
  ];
  const filtered = authz.filterSearchResults(ctxA, mixed);
  assert.deepEqual(
    [...new Set(filtered.map((item) => `${item.type}:${item.id}`))].sort(),
    ['approval:ap_a_proj', 'device:dev_a', 'memory:mem_a_proj', 'project:p_a1', 'queue:pr_a1', 'workspace:w_a1'],
  );
  assert.equal(filtered.every((item) => !`${item.id}`.includes('_b')), true);

  const filteredB = authz.filterSearchResults(ctxB, mixed);
  assert.equal(filteredB.some((item) => ['p_a1', 'pr_a1', 'w_a1', 'ap_a_proj', 'dev_a', 'mem_a_proj'].includes(item.id)), false);
  assert.equal(filteredB.length, 6, 'B sees only its own six items');

  const page = authz.paginateSearchResults(ctxA, mixed, { limit: 2, offset: 1 });
  assert.equal(page.type, 'search');
  assert.equal(page.total, filtered.length, 'total is the count AFTER authorization filtering');
  assert.equal(page.limit, 2);
  assert.equal(page.offset, 1);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.items, filtered.slice(1, 3));
  const last = authz.paginateSearchResults(ctxA, mixed, { limit: 2, offset: filtered.length });
  assert.deepEqual(last.items, []);
  assert.equal(last.total, filtered.length);
  assert.equal(last.hasMore, false);

  expectCode(() => authz.searchScope(ctxA, { action: 'write' }), 'authz/invalid-request', 400);
  expectCode(() => authz.filterSearchResults(ctxA, 'not-an-array'), 'authz/invalid-request', 400);
  expectCode(() => authz.filterSearchResults(ctxA, mixed, { action: 'write' }), 'authz/invalid-request', 400);

  // Search authorization itself is only the gate; item filtering still uses readable sets.
  assert.equal(authz.check(ctxA, { type: 'search' }).allowed, true);
  assert.equal(authz.check(ctxB, { type: 'search' }).allowed, true);
  expectCode(() => authz.check(ctxA, { type: 'search', action: 'write' }), 'authz/invalid-request', 400);
});

// ---------------------------------------------------------------------------
// 12. cost + export capabilities
// ---------------------------------------------------------------------------

test('cost/export use the parent chain and owner-only capability: cost_records without ownership is denied', (t) => {
  const w = makeWorld(t);
  const { authz, grants } = w;
  const ctxA = w.contextFor('u_a');
  const ctxAdmin = w.contextFor('u_admin');
  const ctxB = w.contextFor('u_b');

  assert.equal(authz.countAccessible(ctxA, { type: 'cost', action: 'cost' }), 2);
  assert.deepEqual(authz.accessibleIds(ctxA, { type: 'cost', action: 'cost' }), ['gce_a1', 'gce_a2']);
  assert.deepEqual(
    authz.paginateAccessible(ctxA, { type: 'cost', action: 'cost' }).items.map((r) => r.id).sort(),
    ['gce_a1', 'gce_a2'],
  );
  assert.equal(authz.countAccessible(ctxB, { type: 'cost', action: 'cost' }), 1);

  assert.equal(authz.check(ctxA, { type: 'cost', id: 'gce_a1', action: 'read' }).allowed, true);
  for (const scope of [
    { projectId: 'p_a1' }, { workspaceId: 'w_a1' }, { gameId: 'g_a1' }, { conversationId: 'c_a1' }, { organizationId: 'o_a' },
  ]) {
    assert.equal(authz.check(ctxA, { type: 'cost', scope, action: 'cost' }).allowed, true, `owner cost scope ${JSON.stringify(scope)}`);
  }

  expectDenied(authz.check(ctxAdmin, { type: 'cost', id: 'gce_a1', action: 'read' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxAdmin, { type: 'cost', scope: { projectId: 'p_a1' }, action: 'cost' }), 'authz/forbidden', 403);
  expectDenied(authz.check(ctxB, { type: 'cost', id: 'gce_a1', action: 'read' }), 'authz/not-found', 404);
  expectDenied(authz.check(ctxA, { type: 'cost', scope: { projectId: 'p_b1' }, action: 'cost' }), 'authz/not-found', 404);
  expectDenied(authz.check(ctxA, { type: 'cost', scope: { organizationId: 'o_b' }, action: 'cost' }), 'authz/not-found', 404);

  expectCode(() => authz.authorize(ctxA, { type: 'cost' }), 'authz/scope-required', 400);
  expectCode(() => authz.authorize(ctxA, { type: 'cost', id: 'cr_global', action: 'read' }), 'authz/unscoped-resource', 403);
  expectCode(() => authz.authorize(ctxA, { type: 'cost', scope: { projectId: 'p_a1' }, action: 'write' }), 'authz/invalid-request', 400);

  // Read-only workspace share does not imply cost visibility.
  grants.push({ accountId: 'acc_u_b', resourceType: 'workspace', resourceId: 'w_a1', actions: ['read'] });
  expectDenied(authz.check(ctxB, { type: 'cost', scope: { projectId: 'p_a1' }, action: 'cost' }), 'authz/not-found', 404);
  expectDenied(authz.check(ctxB, { type: 'cost', id: 'gce_a1', action: 'read' }), 'authz/not-found', 404);

  // Export is an action on the source resource, checked through its own parent chain.
  assert.equal(authz.check(ctxA, { type: 'project', id: 'p_a1', action: 'export' }).allowed, true);
  assert.equal(authz.check(ctxAdmin, { type: 'project', id: 'p_a1', action: 'export' }).allowed, true);
  expectDenied(authz.check(w.contextFor('u_eng'), { type: 'project', id: 'p_a1', action: 'export' }), 'authz/forbidden', 403);
  assert.equal(authz.check(ctxA, { type: 'export', action: 'export', scope: { type: 'project', id: 'p_a1' } }).allowed, true);
  assert.equal(authz.check(ctxA, { type: 'export', scope: { type: 'conversation', id: 'c_a1' } }).allowed, true);
  expectCode(() => authz.authorize(ctxA, { type: 'export', action: 'export' }), 'authz/scope-required', 400);
  assert.equal(authz.check(ctxB, { type: 'export', action: 'export', scope: { type: 'project', id: 'p_a1' } }).allowed, false);
  assert.equal(authz.check(ctxB, { type: 'project', id: 'p_a1', action: 'export' }).allowed, false);
  // An explicit export grant makes it allowed; read-only does not.
  grants[0].actions = ['read', 'export'];
  assert.equal(authz.check(ctxB, { type: 'export', action: 'export', scope: { type: 'project', id: 'p_a1' } }).allowed, true);
});

// ---------------------------------------------------------------------------
// 13. restricted legacy bootstrap helper
// ---------------------------------------------------------------------------

test('legacy bootstrap helper needs the explicit purpose + existing active org_owner; it is read-only and writes nothing', (t) => {
  const w = makeWorld(t);
  const { authz, db } = w;

  const snapshot = () => ({
    users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    accounts: db.prepare('SELECT COUNT(*) c FROM shall_accounts').get().c,
    memberships: db.prepare('SELECT COUNT(*) c FROM shall_account_memberships').get().c,
    roles: db.prepare('SELECT COUNT(*) c FROM shall_account_membership_roles').get().c,
    sessions: db.prepare('SELECT COUNT(*) c FROM shall_account_sessions').get().c,
    organizations: db.prepare('SELECT COUNT(*) c FROM organizations').get().c,
    workspaces: db.prepare('SELECT COUNT(*) c FROM workspaces').get().c,
  });
  const before = snapshot();

  // No explicit purpose / wrong literal => denied, nothing created.
  expectCode(() => authz.legacyBootstrapContext({ ownerUserId: 'u_a' }), 'authz/legacy-bootstrap-denied', 403);
  expectCode(() => authz.legacyBootstrapContext({ ownerUserId: 'u_a', purpose: 'legacy' }), 'authz/legacy-bootstrap-denied', 403);
  expectCode(() => authz.legacyBootstrapContext({ ownerUserId: 'u_a', purpose: true }), 'authz/legacy-bootstrap-denied', 403);
  expectCode(
    () => authz.legacyBootstrapContext({ ownerUserId: 'u_admin', purpose: LEGACY_MIGRATION_EXPLICIT }),
    'authz/legacy-bootstrap-denied', 403,
  );
  // u_obs has users.role org_owner but no legacy org_owner org_members row: denied.
  expectCode(
    () => authz.legacyBootstrapContext({ ownerUserId: 'u_obs', purpose: LEGACY_MIGRATION_EXPLICIT }),
    'authz/legacy-bootstrap-denied', 403,
  );
  expectCode(
    () => authz.legacyBootstrapContext({ ownerUserId: 'u_missing', purpose: LEGACY_MIGRATION_EXPLICIT }),
    'authz/legacy-bootstrap-denied', 403,
  );

  const legacy = authz.legacyBootstrapContext({ ownerUserId: 'u_a', purpose: LEGACY_MIGRATION_EXPLICIT });
  assert.equal(legacy.kind, 'legacy-bootstrap');
  assert.equal(legacy.accountId, 'acc_u_a');
  assert.equal(legacy.userId, 'u_a');
  assert.equal(legacy.purpose, LEGACY_MIGRATION_EXPLICIT);
  assert.equal(Object.isFrozen(legacy), true);

  // Read-only and only through the owner's own normalized memberships.
  assert.equal(authz.check(legacy, { type: 'project', id: 'p_a1' }).allowed, true);
  assert.equal(authz.check(legacy, { type: 'project', id: 'p_a2' }).allowed, true);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_a1', action: 'write' }), 'authz/legacy-read-only', 403);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_a1', action: 'execute' }), 'authz/legacy-read-only', 403);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_a1', action: 'export' }), 'authz/legacy-read-only', 403);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_a1', action: 'share' }), 'authz/legacy-read-only', 403);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_b1' }), 'authz/not-found', 404);
  expectDenied(authz.check(legacy, { type: 'device', id: 'dev_admin' }), 'authz/not-found', 404);

  // A hand-forged legacy context still has to pass the same DB checks on every call.
  expectCode(
    () => authz.authorize({ kind: 'legacy-bootstrap', purpose: 'anything', accountId: 'acc_u_a', userId: 'u_a' }, { type: 'project', id: 'p_a1' }),
    'authz/legacy-bootstrap-denied', 403,
  );
  // A plain sessionless principal object never falls back to legacy bootstrap.
  expectCode(
    () => authz.authorize({ principal: { accountId: 'acc_u_a', userId: 'u_a', role: 'org_owner' } }, { type: 'project', id: 'p_a1' }),
    'authz/context-required', 401,
  );

  // Membership/role revocation also applies to the legacy context (no implicit ownership).
  const membershipId = db.prepare("SELECT id FROM shall_account_memberships WHERE account_id = 'acc_u_a' AND organization_id = 'o_a'").get().id;
  db.prepare("DELETE FROM shall_account_membership_roles WHERE membership_id = ? AND role = 'org_owner'").run(membershipId);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_a1' }), 'authz/forbidden', 403);
  db.prepare("INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?, 'org_owner', ?)").run(membershipId, FIXED);
  assert.equal(authz.check(legacy, { type: 'project', id: 'p_a1' }).allowed, true);
  db.prepare("UPDATE shall_account_memberships SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE id = ?").run(FIXED, FIXED, membershipId);
  expectDenied(authz.check(legacy, { type: 'project', id: 'p_a1' }), 'authz/not-found', 404);
  db.prepare("UPDATE shall_account_memberships SET status = 'active', revoked_at = NULL, updated_at = ? WHERE id = ?").run(FIXED, membershipId);

  // After suspending the legacy owner the helper refuses to mint a context at all.
  db.prepare("UPDATE users SET status = 'suspended' WHERE id = 'u_a'").run();
  expectCode(
    () => authz.legacyBootstrapContext({ ownerUserId: 'u_a', purpose: LEGACY_MIGRATION_EXPLICIT }),
    'authz/legacy-bootstrap-denied', 403,
  );
  db.prepare("UPDATE users SET status = 'active' WHERE id = 'u_a'").run();

  // None of the helper/authorize calls created a user, account, membership, role or session.
  assert.deepEqual(snapshot(), before);
});

test('legacy bootstrap helper on an empty database never creates a first-user admin', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-principal-authz-empty-'));
  const db = openStore(join(dir, 'store.db'));
  t.after(() => { try { db.close(); } catch { /* closed */ } rmSync(dir, { recursive: true, force: true }); });
  migrate(db);
  const accounts = new AccountMigrationService(db, { now: () => new Date(FIXED) });
  const authz = new PrincipalAuthorizationService(db, { accountMigration: accounts, now: () => new Date(FIXED) });

  for (const ownerUserId of ['u_first', 'u_admin', '']) {
    expectCode(
      () => authz.legacyBootstrapContext({ ownerUserId, purpose: LEGACY_MIGRATION_EXPLICIT }),
      'authz/legacy-bootstrap-denied', 403,
    );
  }
  for (const table of ['users', 'shall_accounts', 'shall_account_memberships', 'shall_account_membership_roles', 'shall_account_sessions']) {
    assert.equal(db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c, 0, `${table} must stay empty`);
  }
  expectCode(() => authz.authenticateRequest({ headers: {} }), 'session/missing', 401);
});

// ---------------------------------------------------------------------------
// 14. API validation / small contracts
// ---------------------------------------------------------------------------

test('API validation: request shape, non-throwing check, exports and no trust in a bare principal', (t) => {
  const w = makeWorld(t);
  const { authz } = w;
  const ctxA = w.contextFor('u_a');

  assert.ok(AUTHZ_ACTIONS.includes('read'));
  for (const type of ['workspace', 'project', 'conversation', 'prompt', 'queue', 'game', 'artifact',
    'approval', 'device', 'memory', 'search', 'cost', 'export']) {
    assert.ok(AUTHZ_RESOURCE_TYPES.includes(type), `AUTHZ_RESOURCE_TYPES must include ${type}`);
  }
  assert.ok(AUTHZ_SHAREABLE_RESOURCE_TYPES.includes('workspace'));
  assert.equal(AUTHZ_SHAREABLE_RESOURCE_TYPES.includes('approval'), false);
  assert.equal(AUTHZ_SHAREABLE_RESOURCE_TYPES.includes('cost'), false);
  assert.equal(Object.isFrozen(AUTHZ_ROLE_ACTIONS), true);

  expectCode(() => authz.authorize(ctxA, { type: 'project', id: 'p_a1', action: 'teleport' }), 'authz/invalid-request', 400);
  expectCode(() => authz.authorize(ctxA, { type: 'nonsense', id: 'p_a1' }), 'authz/invalid-request', 400);
  expectCode(() => authz.authorize(ctxA, { type: 'project' }), 'authz/invalid-request', 400);
  expectCode(() => authz.authorize(ctxA, { type: 'project', id: '' }), 'authz/invalid-request', 400);
  expectCode(() => authz.authorize(ctxA, null), 'authz/invalid-request', 400);

  expectCode(() => authz.paginateAccessible(ctxA, { type: 'project', limit: 0 }), 'authz/invalid-request', 400);
  expectCode(() => authz.paginateAccessible(ctxA, { type: 'project', limit: 501 }), 'authz/invalid-request', 400);
  expectCode(() => authz.paginateAccessible(ctxA, { type: 'project', offset: -1 }), 'authz/invalid-request', 400);
  expectCode(() => authz.paginateAccessible(ctxA, { type: 'project', limit: 1.5 }), 'authz/invalid-request', 400);
  expectCode(() => authz.paginateAccessible(ctxA, { type: 'search' }), 'authz/invalid-request', 400);
  expectCode(() => authz.paginateAccessible(ctxA, { type: 'export' }), 'authz/invalid-request', 400);
  expectCode(() => authz.paginateAccessible(ctxA, { type: 'project', action: 'teleport' }), 'authz/invalid-request', 400);
  expectCode(() => authz.accessibleIds(ctxA, { type: 'search' }), 'authz/invalid-request', 400);
  expectCode(() => authz.accessibleIds(ctxA, { type: 'export' }), 'authz/invalid-request', 400);

  const empty = authz.paginateAccessible(ctxA, { type: 'project', limit: 50, offset: 500 });
  assert.deepEqual(empty.items, []);
  assert.equal(empty.total, 2);
  assert.equal(empty.hasMore, false);

  // check() never throws for authorization denials ...
  const ctxEng = w.contextFor('u_eng');
  const denied = authz.check(ctxEng, { type: 'project', id: 'p_a1', action: 'share' });
  assert.equal(denied.allowed, false);
  assert.equal(denied.code, 'authz/forbidden');
  assert.equal(denied.status, 403);
  // ... but throws for bad API input, like authorize().
  expectCode(() => authz.check(ctxA, { type: 'project', id: '', action: 'read' }), 'authz/invalid-request', 400);

  assert.equal(authz.can(ctxA, { type: 'project', id: 'p_a1' }), true);
  assert.equal(authz.can(ctxA, { type: 'project', id: 'p_b1' }), false);
  assert.equal(authz.can(ctxA, { type: 'project', id: 'p_a1', action: 'share' }), true);

  // Full success decision shape.
  assert.deepEqual(authz.authorize(ctxA, { type: 'project', id: 'p_a1' }), { allowed: true, type: 'project', id: 'p_a1', action: 'read' });
  assert.equal(authz.authorize(ctxA, { type: 'project', id: 'p_a1' }).allowed, true);

  // No share provider means no shares at all (closed by default).
  const closed = new PrincipalAuthorizationService(w.db, { accountMigration: w.accounts, now: w.clock });
  assert.equal(closed.check(ctxA, { type: 'project', id: 'p_b1' }).allowed, false);
  assert.equal(closed.check(ctxA, { type: 'project', id: 'p_a1' }).allowed, true);

  // A throwing share provider fails closed (no share grant is honoured).
  w.grants.push({ accountId: 'acc_u_b', resourceType: 'workspace', resourceId: 'w_a1', actions: ['read'] });
  const failingProvider = new PrincipalAuthorizationService(w.db, {
    accountMigration: w.accounts,
    now: w.clock,
    shareProvider: () => { throw new Error('share lookup unavailable'); },
  });
  assert.equal(failingProvider.check(w.contextFor('u_b'), { type: 'project', id: 'p_a1' }).allowed, false);
});

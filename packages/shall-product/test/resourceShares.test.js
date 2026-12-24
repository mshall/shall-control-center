// V6.4 §5 explicit per-resource account shares — synthetic fixtures on a REAL migrated
// temp SQLite store (migrations 0001..0064). No store is mocked. No HTTP/app.js change is
// involved in this workstream.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, migrate } from '@shall/shall-store';
import { AccountMigrationService } from '../src/accountMigration.js';
import {
  PrincipalAuthorizationService,
  PrincipalAuthorizationError,
  AUTHZ_ACTIONS,
  AUTHZ_SHAREABLE_RESOURCE_TYPES,
} from '../src/principalAuthorization.js';
import {
  ResourceShareService,
  ResourceShareError,
  RESOURCE_SHARE_RESOURCE_TYPES,
  RESOURCE_SHARE_ACTIONS,
  RESOURCE_SHARE_TABLES,
} from '../src/resourceShares.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../shall-store/migrations/', import.meta.url));
const MIGRATION_0064 = '0064_v64_resource_shares';
const FIXED = '2026-12-22T09:00:00.000Z';
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const USERS = ['u_owner', 'u_admin', 'u_eng', 'u_b', 'u_d', 'u_legacy_trap', 'u_susp', 'u_c'];
const accountId = (userId) => `acc_${userId}`;

// ---------------------------------------------------------------------------
// real temp SQLite + real migrations
// ---------------------------------------------------------------------------

function tempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-resource-shares-'));
  const db = openStore(join(dir, 'store.db'));
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir };
}

/** Apply the real SQL files through lastVersion and record them like migrate() does. */
function applyMigrationsThrough(db, lastVersion) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (version > lastVersion) break;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
      ran.push(version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return ran;
}

function seedWorld(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t1','one','Tenant One'), ('t2','two','Tenant Two');
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u_owner','t1','owner@synthetic.invalid','Owner','org_owner','active'),
      ('u_admin','t1','admin@synthetic.invalid','Admin','org_admin','active'),
      ('u_eng','t1','eng@synthetic.invalid','Engineer','engineer','active'),
      ('u_b','t1','b@synthetic.invalid','B Owner','org_owner','active'),
      ('u_d','t1','d@synthetic.invalid','D Observer','observer','active'),
      ('u_legacy_trap','t1','trap@synthetic.invalid','Role Trap','org_owner','active'),
      ('u_susp','t1','susp@synthetic.invalid','Suspended','engineer','suspended'),
      ('u_c','t2','c@synthetic.invalid','C Owner','org_owner','active');
    INSERT INTO organizations (id, tenant_id, name) VALUES
      ('o_a','t1','Org A'), ('o_b','t1','Org B'), ('o_c','t2','Org C');
    -- u_legacy_trap has users.role = org_owner but its normalized membership is observer.
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o_a','u_owner','org_owner'), ('o_a','u_admin','org_admin'), ('o_a','u_eng','engineer'),
      ('o_a','u_legacy_trap','observer'), ('o_a','u_susp','engineer'),
      ('o_b','u_b','org_owner'), ('o_b','u_d','observer'), ('o_c','u_c','org_owner');
    INSERT INTO workspaces (id, org_id, name) VALUES
      ('w_a1','o_a','A One'), ('w_a2','o_a','A Two'), ('w_a_arch','o_a','A Archived'),
      ('w_b1','o_b','B One'), ('w_c1','o_c','C One');
    INSERT INTO projects (id, workspace_id, name, kind, status) VALUES
      ('p_a1','w_a1','A Project 1','greenfield','active'),
      ('p_a2','w_a2','A Project 2','greenfield','active'),
      ('p_a_arch','w_a1','A Archived Project','greenfield','archived'),
      ('p_b1','w_b1','B Project 1','greenfield','active'),
      ('p_c1','w_c1','C Project 1','greenfield','active');
    INSERT INTO conversations (id, project_id, archived, deleted_at) VALUES
      ('c_a1','p_a1',0,NULL), ('c_a_arch','p_a1',1,NULL), ('c_a_del','p_a1',0,'${FIXED}'),
      ('c_a2','p_a2',0,NULL), ('c_b1','p_b1',0,NULL), ('c_c1','p_c1',0,NULL);
    INSERT INTO prompt_runs (id, project_id, conversation_id, prompt_text) VALUES
      ('pr_a1','p_a1','c_a1','A prompt one'),
      ('pr_a_plain','p_a1',NULL,'A prompt plain'),
      ('pr_a_archconv','p_a1','c_a_arch','A prompt archived conversation'),
      ('pr_a2','p_a2',NULL,'A prompt two'),
      ('pr_a_archproj','p_a_arch',NULL,'A prompt archived project'),
      ('pr_b1','p_b1','c_b1','B prompt'),
      ('pr_c1','p_c1','c_c1','C prompt');
    INSERT INTO game_projects (id, project_id, name, concept, status, created_at, updated_at) VALUES
      ('g_a1','p_a1','A Game','concept','concept','${FIXED}','${FIXED}'),
      ('g_a_arch','p_a1','A Archived Game','concept','archived','${FIXED}','${FIXED}'),
      ('g_a2','p_a2','A Game Two','concept','concept','${FIXED}','${FIXED}'),
      ('g_b1','p_b1','B Game','concept','concept','${FIXED}','${FIXED}'),
      ('g_c1','p_c1','C Game','concept','concept','${FIXED}','${FIXED}');
    INSERT INTO artifacts (id, project_id, prompt_id, title) VALUES
      ('art_a1','p_a1','pr_a1','Art A1'),
      ('art_a_prompt_only',NULL,'pr_a1','Art prompt only'),
      ('art_a_orphan',NULL,NULL,'Art orphan'),
      ('art_a_mismatch','p_a1','pr_b1','Art mismatch'),
      ('art_a2','p_a2',NULL,'Art A2'),
      ('art_b1','p_b1',NULL,'Art B1'),
      ('art_c1','p_c1',NULL,'Art C1');
    INSERT INTO devices (id, user_id, name, state, revoked_at) VALUES
      ('dev_owner','u_owner','Owner Device','online',NULL),
      ('dev_admin','u_admin','Admin Device','online',NULL),
      ('dev_b','u_b','B Device','online',NULL),
      ('dev_revoked','u_owner','Revoked Device','revoked','${FIXED}'),
      ('dev_c','u_c','C Device','online',NULL);
    INSERT INTO repositories (id, project_id, name, url) VALUES
      ('repo_a1','p_a1','repo-a1','https://example.invalid/repo-a1');
  `);

  const insertMemory = db.prepare(`INSERT INTO memory_entries
    (id, project_id, scope, scope_ref, title, content, kind, status, created_by)
    VALUES (?, ?, ?, ?, ?, ?, 'explicit_owner_instruction', ?, ?)`);
  const memories = [
    ['mem_a_proj', 'p_a1', 'project', null, 'approved', 'u_owner'],
    ['mem_a_personal', null, 'personal', null, 'approved', 'u_owner'],
    ['mem_a_ws', null, 'workspace', 'w_a1', 'approved', 'u_owner'],
    ['mem_a_org', null, 'organization', 'o_a', 'approved', 'u_owner'],
    ['mem_a_conv', null, 'conversation', 'c_a1', 'approved', 'u_owner'],
    ['mem_a_repo', null, 'repository', 'repo_a1', 'approved', 'u_owner'],
    ['mem_a_deleted', 'p_a1', 'project', null, 'deleted', 'u_owner'],
    ['mem_admin_personal', null, 'personal', null, 'approved', 'u_admin'],
    ['mem_b_personal', null, 'personal', null, 'approved', 'u_b'],
    ['mem_c_personal', null, 'personal', null, 'approved', 'u_c'],
  ];
  for (const [id, projectId, scope, scopeRef, status, createdBy] of memories) {
    insertMemory.run(id, projectId, scope, scopeRef, `title ${id}`, `body ${id}`, status, createdBy);
  }

  // The workspace archive marker (w_a_arch archived; the rest active).
  db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)').run(
    'workspace_lifecycle_v1',
    JSON.stringify({ archived: { w_a_arch: { archivedAt: FIXED, archivedBy: 'u_owner' } } }),
    FIXED,
  );
}

function makeWorld(t) {
  const { db } = tempStore(t);
  let nowMs = Date.parse(FIXED);
  const clock = () => new Date(nowMs);
  migrate(db);
  seedWorld(db);
  const accounts = new AccountMigrationService(db, { now: clock });
  for (const userId of USERS) accounts.ensureAccountForUser(userId);
  const shares = new ResourceShareService(db, { now: clock });
  const authz = new PrincipalAuthorizationService(db, { accountMigration: accounts, now: clock, shareProvider: shares.shareProvider });
  function contextFor(userId) {
    const created = accounts.createSession({
      accountId: accountId(userId),
      idleTtlMs: 24 * HOUR,
      absoluteTtlMs: 24 * HOUR,
    });
    return authz.authenticateRequest({ headers: { authorization: `Bearer ${created.token}` } });
  }
  return {
    db, accounts, shares, authz, clock,
    now: () => nowMs,
    advance(ms) { nowMs += ms; },
    contextFor,
  };
}

function expectShareCode(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ResourceShareError, `expected ResourceShareError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

function expectAuthzCode(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PrincipalAuthorizationError, `expected PrincipalAuthorizationError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

const baseCreate = (overrides = {}) => ({
  actorAccountId: accountId('u_owner'),
  accountId: accountId('u_b'),
  resourceType: 'workspace',
  resourceId: 'w_a1',
  actions: ['read'],
  ...overrides,
});

// ---------------------------------------------------------------------------
// 1. migration
// ---------------------------------------------------------------------------

test('0064 share migration is applied, creates the share/audit schema and re-runs safely', (t) => {
  const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  assert.ok(files.includes('0064_v64_resource_shares.sql'));
  assert.equal(files.at(-1), '0071_v8_marketplace_favorites_collections.sql');
  assert.equal(files.filter((file) => file.startsWith('0064_')).length, 1);
  assert.equal(files.length, 70);

  const { db } = tempStore(t);
  const ran = migrate(db);
  assert.equal(ran.at(-1), '0071_v8_marketplace_favorites_collections');
  assert.ok(ran.includes(MIGRATION_0064));
  assert.equal(ran.length, 70);
  for (const table of RESOURCE_SHARE_TABLES) {
    assert.ok(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `missing table ${table}`);
  }
  const columns = db.prepare('PRAGMA table_info(shall_resource_shares)').all().map((row) => row.name);
  for (const column of ['id', 'tenant_id', 'account_id', 'resource_type', 'resource_id', 'actions_json', 'expires_at', 'revoked_at', 'created_by', 'created_at']) {
    assert.ok(columns.includes(column), `missing column ${column}`);
  }
  const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_shall_resource_share%' ORDER BY name").all().map((row) => row.name);
  assert.equal(triggers.length, 7, `expected 7 share triggers, got ${triggers.join(', ')}`);
  assert.ok(triggers.includes('trg_shall_resource_shares_revoke_only'));
  assert.ok(triggers.includes('trg_shall_resource_share_audit_no_update'));

  assert.deepEqual(migrate(db), [], 'second migrate() must be a no-op');
  const sql = readFileSync(join(MIGRATIONS_DIR, '0064_v64_resource_shares.sql'), 'utf8');
  db.exec(sql); // raw SQL re-run: every statement is IF NOT EXISTS
  db.exec(sql);
  assert.deepEqual(migrate(db), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n), 0);
  assert.equal(Number(db.prepare('SELECT COUNT(*) AS n FROM shall_resource_share_audit').get().n), 0);
});

test('0064 upgrades a 0063 store in place without rewriting pre-existing rows', (t) => {
  const { db } = tempStore(t);
  const pre = applyMigrationsThrough(db, '0063_v65_goals');
  assert.equal(pre.length, 63);
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES ('t_pre','pre','Pre Tenant');
    INSERT INTO organizations (id, tenant_id, name) VALUES ('o_pre','t_pre','Pre Org');
    INSERT INTO workspaces (id, org_id, name) VALUES ('w_pre','o_pre','Pre Workspace');
    INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p_pre','w_pre','Pre Project','greenfield');
  `);
  const countTables = ['tenants', 'organizations', 'workspaces', 'projects', 'audit_events', 'schema_migrations'];
  const counts = () => Object.fromEntries(countTables.map((table) => [table, Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n)]));
  const before = counts();
  const ran = migrate(db);
  assert.deepEqual(ran, [MIGRATION_0064, '0065_v64_ownership_columns', '0066_v64_template_ownership', '0067_v66_schedules', '0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);
  assert.deepEqual(counts(), { ...before, schema_migrations: before.schema_migrations + 7 });
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(Number(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = '0063_v65_goals'").get().n), 1);
  for (const table of RESOURCE_SHARE_TABLES) {
    assert.ok(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `missing table ${table}`);
  }
});

// ---------------------------------------------------------------------------
// 2. DB-level invariants
// ---------------------------------------------------------------------------

test('share/audit triggers enforce one-way revocation, append-only audit and strict actions', (t) => {
  const w = makeWorld(t);
  const share = w.shares.createShare(baseCreate());
  const insertShare = (id, overrides = {}) => w.db.prepare(`INSERT INTO shall_resource_shares
    (id, tenant_id, account_id, resource_type, resource_id, actions_json, expires_at, revoked_at, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    id, 't1', overrides.accountId ?? accountId('u_b'), overrides.resourceType ?? 'workspace',
    overrides.resourceId ?? 'w_a2', overrides.actions ?? '["read"]', overrides.expiresAt ?? null,
    overrides.revokedAt ?? null, overrides.createdBy ?? accountId('u_owner'), overrides.createdAt ?? FIXED,
  );

  // strict actions (defense in depth on direct SQL writes)
  assert.throws(() => insertShare('raw_bad_action', { actions: '["bogus"]' }), /allowed actions/);
  assert.throws(() => insertShare('raw_dup_action', { actions: '["read","read"]' }), /allowed actions/);
  assert.throws(() => insertShare('raw_json5', { actions: "['read']" }), /allowed actions/);
  assert.throws(() => insertShare('raw_empty', { actions: '[]' }), /CHECK constraint failed|allowed actions/);
  assert.throws(() => insertShare('raw_bad_type', { resourceType: 'approval' }), /CHECK constraint failed/);
  assert.throws(() => insertShare('raw_self', { accountId: accountId('u_owner'), createdBy: accountId('u_owner') }), /account_id <> created_by/);
  assert.throws(() => insertShare('raw_past_expiry', { expiresAt: '2026-12-22T08:00:00.000Z' }), /CHECK constraint failed/);
  assert.throws(() => insertShare('raw_revoked_at_insert', { revokedAt: FIXED }), /must be inserted unrevoked/);
  // second unrevoked share for the same grantee+resource is blocked by the partial unique index
  assert.throws(() => insertShare('raw_duplicate_active', { resourceType: 'workspace', resourceId: 'w_a1' }), /UNIQUE constraint failed/);

  // only the forward-only revocation UPDATE is allowed
  assert.throws(() => w.db.prepare('UPDATE shall_resource_shares SET actions_json = ? WHERE id = ?').run('["write"]', share.id), /only one-way revocation/);
  assert.throws(() => w.db.prepare('UPDATE shall_resource_shares SET expires_at = ? WHERE id = ?').run('2026-12-23T00:00:00.000Z', share.id), /only one-way revocation/);
  assert.throws(() => w.db.prepare('UPDATE shall_resource_shares SET account_id = ? WHERE id = ?').run(accountId('u_d'), share.id), /only one-way revocation/);
  assert.throws(() => w.db.prepare('DELETE FROM shall_resource_shares WHERE id = ?').run(share.id), /append-only/);

  const revoked = w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: share.id });
  assert.ok(revoked.revokedAt);
  // un-revoke / re-revoke / edit after revoke are all blocked
  assert.throws(() => w.db.prepare('UPDATE shall_resource_shares SET revoked_at = NULL WHERE id = ?').run(share.id), /only one-way revocation/);
  assert.throws(() => w.db.prepare('UPDATE shall_resource_shares SET revoked_at = ? WHERE id = ?').run('2026-12-22T09:30:00.000Z', share.id), /only one-way revocation/);
  assert.throws(() => w.db.prepare('DELETE FROM shall_resource_shares WHERE id = ?').run(share.id), /append-only/);
  // a fresh unrevoked share for the same triple is allowed again after revocation
  assert.doesNotThrow(() => insertShare('raw_after_revoke', { resourceType: 'workspace', resourceId: 'w_a1' }));

  // audit rows are append-only
  const auditRow = w.db.prepare('SELECT id FROM shall_resource_share_audit ORDER BY rowid ASC LIMIT 1').get();
  assert.ok(auditRow);
  assert.throws(() => w.db.prepare("UPDATE shall_resource_share_audit SET event = 'share_revoked' WHERE id = ?").run(auditRow.id), /append-only/);
  assert.throws(() => w.db.prepare('DELETE FROM shall_resource_share_audit WHERE id = ?').run(auditRow.id), /append-only/);
  assert.deepEqual(w.db.prepare('PRAGMA foreign_key_check').all(), []);
});

// ---------------------------------------------------------------------------
// 3. validation and tenant/account checks
// ---------------------------------------------------------------------------

test('createShare rejects bad types/actions/expiry, unknown/inactive resources and cross-tenant/self targets', (t) => {
  const w = makeWorld(t);
  assert.deepEqual([...RESOURCE_SHARE_RESOURCE_TYPES], [...AUTHZ_SHAREABLE_RESOURCE_TYPES]);
  assert.deepEqual([...RESOURCE_SHARE_ACTIONS], [...AUTHZ_ACTIONS]);

  // resource types: only the strict shareable enum
  for (const resourceType of ['approval', 'cost', 'organization', 'search', 'export', 'work_item', 'goal', 'bogus', '', null, 7]) {
    expectShareCode(() => w.shares.createShare(baseCreate({ resourceType })), 'shares/invalid-resource-type', 400);
  }
  // actions: non-empty unique subset of AUTHZ_ACTIONS only
  for (const actions of [[], ['bogus'], ['read', 'read'], 'read', null, [1], ['read', null]]) {
    expectShareCode(() => w.shares.createShare(baseCreate({ actions })), 'shares/invalid-actions', 400);
  }
  // input validation
  for (const resourceId of ['', '   ', 'x'.repeat(501), 'w_a1\u0000bad']) {
    expectShareCode(() => w.shares.createShare(baseCreate({ resourceId })), 'shares/invalid-input', 400);
  }
  expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: undefined })), 'shares/invalid-input', 400);
  expectShareCode(() => w.shares.createShare(baseCreate({ accountId: undefined })), 'shares/invalid-input', 400);
  expectShareCode(() => w.shares.createShare(null), 'shares/invalid-input', 400);
  // expiry must be a valid future instant
  for (const expiresAt of [new Date(w.now() - 1).toISOString(), 'not-a-date', {}, 0]) {
    expectShareCode(() => w.shares.createShare(baseCreate({ expiresAt })), 'shares/invalid-expiry', 400);
  }
  // unknown / inactive resources
  expectShareCode(() => w.shares.createShare(baseCreate({ resourceId: 'w_missing' })), 'shares/resource-not-found', 404);
  const inactive = [
    ['workspace', 'w_a_arch'], ['project', 'p_a_arch'], ['conversation', 'c_a_arch'], ['conversation', 'c_a_del'],
    ['prompt', 'pr_a_archconv'], ['prompt', 'pr_a_archproj'], ['queue', 'pr_a_archconv'], ['game', 'g_a_arch'],
    ['artifact', 'art_a_orphan'], ['artifact', 'art_a_mismatch'], ['memory', 'mem_a_deleted'], ['device', 'dev_revoked'],
  ];
  for (const [resourceType, resourceId] of inactive) {
    expectShareCode(() => w.shares.createShare(baseCreate({ resourceType, resourceId })), 'shares/resource-inactive', 409);
  }
  // target account checks
  expectShareCode(() => w.shares.createShare(baseCreate({ accountId: 'acc_missing' })), 'shares/target-not-found', 404);
  expectShareCode(() => w.shares.createShare(baseCreate({ accountId: accountId('u_susp') })), 'shares/target-inactive', 403);
  expectShareCode(() => w.shares.createShare(baseCreate({ accountId: accountId('u_owner') })), 'shares/self-share', 400);
  expectShareCode(() => w.shares.createShare(baseCreate({ accountId: accountId('u_c') })), 'shares/cross-tenant', 403);
  // a cross-tenant actor cannot probe/share A's resource (indistinguishable from missing)
  expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: accountId('u_c'), accountId: accountId('u_d') })), 'shares/resource-not-found', 404);
  expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: 'acc_missing' })), 'shares/actor-not-active', 403);
  expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: accountId('u_susp') })), 'shares/actor-not-active', 403);

  // an unauthorized actor is denied BEFORE target existence is revealed
  for (const actorId of ['u_admin', 'u_eng', 'u_b', 'u_legacy_trap']) {
    expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: accountId(actorId), accountId: 'acc_missing' })), 'shares/forbidden', 403);
  }

  // nothing above inserted a row
  assert.equal(Number(w.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n), 0);
  assert.equal(Number(w.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_share_audit').get().n), 0);
  assert.equal(Number(w.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action LIKE 'resource_share.%'").get().n), 0);
});

// ---------------------------------------------------------------------------
// 4. CRUD lifecycle, listing, revocation, audit
// ---------------------------------------------------------------------------

test('create/list/revoke lifecycle is owner-checked, audited, idempotent and immediate', (t) => {
  const w = makeWorld(t);
  const expiresAt = new Date(w.now() + 2 * HOUR).toISOString();
  const created = w.shares.createShare(baseCreate({ actions: ['write', 'read'], expiresAt }));
  assert.ok(created.id.startsWith('share_'));
  assert.equal(created.accountId, accountId('u_b'));
  assert.equal(created.resourceType, 'workspace');
  assert.equal(created.resourceId, 'w_a1');
  assert.deepEqual(created.actions, ['read', 'write'], 'actions are deduped and stored in canonical AUTHZ order');
  assert.equal(created.expiresAt, expiresAt);
  assert.equal(created.revokedAt, null);
  assert.equal(created.createdBy, accountId('u_owner'));
  assert.equal(created.createdAt, FIXED);
  assert.equal(created.tenantId, 't1');
  assert.equal(created.active, true);

  // duplicate unrevoked share is refused with a pointer to the existing share
  assert.throws(() => w.shares.createShare(baseCreate()), (error) => {
    assert.equal(error.code, 'shares/already-exists');
    assert.equal(error.status, 409);
    assert.equal(error.details.shareId, created.id);
    return true;
  });

  // owner reads the resource's shares; non-owner cannot list them
  let listed = w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_a1' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, created.id);
  expectShareCode(() => w.shares.listShares({ actorAccountId: accountId('u_admin'), resourceType: 'workspace', resourceId: 'w_a1' }), 'shares/forbidden', 403);
  expectShareCode(() => w.shares.listShares({ actorAccountId: accountId('u_c'), resourceType: 'workspace', resourceId: 'w_a1' }), 'shares/resource-not-found', 404);
  expectShareCode(() => w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_missing' }), 'shares/resource-not-found', 404);

  // recipient view (only that exact account)
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_b') }).length, 1);
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_d') }).length, 0);
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_c') }).length, 0);
  expectShareCode(() => w.shares.listSharesForAccount({ accountId: 'acc_missing' }), 'shares/target-not-found', 404);

  // audit trail: local append-only table + mirrored global audit_events
  let audit = w.shares.listAudit({ actorAccountId: accountId('u_owner'), shareId: created.id });
  assert.equal(audit.length, 1);
  assert.equal(audit[0].event, 'share_created');
  assert.equal(audit[0].actorAccountId, accountId('u_owner'));
  assert.deepEqual(audit[0].detail.actions, ['read', 'write']);
  const createdEvent = w.db.prepare("SELECT * FROM audit_events WHERE action = 'resource_share.created'").get();
  assert.ok(createdEvent);
  assert.equal(createdEvent.tenant_id, 't1');
  assert.equal(createdEvent.user_id, 'u_owner');
  const payload = JSON.parse(createdEvent.payload_json);
  assert.equal(payload.shareId, created.id);
  assert.equal(payload.accountId, accountId('u_b'));
  assert.equal(payload.resourceId, 'w_a1');

  // revoke: only authorized actor, cross-tenant id is not-found
  expectShareCode(() => w.shares.revokeShare({ actorAccountId: accountId('u_c'), shareId: created.id }), 'shares/not-found', 404);
  expectShareCode(() => w.shares.revokeShare({ actorAccountId: accountId('u_admin'), shareId: created.id }), 'shares/forbidden', 403);
  expectShareCode(() => w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: 'share_missing' }), 'shares/not-found', 404);

  const revoked = w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: created.id, reason: 'test revoke' });
  assert.equal(revoked.revokedAt, FIXED);
  assert.equal(revoked.active, false);
  // idempotent: second revoke by an authorized actor does not add audit rows
  const again = w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: created.id });
  assert.equal(again.revokedAt, FIXED);

  listed = w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_a1' });
  assert.equal(listed.length, 0, 'active list excludes revoked shares');
  const all = w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_a1', includeInactive: true });
  assert.equal(all.length, 1);
  assert.equal(all[0].revokedAt, FIXED);
  assert.equal(all[0].active, false);
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_b') }).length, 0);
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_b'), includeInactive: true }).length, 1);

  audit = w.shares.listAudit({ actorAccountId: accountId('u_owner'), shareId: created.id });
  assert.deepEqual(audit.map((entry) => entry.event), ['share_created', 'share_revoked']);
  assert.equal(audit[1].detail.reason, 'test revoke');
  assert.equal(Number(w.db.prepare("SELECT COUNT(*) AS n FROM shall_resource_share_audit WHERE share_id = ?").get(created.id).n), 2);
  assert.equal(Number(w.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'resource_share.revoked'").get().n), 1);
  assert.equal(Number(w.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n), 1, 'revocation preserves the row');
});

// ---------------------------------------------------------------------------
// 5. shareProvider contract + PrincipalAuthorizationService wiring
// ---------------------------------------------------------------------------

test('shareProvider binds the exact account/user, returns contract grants and feeds PrincipalAuthorizationService', (t) => {
  const w = makeWorld(t);
  const ctxB = w.contextFor('u_b');
  const ctxD = w.contextFor('u_d');

  // Before any share: same-tenant B (owner of Org B) cannot read Org A's workspace.
  expectAuthzCode(() => w.authz.authorize(ctxB, { type: 'workspace', id: 'w_a1', action: 'read' }), 'authz/not-found', 404);

  const share = w.shares.createShare(baseCreate({ actions: ['read'] }));
  const grants = w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: w.clock() });
  assert.deepEqual(grants, [{
    accountId: accountId('u_b'),
    resourceType: 'workspace',
    resourceId: 'w_a1',
    actions: ['read'],
    expiresAt: null,
    revokedAt: null,
  }]);
  // exact account binding: another account / another user / unknown bad now => no grants
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_c'), userId: 'u_c', now: w.clock() }), []);
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_d'), userId: 'u_d', now: w.clock() }), []);
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_c', now: w.clock() }), [], 'account/user mismatch fails closed');
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: new Date('not-a-date') }), []);
  assert.deepEqual(w.shares.shareProvider(null), []);
  assert.deepEqual(w.shares.shareProvider({ accountId: 'acc_missing', userId: 'nobody', now: w.clock() }), []);

  // Bound method works when passed directly as the authz shareProvider (already wired).
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'read' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'project', id: 'p_a1', action: 'read' }), true, 'workspace share covers its active project subtree');
  assert.equal(w.authz.can(ctxB, { type: 'prompt', id: 'pr_a1', action: 'read' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'game', id: 'g_a1', action: 'read' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'project', id: 'p_a2', action: 'read' }), false, 'sibling workspace stays closed');
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'write' }), false, 'read-only share grants only read');
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_b1', action: 'read' }), true, 'B keeps its own org membership rights');
  // a different exact account (D) is unaffected by B's grant
  assert.equal(w.authz.can(ctxD, { type: 'workspace', id: 'w_a1', action: 'read' }), false);
  assert.equal(w.authz.can(ctxD, { type: 'project', id: 'p_a1', action: 'read' }), false);

  // revoke: same context object is denied on the very next call (no cache)
  w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: share.id });
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: w.clock() }), []);
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'read' }), false);
  assert.equal(w.authz.can(ctxB, { type: 'project', id: 'p_a1', action: 'read' }), false);

  // upgrade actions: recreate with read+write; write becomes allowed, unrelated resources stay closed
  const upgraded = w.shares.createShare(baseCreate({ actions: ['read', 'write'] }));
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'write' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'execute' }), false);
  w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: upgraded.id });

  // individual `queue` type grant maps to prompt_runs (pr_a2 is outside any shared workspace)
  const queueShare = w.shares.createShare(baseCreate({ resourceType: 'queue', resourceId: 'pr_a2', actions: ['read'] }));
  assert.equal(w.authz.can(ctxB, { type: 'queue', id: 'pr_a2', action: 'read' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'prompt', id: 'pr_a2', action: 'read' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'project', id: 'p_a2', action: 'read' }), false);
  w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: queueShare.id });

  // direct device grant to the exact account; only the listed action
  const deviceShare = w.shares.createShare(baseCreate({ resourceType: 'device', resourceId: 'dev_owner', actions: ['read'] }));
  assert.equal(w.authz.can(ctxB, { type: 'device', id: 'dev_owner', action: 'read' }), true);
  assert.equal(w.authz.can(ctxB, { type: 'device', id: 'dev_owner', action: 'write' }), false);
  w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: deviceShare.id });
  assert.equal(w.authz.can(ctxB, { type: 'device', id: 'dev_owner', action: 'read' }), false);

  // provider also fails closed while the target account is suspended, then resumes when active
  const engShare = w.shares.createShare(baseCreate({ accountId: accountId('u_eng'), resourceType: 'project', resourceId: 'p_a1', actions: ['read'] }));
  assert.equal(w.shares.shareProvider({ accountId: accountId('u_eng'), userId: 'u_eng', now: w.clock() }).length, 1);
  w.db.prepare("UPDATE shall_accounts SET status = 'suspended' WHERE id = ?").run(accountId('u_eng'));
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_eng'), userId: 'u_eng', now: w.clock() }), []);
  w.db.prepare("UPDATE shall_accounts SET status = 'active' WHERE id = ?").run(accountId('u_eng'));
  assert.equal(w.shares.shareProvider({ accountId: accountId('u_eng'), userId: 'u_eng', now: w.clock() }).length, 1);
  w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: engShare.id });
});

// ---------------------------------------------------------------------------
// 6. expiry
// ---------------------------------------------------------------------------

test('expiry is immediate in the provider/authz query and recreating supersedes an expired share', (t) => {
  const w = makeWorld(t);
  const ctxB = w.contextFor('u_b');
  const expiresAt = new Date(w.now() + 10 * MINUTE).toISOString();
  const share = w.shares.createShare(baseCreate({ expiresAt }));
  assert.equal(share.expiresAt, expiresAt);

  // valid strictly before expiry
  assert.equal(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: new Date(w.now() + 10 * MINUTE - 1) }).length, 1);
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'read' }), true);
  // at the exact expiry instant the provider already returns nothing (now < expiresAt is required)
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: new Date(w.now() + 10 * MINUTE) }), []);
  assert.equal(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: new Date(w.now() + 11 * MINUTE) }).length, 0);

  w.advance(10 * MINUTE);
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'read' }), false, 'expired share is ignored by authz immediately');
  assert.equal(w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_a1' }).length, 0);
  const stillVisible = w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_a1', includeInactive: true });
  assert.equal(stillVisible.length, 1);
  assert.equal(stillVisible[0].id, share.id);
  assert.equal(stillVisible[0].revokedAt, null, 'expiry does not rewrite the row');
  assert.equal(stillVisible[0].active, false);
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_b') }).length, 0);
  assert.equal(w.shares.listSharesForAccount({ accountId: accountId('u_b'), includeInactive: true }).length, 1);

  // create with a past/equal expiry is invalid
  expectShareCode(() => w.shares.createShare(baseCreate({ expiresAt: new Date(w.now()).toISOString() })), 'shares/invalid-expiry', 400);

  // re-create the same grantee+resource: old expired row is superseded (revoked + audited) and a new row inserted
  const replacement = w.shares.createShare(baseCreate({ resourceType: 'workspace', resourceId: 'w_a1', actions: ['read', 'write'], expiresAt: new Date(w.now() + HOUR).toISOString() }));
  assert.notEqual(replacement.id, share.id);
  assert.equal(replacement.active, true);
  const all = w.shares.listShares({ actorAccountId: accountId('u_owner'), resourceType: 'workspace', resourceId: 'w_a1', includeInactive: true });
  assert.equal(all.length, 2);
  const old = all.find((row) => row.id === share.id);
  assert.equal(old.active, false);
  assert.ok(old.revokedAt, 'expired row was closed during supersede');
  const audit = w.shares.listAudit({ actorAccountId: accountId('u_owner'), shareId: share.id });
  assert.deepEqual(audit.map((entry) => entry.event), ['share_created', 'share_revoked']);
  assert.equal(audit[1].detail.reason, 'expired_superseded');
  // the new share (read+write) is effective immediately
  assert.equal(w.authz.can(ctxB, { type: 'workspace', id: 'w_a1', action: 'write' }), true);
  assert.equal(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: w.clock() }).length, 1);
  assert.deepEqual(w.shares.shareProvider({ accountId: accountId('u_b'), userId: 'u_b', now: w.clock() })[0].actions, ['read', 'write']);
});

// ---------------------------------------------------------------------------
// 7. authorizeShare hook
// ---------------------------------------------------------------------------

test('authorizeShare hook replaces the built-in check, fails closed and wires to PrincipalAuthorizationService', (t) => {
  const w = makeWorld(t);
  const calls = [];
  let allow = true;
  const hooked = new ResourceShareService(w.db, {
    now: w.clock,
    authorizeShare: (request) => { calls.push(request); return allow ? { allowed: true } : false; },
  });

  // org_admin would be denied by the built-in check; the hook is authoritative and allows it
  const created = hooked.createShare({
    actorAccountId: accountId('u_admin'), accountId: accountId('u_b'),
    resourceType: 'project', resourceId: 'p_a1', actions: ['read'],
  });
  const createCall = calls.at(-1);
  assert.equal(createCall.operation, 'create');
  assert.equal(createCall.actorAccountId, accountId('u_admin'));
  assert.equal(createCall.actorUserId, 'u_admin');
  assert.equal(createCall.actorTenantId, 't1');
  assert.equal(createCall.resourceType, 'project');
  assert.equal(createCall.resourceId, 'p_a1');
  assert.equal(createCall.targetAccountId, accountId('u_b'));
  assert.equal(createCall.shareId, null);
  assert.deepEqual(createCall.resource, { tenantId: 't1', organizationId: 'o_a', projectId: 'p_a1', active: true });

  const listed = hooked.listShares({ actorAccountId: accountId('u_admin'), resourceType: 'project', resourceId: 'p_a1' });
  assert.equal(listed.length, 1);
  assert.equal(calls.at(-1).operation, 'list');

  allow = false;
  expectShareCode(() => hooked.createShare({
    actorAccountId: accountId('u_admin'), accountId: accountId('u_d'),
    resourceType: 'project', resourceId: 'p_a2', actions: ['read'],
  }), 'shares/forbidden', 403);
  expectShareCode(() => hooked.listShares({ actorAccountId: accountId('u_admin'), resourceType: 'project', resourceId: 'p_a1' }), 'shares/forbidden', 403);
  allow = true;

  const revoked = hooked.revokeShare({ actorAccountId: accountId('u_admin'), shareId: created.id });
  assert.ok(revoked.revokedAt);
  assert.equal(calls.at(-1).operation, 'revoke');
  assert.equal(calls.at(-1).shareId, created.id);

  // throwing hook = denial (fail closed)
  const throwing = new ResourceShareService(w.db, { now: w.clock, authorizeShare: () => { throw new Error('hook exploded'); } });
  expectShareCode(() => throwing.createShare({
    actorAccountId: accountId('u_owner'), accountId: accountId('u_b'),
    resourceType: 'workspace', resourceId: 'w_a1', actions: ['read'],
  }), 'shares/forbidden', 403);

  // tenant coherence is enforced before the hook: a cross-tenant actor never reaches the hook
  let crossTenantHookCalls = 0;
  const cross = new ResourceShareService(w.db, { now: w.clock, authorizeShare: () => { crossTenantHookCalls += 1; return true; } });
  expectShareCode(() => cross.createShare({
    actorAccountId: accountId('u_c'), accountId: accountId('u_d'),
    resourceType: 'workspace', resourceId: 'w_a1', actions: ['read'],
  }), 'shares/resource-not-found', 404);
  assert.equal(crossTenantHookCalls, 0);

  // Hook wired to the real PrincipalAuthorizationService: only the org_owner ctx gets `share`
  const ctxOwner = w.contextFor('u_owner');
  const ctxAdmin = w.contextFor('u_admin');
  const wiredOwner = new ResourceShareService(w.db, {
    now: w.clock,
    authorizeShare: (request) => w.authz.check(ctxOwner, {
      type: request.resourceType === 'queue' ? 'prompt' : request.resourceType,
      id: request.resourceId,
      action: 'share',
    }),
  });
  const ctxB = w.contextFor('u_b');
  const wiredB = new ResourceShareService(w.db, {
    now: w.clock,
    authorizeShare: (request) => w.authz.check(ctxB, {
      type: request.resourceType === 'queue' ? 'prompt' : request.resourceType,
      id: request.resourceId,
      action: 'share',
    }),
  });
  const wiredAdmin = new ResourceShareService(w.db, {
    now: w.clock,
    authorizeShare: (request) => w.authz.check(ctxAdmin, {
      type: request.resourceType === 'queue' ? 'prompt' : request.resourceType,
      id: request.resourceId,
      action: 'share',
    }),
  });
  // org_admin lacks the share capability in the role matrix (even though the hook is wired)
  expectShareCode(() => wiredAdmin.createShare({
    actorAccountId: accountId('u_admin'), accountId: accountId('u_b'),
    resourceType: 'project', resourceId: 'p_a1', actions: ['read'],
  }), 'shares/forbidden', 403);

  const viaAuthz = wiredOwner.createShare({
    actorAccountId: accountId('u_owner'), accountId: accountId('u_b'),
    resourceType: 'project', resourceId: 'p_a1', actions: ['read'],
  });
  assert.equal(viaAuthz.active, true);
  // B's read-only share does NOT include the `share` action, so B cannot re-share it via the wired hook
  expectShareCode(() => wiredB.createShare({
    actorAccountId: accountId('u_b'), accountId: accountId('u_d'),
    resourceType: 'project', resourceId: 'p_a1', actions: ['read'],
  }), 'shares/forbidden', 403);
});

// ---------------------------------------------------------------------------
// 8. built-in owner checks across all shareable types
// ---------------------------------------------------------------------------

test('built-in owner checks cover every shareable type, user-owned resources and role traps', (t) => {
  const w = makeWorld(t);

  // Role matrix parity: org_admin, engineer, another org's owner and the legacy-role trap cannot share A's workspace
  for (const actor of ['u_admin', 'u_eng', 'u_b', 'u_legacy_trap']) {
    expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: accountId(actor) })), 'shares/forbidden', 403);
  }
  // A suspended actor account never shares
  expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: accountId('u_susp') })), 'shares/actor-not-active', 403);

  // org_owner can share each org-scoped shareable type (including prompt-only artifacts and
  // every memory parent scope) and revoke it again.
  const orgScoped = [
    ['workspace', 'w_a1'], ['project', 'p_a1'], ['conversation', 'c_a1'], ['prompt', 'pr_a1'],
    ['queue', 'pr_a_plain'], ['game', 'g_a1'], ['artifact', 'art_a1'], ['artifact', 'art_a_prompt_only'],
    ['memory', 'mem_a_proj'], ['memory', 'mem_a_ws'], ['memory', 'mem_a_org'], ['memory', 'mem_a_conv'],
    ['memory', 'mem_a_repo'],
  ];
  for (const [resourceType, resourceId] of orgScoped) {
    const created = w.shares.createShare(baseCreate({ resourceType, resourceId, actions: ['read'] }));
    assert.equal(created.resourceType, resourceType, `${resourceType}:${resourceId} created`);
    assert.equal(created.resourceId, resourceId);
    const revoked = w.shares.revokeShare({ actorAccountId: accountId('u_owner'), shareId: created.id });
    assert.ok(revoked.revokedAt, `${resourceType}:${resourceId} revoked`);
  }

  // user-owned device: only the recorded user may share it (org_owner does not inherit device access)
  const ownerDevice = w.shares.createShare(baseCreate({ resourceType: 'device', resourceId: 'dev_owner', actions: ['read'] }));
  assert.equal(ownerDevice.active, true);
  expectShareCode(() => w.shares.createShare(baseCreate({ resourceType: 'device', resourceId: 'dev_admin', actions: ['read'] })), 'shares/forbidden', 403);
  expectShareCode(() => w.shares.createShare(baseCreate({ actorAccountId: accountId('u_admin'), resourceType: 'device', resourceId: 'dev_owner', actions: ['read'] })), 'shares/forbidden', 403);

  // personal memory is creator-owned: the org owner cannot share another user's personal memory
  expectShareCode(() => w.shares.createShare(baseCreate({ resourceType: 'memory', resourceId: 'mem_admin_personal', actions: ['read'] })), 'shares/forbidden', 403);

  // non-owner creators can share (and revoke) their own user-owned resources
  const adminPersonal = w.shares.createShare(baseCreate({ actorAccountId: accountId('u_admin'), resourceType: 'memory', resourceId: 'mem_admin_personal', actions: ['read'] }));
  assert.equal(adminPersonal.createdBy, accountId('u_admin'));
  const adminDevice = w.shares.createShare(baseCreate({ actorAccountId: accountId('u_admin'), resourceType: 'device', resourceId: 'dev_admin', actions: ['read'] }));
  const adminDeviceRevoked = w.shares.revokeShare({ actorAccountId: accountId('u_admin'), shareId: adminDevice.id });
  assert.ok(adminDeviceRevoked.revokedAt, 'a share creator can revoke their own share without org_owner');

  // owner-account share for a personal memory is visible to B through the real authz service
  const ctxB = w.contextFor('u_b');
  assert.equal(w.authz.can(ctxB, { type: 'memory', id: 'mem_admin_personal', action: 'read' }), true);
  w.shares.revokeShare({ actorAccountId: accountId('u_admin'), shareId: adminPersonal.id });
  assert.equal(w.authz.can(ctxB, { type: 'memory', id: 'mem_admin_personal', action: 'read' }), false);
});

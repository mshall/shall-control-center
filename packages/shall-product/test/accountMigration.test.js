// V6.4 §5 account identity migration — integration tests against a REAL temp SQLite store
// and the REAL migration files. Fixtures use only existing legacy tables so the upgrade
// path (0061 -> 0062) is exercised on realistic bootstrap-owner data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, migrate } from '@shall/shall-store';
import { IdentityService } from '@shall/shall-identity';
import {
  AccountMigrationService,
  AccountMigrationError,
  ACCOUNT_MIGRATION_TABLES,
  DEFAULT_SESSION_ABSOLUTE_TTL_MS,
  DEFAULT_SESSION_IDLE_TTL_MS,
  accountIdForUser,
  assertNoSelfAssertedIdentityHeaders,
  bearerTokenFromHeaders,
  hashAccountToken,
  isSelfAssertedIdentityHeader,
  normalizeIssuer,
  normalizeSubject,
} from '../src/accountMigration.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../shall-store/migrations/', import.meta.url));
const LAST_PRE_0062 = '0061_v6_godot_web_build_target';
const ISSUER = 'https://idp.shall.test';
const FIXED = '2026-12-21T12:00:00.000Z';

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function tempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-account-migration-'));
  const db = openStore(join(dir, 'store.db'));
  t.after(() => {
    try { db.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, dir };
}

function applyMigrationsThrough(db, lastVersion) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (version > lastVersion) break;
    const sql = readFileSync(join(MIGRATIONS_DIR, file), 'utf8');
    db.exec('BEGIN');
    try {
      db.exec(sql);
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

const LEGACY_TABLES = [
  'tenants', 'users', 'organizations', 'org_members', 'workspaces', 'projects', 'repositories',
  'work_items', 'prompt_runs', 'conversations', 'attachments', 'knowledge_records', 'objectives',
  'game_projects', 'devices', 'providers', 'permission_grants', 'pairing_tokens', 'memory_entries',
  'sessions', 'invites', 'audit_events',
];

function snapshotLegacy(db) {
  const out = {};
  for (const table of LEGACY_TABLES) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  return JSON.parse(JSON.stringify(out));
}

function accountTableCounts(db) {
  const out = {};
  for (const table of ACCOUNT_MIGRATION_TABLES) out[table] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  return out;
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
}

function seedLegacyFixture(db) {
  db.exec(`
    INSERT INTO tenants (id, slug, name) VALUES
      ('t_owner', 'personal', 'Personal'), ('t_other', 'other', 'Other');
    -- u_other deliberately reuses the owner's email in another tenant: email is never proof.
    INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES
      ('u_owner', 't_owner', 'owner@synthetic.invalid', 'Legacy Owner', 'org_owner', 'active'),
      ('u_other', 't_other', 'owner@synthetic.invalid', 'Other Owner', 'org_owner', 'active'),
      ('u_member', 't_owner', 'member@synthetic.invalid', 'Member', 'engineer', 'active'),
      ('u_suspended', 't_owner', 'suspended@synthetic.invalid', 'Suspended Owner', 'org_owner', 'suspended');
    INSERT INTO organizations (id, tenant_id, name) VALUES
      ('o_owner', 't_owner', 'Owner Org'), ('o_owner2', 't_owner', 'Owner Org Two'), ('o_other', 't_other', 'Other Org');
    INSERT INTO org_members (org_id, user_id, org_role) VALUES
      ('o_owner', 'u_owner', 'org_owner'), ('o_owner', 'u_member', 'org_member'),
      ('o_owner2', 'u_owner', 'org_admin'), ('o_owner', 'u_suspended', 'org_owner'),
      ('o_other', 'u_other', 'org_owner');
    INSERT INTO workspaces (id, org_id, name) VALUES
      ('w_owner_1', 'o_owner', 'Default'), ('w_owner_2', 'o_owner', 'Second'),
      ('w_owner_3', 'o_owner2', 'Owner Org Two Workspace'), ('w_other', 'o_other', 'Other Workspace');
    INSERT INTO projects (id, workspace_id, name, kind) VALUES
      ('p_owner_1', 'w_owner_1', 'Owner Project One', 'greenfield'),
      ('p_owner_2', 'w_owner_1', 'Owner Project Two', 'existing'),
      ('p_owner_3', 'w_owner_2', 'Owner Project Three', 'greenfield'),
      ('p_owner_4', 'w_owner_3', 'Owner Project Four', 'greenfield'),
      ('p_other_1', 'w_other', 'Other Project', 'greenfield');
    INSERT INTO repositories (id, project_id, name, url) VALUES
      ('r_owner_1', 'p_owner_1', 'owner-one', 'https://example.invalid/owner-one'),
      ('r_owner_4', 'p_owner_4', 'owner-four', 'https://example.invalid/owner-four'),
      ('r_other', 'p_other_1', 'other', 'https://example.invalid/other');
    INSERT INTO work_items (id, project_id, kind, title) VALUES
      ('wi_owner_1', 'p_owner_1', 'task', 'Owner task one'),
      ('wi_owner_3', 'p_owner_3', 'task', 'Owner task three'),
      ('wi_other', 'p_other_1', 'task', 'Other task');
    INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES
      ('pr_owner_1', 'p_owner_1', 'owner prompt one'),
      ('pr_owner_3', 'p_owner_3', 'owner prompt three'),
      ('pr_other', 'p_other_1', 'other prompt');
    INSERT INTO conversations (id, project_id) VALUES ('conv_owner_1', 'p_owner_1'), ('conv_other', 'p_other_1');
    INSERT INTO attachments (id, project_id, filename, size_bytes, sha256, path) VALUES
      ('att_owner_1', 'p_owner_1', 'notes.txt', 12, 'sha-owner', 'synthetic/owner.txt'),
      ('att_other', 'p_other_1', 'notes.txt', 12, 'sha-other', 'synthetic/other.txt');
    INSERT INTO knowledge_records (id, project_id, category, content, content_hash) VALUES
      ('kr_owner_1', 'p_owner_1', 'decision', 'owner knowledge', 'hash-owner'),
      ('kr_other', 'p_other_1', 'decision', 'other knowledge', 'hash-other');
    INSERT INTO objectives (id, project_id, title) VALUES
      ('obj_owner_1', 'p_owner_1', 'Owner objective'), ('obj_other', 'p_other_1', 'Other objective');
    INSERT INTO game_projects (id, project_id, name, concept, created_at, updated_at) VALUES
      ('gp_owner_1', 'p_owner_1', 'Owner Game', 'concept', '2026-12-21T10:00:00.000Z', '2026-12-21T10:00:00.000Z'),
      ('gp_other', 'p_other_1', 'Other Game', 'concept', '2026-12-21T10:00:00.000Z', '2026-12-21T10:00:00.000Z');
    INSERT INTO devices (id, user_id, name) VALUES
      ('dev_owner', 'u_owner', 'Owner Device'), ('dev_other', 'u_other', 'Other Device');
    INSERT INTO providers (id, user_id, kind, display_name) VALUES
      ('prov_owner', 'u_owner', 'ollama_local', 'Owner Local'), ('prov_other', 'u_other', 'ollama_local', 'Other Local');
    INSERT INTO permission_grants (id, user_id, project_id, mode, scope_type, ttl_seconds, created_at, expires_at) VALUES
      ('pg_owner', 'u_owner', 'p_owner_1', 'full_admin', 'task', 3600, '2026-12-21T10:00:00.000Z', '2026-12-21T11:00:00.000Z'),
      ('pg_other', 'u_other', 'p_other_1', 'full_admin', 'task', 3600, '2026-12-21T10:00:00.000Z', '2026-12-21T11:00:00.000Z');
    INSERT INTO pairing_tokens (id, user_id, token_hash, expires_at) VALUES
      ('pt_owner', 'u_owner', 'pair-hash-owner', '2099-01-01T00:00:00.000Z'),
      ('pt_other', 'u_other', 'pair-hash-other', '2099-01-01T00:00:00.000Z');
    INSERT INTO memory_entries (id, scope, title, content, kind, created_by) VALUES
      ('mem_owner', 'personal', 'Owner memory', 'owner memory body', 'explicit_owner_instruction', 'u_owner'),
      ('mem_other', 'personal', 'Other memory', 'other memory body', 'explicit_owner_instruction', 'u_other');
    INSERT INTO sessions (id, user_id, expires_at) VALUES
      ('legacy_session_owner', 'u_owner', '2099-01-01T00:00:00.000Z'),
      ('legacy_session_other', 'u_other', '2099-01-01T00:00:00.000Z');
    INSERT INTO invites (id, org_id, email, role, token_hash, expires_at, created_by) VALUES
      ('inv_owner', 'o_owner', 'invitee@synthetic.invalid', 'engineer', 'invite-hash-owner', '2099-01-01T00:00:00.000Z', 'u_owner'),
      ('inv_other', 'o_other', 'other-invitee@synthetic.invalid', 'engineer', 'invite-hash-other', '2099-01-01T00:00:00.000Z', 'u_other');
    INSERT INTO audit_events (id, action, user_id, tenant_id) VALUES
      ('ae_owner', 'owner.action', 'u_owner', 't_owner'), ('ae_other', 'other.action', 'u_other', 't_other');
  `);
}

const OWNER_COUNTS = Object.freeze({
  organizations: 2, workspaces: 3, projects: 4, repositories: 2, work_items: 2, prompt_runs: 2,
  conversations: 1, attachments: 1, knowledge_records: 1, objectives: 1, game_projects: 1,
  devices: 1, providers: 1, permission_grants: 1, pairing_tokens: 1, audit_events: 1,
  sessions: 1, invites: 1, memory_entries: 1,
});

function seededLegacyDb(t, { migrated = false } = {}) {
  const { db } = tempStore(t);
  if (migrated) {
    migrate(db);
  } else {
    applyMigrationsThrough(db, LAST_PRE_0062);
  }
  seedLegacyFixture(db);
  if (!migrated) migrate(db);
  return db;
}

function tokensFor(...entries) {
  const map = new Map();
  for (const [idToken, subject, issuer = ISSUER, extra = {}] of entries) {
    map.set(idToken, { verified: true, issuer, subject, verifiedAt: '2026-12-21T12:00:00.000Z', method: 'synthetic-id-token', ...extra });
  }
  return map;
}

function makeVerifier(tokens) {
  return (confirmation) => {
    if (!confirmation || typeof confirmation !== 'object') return { verified: false };
    const result = tokens.get(confirmation.idToken);
    return result ?? { verified: false };
  };
}

function makeService(db, { now = () => new Date(FIXED), tokens } = {}) {
  return new AccountMigrationService(db, {
    now,
    verifyIdentity: tokens === undefined ? null : makeVerifier(tokens),
  });
}

function expectThrows(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof AccountMigrationError, `expected AccountMigrationError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

async function expectRejects(promise, code, status) {
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof AccountMigrationError, `expected AccountMigrationError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

// ---------------------------------------------------------------------------
// migration: fresh + existing database safety
// ---------------------------------------------------------------------------

test('0062 applies to a fresh temp database and re-running the migration/SQL is safe', (t) => {
  const { db } = tempStore(t);
  const ran = migrate(db);
  assert.equal(ran.at(-1), '0071_v8_marketplace_favorites_collections');
  assert.equal(ran.length, 70);
  for (const table of ACCOUNT_MIGRATION_TABLES) assert.ok(tableExists(db, table), `missing ${table}`);
  assert.deepEqual(migrate(db), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  // Re-executing the raw SQL on an already-migrated DB is a no-op (IF NOT EXISTS / OR IGNORE).
  const sql = readFileSync(join(MIGRATIONS_DIR, '0062_v64_accounts_identity.sql'), 'utf8');
  db.exec(sql);
  db.exec(sql);
  assert.deepEqual(migrate(db), []);
  assert.deepEqual(accountTableCounts(db), Object.fromEntries(ACCOUNT_MIGRATION_TABLES.map((name) => [name, 0])));
});

test('0062 upgrades an existing 0061 store, backfills accounts/memberships/roles and preserves every legacy row', (t) => {
  const { db } = tempStore(t);
  const pre = applyMigrationsThrough(db, LAST_PRE_0062);
  assert.equal(pre.length, 61);
  assert.equal(tableExists(db, 'shall_accounts'), false);
  seedLegacyFixture(db);
  const before = snapshotLegacy(db);

  const ran = migrate(db);
  assert.deepEqual(ran, ['0062_v64_accounts_identity', '0063_v65_goals', '0064_v64_resource_shares', '0065_v64_ownership_columns', '0066_v64_template_ownership', '0067_v66_schedules', '0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);
  assert.deepEqual(snapshotLegacy(db), before, 'migration must not rewrite legacy rows');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  const accounts = db.prepare('SELECT id, user_id, status FROM shall_accounts ORDER BY user_id').all()
    .map((row) => ({ ...row }));
  assert.deepEqual(accounts, [
    { id: 'acc_u_member', user_id: 'u_member', status: 'active' },
    { id: 'acc_u_other', user_id: 'u_other', status: 'active' },
    { id: 'acc_u_owner', user_id: 'u_owner', status: 'active' },
    { id: 'acc_u_suspended', user_id: 'u_suspended', status: 'suspended' },
  ]);
  assert.equal(accounts.find((a) => a.user_id === 'u_owner').id, accountIdForUser('u_owner'));

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_memberships').get().n, 5);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_membership_roles').get().n, 5);
  const ownerRoles = db.prepare(`SELECT m.organization_id, r.role FROM shall_account_memberships m
    JOIN shall_account_membership_roles r ON r.membership_id = m.id
    WHERE m.account_id = 'acc_u_owner' ORDER BY m.organization_id, r.role`).all()
    .map((row) => ({ ...row }));
  assert.deepEqual(ownerRoles, [
    { organization_id: 'o_owner', role: 'org_owner' },
    { organization_id: 'o_owner2', role: 'org_admin' },
  ]);
  assert.equal(db.prepare("SELECT status FROM shall_account_memberships WHERE account_id = 'acc_u_suspended'").get().status, 'suspended');

  // The upgrade creates no identities, sessions, proofs, claims or audit events.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_owner_proofs').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_audit').get().n, 0);

  const svc = makeService(db);
  const inventory = svc.inventoryLegacyOwner({ ownerUserId: 'u_owner' });
  assert.deepEqual({ ...inventory.counts }, { ...OWNER_COUNTS });
  assert.equal(inventory.total, 28);
  assert.equal(inventory.fingerprint.length, 64);
  assert.equal(inventory.accountId, 'acc_u_owner');
  assert.equal(inventory.accountExists, true);
  assert.equal(inventory.tenantId, 't_owner');
  assert.deepEqual(snapshotLegacy(db), before, 'inventory must be read-only');

  // Non-owners and suspended owners cannot be treated as the legacy owner.
  expectThrows(() => svc.inventoryLegacyOwner({ ownerUserId: 'u_member' }), 'migration/owner-required', 403);
  expectThrows(() => svc.inventoryLegacyOwner({ ownerUserId: 'u_suspended' }), 'migration/owner-required', 403);
  expectThrows(() => svc.inventoryLegacyOwner({ ownerUserId: 'missing' }), 'migration/owner-required', 403);
});

test('post-migration bootstrap owner is preserved: same user id, lazy deterministic account, same org/workspace', (t) => {
  const { db } = tempStore(t);
  migrate(db);
  const identity = new IdentityService(db);
  const bootstrap = identity.bootstrapOwner({ email: 'owner@synthetic.invalid', displayName: 'Fresh Owner', orgName: 'Personal', workspaceName: 'Default' });
  assert.equal(bootstrap.created, true);
  const ownerId = bootstrap.owner.id;
  const userBefore = JSON.parse(JSON.stringify(db.prepare('SELECT * FROM users WHERE id = ?').get(ownerId)));
  const orgBefore = JSON.parse(JSON.stringify(db.prepare('SELECT * FROM organizations WHERE id = ?').get(bootstrap.orgId)));
  const workspaceBefore = JSON.parse(JSON.stringify(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(bootstrap.workspaceId)));
  assert.equal(tableExists(db, 'shall_accounts') && db.prepare('SELECT COUNT(*) AS n FROM shall_accounts WHERE user_id = ?').get(ownerId).n, 0);

  const svc = makeService(db);
  const account = svc.ensureAccountForUser(ownerId);
  assert.equal(account.id, `acc_${ownerId}`);
  assert.equal(account.user_id, ownerId);
  assert.equal(account.status, 'active');
  const accountAgain = svc.ensureAccountForUser(ownerId);
  assert.equal(accountAgain.id, account.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_accounts WHERE user_id = ?').get(ownerId).n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_memberships WHERE account_id = ?').get(account.id).n, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(db.prepare('SELECT * FROM users WHERE id = ?').get(ownerId))), userBefore);
  assert.deepEqual(JSON.parse(JSON.stringify(db.prepare('SELECT * FROM organizations WHERE id = ?').get(bootstrap.orgId))), orgBefore);
  assert.deepEqual(JSON.parse(JSON.stringify(db.prepare('SELECT * FROM workspaces WHERE id = ?').get(bootstrap.workspaceId))), workspaceBefore);

  const principal = svc.principalForAccount(account.id);
  assert.equal(principal.userId, ownerId);
  assert.equal(principal.isOwner, true);
  assert.ok(principal.roles.includes('org_owner'));
  assert.deepEqual(svc.workspacesForPrincipal(principal).map((w) => w.id), [bootstrap.workspaceId]);
  assert.equal(svc.inventoryLegacyOwner({ ownerUserId: ownerId }).counts.workspaces, 1);
  assert.equal(svc.inventoryLegacyOwner({ ownerUserId: ownerId }).counts.projects, 0);

  const report = svc.reportAssociation({ ownerUserId: ownerId, issuer: ISSUER, subject: 'sub-fresh-owner' });
  assert.equal(report.status, 'ready');
  assert.equal(report.eligible, true);
});

// ---------------------------------------------------------------------------
// inventory + dry-run report
// ---------------------------------------------------------------------------

test('inventory counts the synthetic legacy owner fixture; dry-run association report writes nothing', (t) => {
  const db = seededLegacyDb(t);
  const svc = makeService(db);
  const before = snapshotLegacy(db);
  const tableCountsBefore = accountTableCounts(db);

  const report = svc.reportAssociation({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-dry-run' });
  assert.equal(report.dryRun, true);
  assert.equal(report.writes, false);
  assert.equal(report.status, 'ready');
  assert.equal(report.eligible, true);
  assert.equal(report.ownerUserId, 'u_owner');
  assert.equal(report.accountId, 'acc_u_owner');
  assert.equal(report.accountExists, true);
  assert.equal(report.legacyOwner, true);
  assert.equal(report.tenantId, 't_owner');
  assert.deepEqual(report.identity, { issuer: ISSUER, subject: 'sub-owner-dry-run' });
  assert.deepEqual({ ...report.inventory.counts }, { ...OWNER_COUNTS });
  assert.equal(report.inventory.total, 28);
  assert.equal(report.inventory.fingerprint.length, 64);
  assert.deepEqual(report.blockers, []);
  assert.equal(report.alreadyLinked, false);
  assert.equal(report.collision, false);
  assert.deepEqual(report.requirements, ['local-owner-proof-token', 'verified-identity-confirmation']);

  // Dry-run means zero writes: legacy snapshot AND all new migration tables unchanged.
  assert.deepEqual(snapshotLegacy(db), before);
  assert.deepEqual(accountTableCounts(db), tableCountsBefore);
  assert.equal(tableCountsBefore.shall_account_identities, 0);
  assert.equal(tableCountsBefore.shall_account_migration_audit, 0);

  // Only tenants' owners see their own inventory; another tenant's owner gets its own counts.
  const other = svc.inventoryLegacyOwner({ ownerUserId: 'u_other' });
  assert.equal(other.counts.workspaces, 1);
  assert.equal(other.counts.projects, 1);
  assert.equal(other.counts.devices, 1);
  assert.equal(other.counts.sessions, 1);

  // Input validation fails closed and writes nothing.
  expectThrows(() => svc.reportAssociation({ ownerUserId: 'u_owner', issuer: '', subject: 's' }), 'identity/invalid-issuer', 400);
  expectThrows(() => svc.reportAssociation({ ownerUserId: 'u_owner', issuer: ISSUER, subject: '  ' }), 'identity/invalid-subject', 400);
  assert.equal(normalizeIssuer(` ${ISSUER} `), ISSUER);
  assert.equal(normalizeSubject('  sub-x  '), 'sub-x');
  assert.deepEqual(accountTableCounts(db), tableCountsBefore);
});

// ---------------------------------------------------------------------------
// verified identity confirmation + no first-login admin
// ---------------------------------------------------------------------------

test('link fails closed without a verifier and rejects body-self-asserted / email-only confirmation', async (t) => {
  const db = seededLegacyDb(t);
  const tokens = tokensFor(['tok-owner', 'sub-owner-1']);
  const validConfirmation = { idToken: 'tok-owner' };
  const claimRequest = { ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'link-verify-1' };

  const noVerifier = makeService(db);
  const proof = noVerifier.issueOwnerProof({ ownerUserId: 'u_owner' });
  await expectRejects(
    noVerifier.linkLegacyOwner({ ...claimRequest, proofToken: proof.token, confirmation: validConfirmation }),
    'identity/verification-unavailable', 503,
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
  const pending = db.prepare('SELECT * FROM shall_account_migration_claims ORDER BY created_at LIMIT 1').get();
  assert.equal(pending.status, 'pending');
  assert.equal(db.prepare('SELECT consumed_at FROM shall_account_owner_proofs WHERE token_hash = ?').get(hashAccountToken(proof.token)).consumed_at, null);

  const svc = makeService(db, { tokens });
  // A plain request-body assertion (issuer+subject+verified+email) is not a verified confirmation.
  await expectRejects(
    svc.linkLegacyOwner({
      ...claimRequest, proofToken: proof.token,
      confirmation: { issuer: ISSUER, subject: 'sub-owner-1', verified: true, email: 'owner@synthetic.invalid' },
    }),
    'identity/verification-failed', 422,
  );
  // Email alone is never accepted as identity proof.
  await expectRejects(
    svc.completeLink({ claimId: pending.id, proofToken: proof.token, confirmation: { email: 'owner@synthetic.invalid', verified: true } }),
    'identity/verification-failed', 422,
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);

  // The verifier result must bind the exact issuer + subject of the claim.
  const mismatch = makeService(db, { tokens: tokensFor(['tok-mismatch', 'someone-else']) });
  await expectRejects(
    mismatch.completeLink({ claimId: pending.id, proofToken: proof.token, confirmation: { idToken: 'tok-mismatch' } }),
    'identity/subject-mismatch', 422,
  );
  const issuerMismatch = makeService(db, { tokens: tokensFor(['tok-issuer', 'sub-owner-1', 'https://other-idp.shall.test']) });
  await expectRejects(
    issuerMismatch.completeLink({ claimId: pending.id, proofToken: proof.token, confirmation: { idToken: 'tok-issuer' } }),
    'identity/subject-mismatch', 422,
  );
  // A throwing verifier is a failed verification, not a 500.
  const throwing = new AccountMigrationService(db, { now: () => new Date(FIXED), verifyIdentity: () => { throw new Error('bad signature'); } });
  await expectRejects(
    throwing.completeLink({ claimId: pending.id, proofToken: proof.token, confirmation: validConfirmation }),
    'identity/verification-failed', 422,
  );
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);

  // After the failed attempts the SAME pending claim + SAME unused proof can still be completed.
  const linked = await svc.completeLink({ claimId: pending.id, proofToken: proof.token, confirmation: validConfirmation });
  assert.equal(linked.linked, true);
  assert.equal(linked.idempotent, false);
  assert.equal(linked.identityCreated, true);
  assert.equal(linked.identity.issuer, ISSUER);
  assert.equal(linked.identity.subject, 'sub-owner-1');
  assert.equal(linked.account.id, 'acc_u_owner');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 1);
});

test('no first-login admin: verified identities cannot create users/accounts, claim data or change roles', async (t) => {
  // Fresh store with no legacy owner: a verified identity has nothing legitimate to link to.
  {
    const { db } = tempStore(t);
    migrate(db);
    const svc = makeService(db, { tokens: tokensFor(['tok-new', 'sub-new-admin']) });
    const proofRequest = { ownerUserId: 'u_new_admin' };
    expectThrows(() => svc.issueOwnerProof(proofRequest), 'migration/owner-required', 403);
    const never = svc.issueOwnerProof;
    assert.equal(typeof never, 'function');
    await expectRejects(
      svc.linkLegacyOwner({
        ownerUserId: 'u_new_admin', issuer: ISSUER, subject: 'sub-new-admin',
        idempotencyKey: 'first-login', proofToken: 'not-a-proof', confirmation: { idToken: 'tok-new' },
      }),
      'migration/owner-required', 403,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 0);
  }

  // Legacy store: a non-owner member cannot link, and verified-identity claims cannot
  // smuggle roles into the principal.
  const db = seededLegacyDb(t);
  const tokens = new Map([
    ['tok-owner', { verified: true, issuer: ISSUER, subject: 'sub-owner-1', verifiedAt: FIXED, method: 'synthetic-id-token', role: 'platform_admin', roles: ['platform_admin'] }],
    ['tok-member', { verified: true, issuer: ISSUER, subject: 'sub-member', verifiedAt: FIXED, method: 'synthetic-id-token' }],
  ]);
  const svc = new AccountMigrationService(db, { now: () => new Date(FIXED), verifyIdentity: makeVerifier(tokens) });

  expectThrows(() => svc.issueOwnerProof({ ownerUserId: 'u_member' }), 'migration/owner-required', 403);
  expectThrows(() => svc.prepareLink({ ownerUserId: 'u_member', issuer: ISSUER, subject: 'sub-member', idempotencyKey: 'member-link' }), 'migration/owner-required', 403);
  expectThrows(() => svc.prepareLink({ ownerUserId: 'u_suspended', issuer: ISSUER, subject: 'sub-suspended', idempotencyKey: 'susp-link' }), 'migration/owner-required', 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);

  const usersBefore = snapshotLegacy(db).users;
  const membersBefore = snapshotLegacy(db).org_members;
  const proof = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  const result = await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'owner-link',
    proofToken: proof.token, confirmation: { idToken: 'tok-owner' },
  });
  assert.equal(result.linked, true);
  assert.deepEqual(snapshotLegacy(db).users, usersBefore);
  assert.deepEqual(snapshotLegacy(db).org_members, membersBefore);
  const principal = svc.principalForAccount('acc_u_owner');
  assert.equal(principal.platformRole, 'org_owner');
  assert.equal(principal.isOwner, true);
  assert.equal(principal.roles.includes('platform_admin'), false);
  assert.equal(svc.principalHasRole(principal, 'platform_admin'), false);
});

// ---------------------------------------------------------------------------
// local owner proof token
// ---------------------------------------------------------------------------

test('local owner proof token is explicit, owner-bound, expiring, one-time and hash-only', async (t) => {
  const db = seededLegacyDb(t);
  let nowMs = Date.parse(FIXED);
  const now = () => new Date(nowMs);
  const tokens = tokensFor(
    ['tok-owner-a', 'sub-owner-a'],
    ['tok-owner-b', 'sub-owner-b'],
    ['tok-other-a', 'sub-other-a'],
  );
  const svc = makeService(db, { now, tokens });
  const confirmationFor = (token) => ({ idToken: token });

  const proof = svc.issueOwnerProof({ ownerUserId: 'u_owner', ttlMs: 60_000 });
  assert.equal(typeof proof.token, 'string');
  assert.ok(proof.token.length >= 32);
  assert.equal(proof.proofId.startsWith('proof_'), true);
  assert.equal(proof.expiresAt, new Date(nowMs + 60_000).toISOString());
  const stored = db.prepare('SELECT * FROM shall_account_owner_proofs WHERE id = ?').get(proof.proofId);
  assert.equal(stored.owner_user_id, 'u_owner');
  assert.equal(stored.token_hash, hashAccountToken(proof.token));
  assert.ok(!Object.values(stored).some((value) => typeof value === 'string' && value.includes(proof.token)), 'raw proof token must not be stored');
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM shall_account_migration_audit').all()).includes(proof.token), 'raw proof token must never reach the audit');

  const req = { ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-a', idempotencyKey: 'proof-link-1' };
  const pending = svc.prepareLink(req);
  assert.equal(pending.status, 'pending');

  await expectRejects(svc.completeLink({ claimId: pending.id, proofToken: 'not-the-issued-token', confirmation: confirmationFor('tok-owner-a') }), 'proof/invalid', 403);
  const otherProof = svc.issueOwnerProof({ ownerUserId: 'u_other' });
  await expectRejects(svc.completeLink({ claimId: pending.id, proofToken: otherProof.token, confirmation: confirmationFor('tok-owner-a') }), 'proof/owner-mismatch', 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);

  // Expired proof is rejected, and the pending claim can still be completed with a fresh proof.
  const expiring = svc.issueOwnerProof({ ownerUserId: 'u_owner', ttlMs: 1_000 });
  nowMs += 2_000;
  await expectRejects(svc.completeLink({ claimId: pending.id, proofToken: expiring.token, confirmation: confirmationFor('tok-owner-a') }), 'proof/expired', 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);

  const freshProof = svc.issueOwnerProof({ ownerUserId: 'u_owner', ttlMs: 60_000 });
  const linked = await svc.completeLink({ claimId: pending.id, proofToken: freshProof.token, confirmation: confirmationFor('tok-owner-a') });
  assert.equal(linked.linked, true);
  const consumed = db.prepare('SELECT consumed_at, consumed_by_claim_id FROM shall_account_owner_proofs WHERE id = ?').get(freshProof.proofId);
  assert.ok(consumed.consumed_at);
  assert.equal(consumed.consumed_by_claim_id, pending.id);

  // Reusing the consumed token for a different identity claim is rejected.
  const pendingB = svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-b', idempotencyKey: 'proof-link-2' });
  await expectRejects(svc.completeLink({ claimId: pendingB.id, proofToken: freshProof.token, confirmation: confirmationFor('tok-owner-b') }), 'proof/consumed', 409);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);

  // Idempotent replay with the already-consumed proof returns the same linked result.
  const replay = await svc.completeLink({ claimId: pending.id, proofToken: freshProof.token, confirmation: confirmationFor('tok-owner-a') });
  assert.equal(replay.idempotent, true);
  assert.equal(replay.claimId, pending.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);
});

// ---------------------------------------------------------------------------
// transactional, idempotent, interrupted rerun, resumed claim
// ---------------------------------------------------------------------------

test('link is transactional, idempotent and resumes an interrupted pending claim', async (t) => {
  const db = seededLegacyDb(t);
  let nowMs = Date.parse(FIXED);
  const tokens = tokensFor(['tok-owner', 'sub-owner-1']);
  const svc = makeService(db, { now: () => new Date(nowMs), tokens });
  const confirmation = { idToken: 'tok-owner' };

  const first = svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'interrupt-1' });
  assert.equal(first.status, 'pending');
  assert.equal(first.created, true);
  assert.equal(first.resumed, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_audit WHERE event = ?').get('claim_prepared').n, 1);

  // Rerun after an interruption returns the SAME claim marker, never a duplicate.
  const resumed = svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'interrupt-1' });
  assert.equal(resumed.id, first.id);
  assert.equal(resumed.created, false);
  assert.equal(resumed.resumed, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_claims').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_audit WHERE event = ?').get('claim_prepared').n, 1);

  // Same idempotency key with a different payload is a conflict.
  expectThrows(() => svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-other', idempotencyKey: 'interrupt-1' }), 'claim/idempotency-conflict', 409);
  expectThrows(() => svc.prepareLink({ ownerUserId: 'u_other', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'interrupt-1' }), 'claim/idempotency-conflict', 409);

  const proof = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  const legacyBefore = snapshotLegacy(db);

  // Force a mid-transaction failure: the audit insert aborts AFTER the identity insert.
  db.exec(`CREATE TRIGGER test_abort_link_audit BEFORE INSERT ON shall_account_migration_audit
    WHEN NEW.event = 'link_committed' BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END;`);
  await assert.rejects(
    svc.completeLink({ claimId: first.id, proofToken: proof.token, confirmation }),
    /synthetic audit failure|constraint/i,
  );
  // Nothing half-applied: identity rolled back, claim still pending, proof unused, no audit.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
  assert.equal(svc.getClaim(first.id).status, 'pending');
  assert.equal(db.prepare('SELECT consumed_at FROM shall_account_owner_proofs WHERE token_hash = ?').get(hashAccountToken(proof.token)).consumed_at, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_audit WHERE event = ?').get('link_committed').n, 0);
  db.exec('DROP TRIGGER test_abort_link_audit');

  // Recovery: the same pending claim + same unused proof completes after the fault is gone.
  const linked = await svc.completeLink({ claimId: first.id, proofToken: proof.token, confirmation });
  assert.equal(linked.linked, true);
  assert.equal(linked.idempotent, false);
  assert.equal(linked.identityCreated, true);
  assert.equal(linked.claim.status, 'linked');
  assert.equal(linked.claim.id, first.id);
  assert.equal(linked.claim.idempotencyKey, 'interrupt-1');
  assert.equal(svc.getClaim(first.id).status, 'linked');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);
  assert.deepEqual(snapshotLegacy(db), legacyBefore);

  const auditCount = (event) => Number(db.prepare('SELECT COUNT(*) AS n FROM shall_account_migration_audit WHERE event = ?').get(event).n);
  const countsAfterLink = accountTableCounts(db);
  const consumedAt = db.prepare('SELECT consumed_at FROM shall_account_owner_proofs WHERE token_hash = ?').get(hashAccountToken(proof.token)).consumed_at;

  // Replay completeLink: same result, zero new rows, proof consumption unchanged.
  nowMs += 1_000;
  const replay = await svc.completeLink({ claimId: first.id, proofToken: proof.token, confirmation });
  assert.equal(replay.idempotent, true);
  assert.equal(replay.identityCreated, false);
  assert.equal(replay.claimId, first.id);
  assert.equal(replay.identity.id, linked.identity.id);
  assert.deepEqual(accountTableCounts(db), countsAfterLink);
  assert.equal(db.prepare('SELECT consumed_at FROM shall_account_owner_proofs WHERE token_hash = ?').get(hashAccountToken(proof.token)).consumed_at, consumedAt);
  assert.equal(auditCount('link_committed'), 1);

  // Replay the whole convenience call with the same key: idempotent, same claim.
  const replayAll = await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'interrupt-1',
    proofToken: proof.token, confirmation,
  });
  assert.equal(replayAll.idempotent, true);
  assert.equal(replayAll.claimId, first.id);
  assert.equal(replayAll.claimResumed, true);
  assert.equal(replayAll.claimPrepared, false);
  assert.deepEqual(accountTableCounts(db), countsAfterLink);

  // A different key for the same already-linked owner+identity returns the same claim.
  const alias = svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'interrupt-alias' });
  assert.equal(alias.id, first.id);
  assert.equal(alias.status, 'linked');
  assert.equal(alias.resumed, true);
  assert.equal(alias.created, false);
});

// ---------------------------------------------------------------------------
// collisions + scoped access
// ---------------------------------------------------------------------------

test('identity collisions are rejected without touching the other account and never copy data', async (t) => {
  const db = seededLegacyDb(t);
  const tokens = tokensFor(
    ['tok-owner-1', 'sub-shared'],
    ['tok-other-1', 'sub-race'],
    ['tok-owner-race', 'sub-race'],
    ['tok-other-own', 'sub-other-own'],
  );
  const svc = makeService(db, { tokens });
  const confirmation = (idToken) => ({ idToken });
  const legacyBefore = snapshotLegacy(db);

  // Owner links first.
  const proofOwner = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  const ownerLink = await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-shared', idempotencyKey: 'collision-owner',
    proofToken: proofOwner.token, confirmation: confirmation('tok-owner-1'),
  });
  assert.equal(ownerLink.linked, true);

  const tableCountsAfterOwner = accountTableCounts(db);

  // DB-level uniqueness: the same (issuer, subject) cannot be inserted twice, while the
  // same issuer with a different subject is a distinct identity.
  assert.throws(
    () => db.prepare(`INSERT INTO shall_account_identities (id, account_id, issuer, subject, verified_at, created_at)
      VALUES ('ident_duplicate', 'acc_u_owner', ?, 'sub-shared', ?, ?)`).run(ISSUER, FIXED, FIXED),
    /UNIQUE/,
  );
  db.prepare(`INSERT INTO shall_account_identities (id, account_id, issuer, subject, verified_at, created_at)
    VALUES ('ident_same_issuer', 'acc_u_owner', ?, 'sub-distinct', ?, ?)`).run(ISSUER, FIXED, FIXED);
  db.prepare("DELETE FROM shall_account_identities WHERE id = 'ident_same_issuer'").run();
  assert.deepEqual(accountTableCounts(db), tableCountsAfterOwner);

  // The other owner's same email is irrelevant; the same (issuer, subject) collides.
  const report = svc.reportAssociation({ ownerUserId: 'u_other', issuer: ISSUER, subject: 'sub-shared' });
  assert.equal(report.status, 'blocked');
  assert.equal(report.eligible, false);
  assert.equal(report.collision, true);
  assert.equal(report.alreadyLinked, false);
  const [blocker] = report.blockers;
  assert.equal(blocker.code, 'identity/collision');
  assert.equal(blocker.linkedAccountId, 'acc_u_owner');
  assert.equal(report.identity.subject, 'sub-shared');

  expectThrows(
    () => svc.prepareLink({ ownerUserId: 'u_other', issuer: ISSUER, subject: 'sub-shared', idempotencyKey: 'collision-other' }),
    'identity/collision', 409,
  );

  // Race: two owners prepared for the same subject, owner A completes first, B collides
  // at completion. B's claim stays pending; B's proof is not consumed; nothing changes.
  const pendingB = svc.prepareLink({ ownerUserId: 'u_other', issuer: ISSUER, subject: 'sub-race', idempotencyKey: 'race-b' });
  assert.equal(pendingB.status, 'pending');
  const proofOwnerRace = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-race', idempotencyKey: 'race-a',
    proofToken: proofOwnerRace.token, confirmation: confirmation('tok-owner-race'),
  });
  const proofOther = svc.issueOwnerProof({ ownerUserId: 'u_other' });
  const countsBeforeCollision = accountTableCounts(db);
  await expectRejects(
    svc.completeLink({ claimId: pendingB.id, proofToken: proofOther.token, confirmation: confirmation('tok-other-1') }),
    'identity/collision', 409,
  );
  assert.equal(svc.getClaim(pendingB.id).status, 'pending');
  assert.equal(db.prepare('SELECT consumed_at FROM shall_account_owner_proofs WHERE token_hash = ?').get(hashAccountToken(proofOther.token)).consumed_at, null);
  assert.deepEqual(accountTableCounts(db), countsBeforeCollision);
  assert.equal(db.prepare("SELECT account_id FROM shall_account_identities WHERE issuer = ? AND subject = 'sub-race'").get(ISSUER).account_id, 'acc_u_owner');

  // A legitimate identity for the other owner only touches that owner's account.
  const otherOwn = await svc.linkLegacyOwner({
    ownerUserId: 'u_other', issuer: ISSUER, subject: 'sub-other-own', idempotencyKey: 'other-own',
    proofToken: proofOther.token, confirmation: confirmation('tok-other-own'),
  });
  assert.equal(otherOwn.linked, true);
  assert.equal(otherOwn.account.id, 'acc_u_other');
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shall_account_identities WHERE account_id = 'acc_u_other'").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shall_account_identities WHERE account_id = 'acc_u_owner'").get().n, 2);

  // Legacy data is never rewritten or copied.
  assert.deepEqual(snapshotLegacy(db), legacyBefore);

  // Principal-scoped access: each owner sees only its own tenant's workspaces/projects.
  const ownerPrincipal = svc.principalForAccount('acc_u_owner');
  const otherPrincipal = svc.principalForAccount('acc_u_other');
  assert.deepEqual(svc.workspacesForPrincipal(ownerPrincipal).map((w) => w.id), ['w_owner_1', 'w_owner_2', 'w_owner_3']);
  assert.deepEqual(svc.workspacesForPrincipal(otherPrincipal).map((w) => w.id), ['w_other']);
  assert.equal(svc.assertProjectAccess(ownerPrincipal, 'p_owner_1').workspace_id, 'w_owner_1');
  assert.equal(svc.assertProjectAccess(otherPrincipal, 'p_other_1').workspace_id, 'w_other');
  expectThrows(() => svc.assertProjectAccess(ownerPrincipal, 'p_other_1'), 'principal/project-not-found', 404);
  expectThrows(() => svc.assertProjectAccess(otherPrincipal, 'p_owner_1'), 'principal/project-not-found', 404);
  assert.equal(svc.principalHasRole(ownerPrincipal, 'org_owner'), true);
  assert.equal(svc.principalHasRole(ownerPrincipal, 'platform_admin'), false);
  assert.equal(svc.principalHasRole(otherPrincipal, 'org_owner'), true);
  assert.equal(svc.principalHasRole(otherPrincipal, 'org_admin'), false);
});

// ---------------------------------------------------------------------------
// rollback + recovery audit
// ---------------------------------------------------------------------------

test('rollback removes only the linked identity, revokes sessions, is append-only audited and allows relink', async (t) => {
  const db = seededLegacyDb(t);
  const tokens = tokensFor(
    ['tok-owner-1', 'sub-owner-1'],
    ['tok-owner-2', 'sub-owner-1'],
    ['tok-owner-extra', 'sub-owner-extra'],
    ['tok-member', 'sub-member'],
  );
  const svc = makeService(db, { tokens });
  const confirmation = (idToken) => ({ idToken });
  const legacyBefore = snapshotLegacy(db);

  const proof1 = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  const link = await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'rollback-link-1',
    proofToken: proof1.token, confirmation: confirmation('tok-owner-1'),
  });
  assert.equal(link.linked, true);
  assert.equal(link.claimPrepared, true);
  const oldIdentityId = link.identity.id;
  const session = svc.createSessionForUser({ userId: 'u_owner' });
  assert.equal(svc.resolveSession(session.token).principal.accountId, 'acc_u_owner');

  // Someone who is not an active legacy owner cannot roll back.
  expectThrows(() => svc.rollbackLink({ claimId: link.claimId, actorUserId: 'u_member', reason: 'nope' }), 'migration/owner-required', 403);

  const pending = svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-extra', idempotencyKey: 'rollback-extra' });
  expectThrows(() => svc.rollbackLink({ claimId: pending.id, actorUserId: 'u_owner', reason: 'not linked' }), 'claim/not-linked', 409);

  const rolledBack = svc.rollbackLink({ claimId: link.claimId, actorUserId: 'u_owner', reason: 'synthetic rollback test' });
  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(rolledBack.removedIdentityId, oldIdentityId);
  assert.equal(rolledBack.sessionsRevoked, 1);
  assert.equal(rolledBack.rollbackReason, 'synthetic rollback test');
  assert.equal(rolledBack.rolledBackBy, 'u_owner');
  assert.ok(rolledBack.rolledBackAt);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 0);
  assert.deepEqual(snapshotLegacy(db), legacyBefore, 'rollback must not touch legacy data');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_accounts WHERE id = ?').get('acc_u_owner').n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shall_account_membership_roles r JOIN shall_account_memberships m ON m.id = r.membership_id WHERE m.account_id = 'acc_u_owner'").get().n, 2);
  expectThrows(() => svc.resolveSession(session.token), 'session/revoked', 401);

  const audit = svc.listAuditEvents({ claimId: link.claimId });
  assert.deepEqual(audit.map((event) => event.event), ['claim_prepared', 'link_committed', 'link_rolled_back']);
  assert.equal(audit[2].detail.reason, 'synthetic rollback test');
  assert.equal(audit[2].detail.removedIdentity.id, oldIdentityId);
  assert.equal(audit[2].detail.sessionsRevoked, 1);
  const proofAudit = svc.listAuditEvents({ accountId: 'acc_u_owner' }).filter((event) => event.event === 'proof_issued');
  assert.ok(proofAudit.length >= 1);
  assert.equal(proofAudit[0].actorUserId, 'u_owner');
  assert.equal(proofAudit[0].claimId, null);

  // Append-only audit: UPDATE/DELETE are rejected by the schema triggers.
  assert.throws(() => db.prepare("UPDATE shall_account_migration_audit SET event = 'tampered'").run(), /append-only/);
  assert.throws(() => db.prepare('DELETE FROM shall_account_migration_audit').run(), /append-only/);
  assert.equal(svc.listAuditEvents({ claimId: link.claimId }).length, 3);

  // A rolled_back claim cannot be resumed with the same idempotency key.
  expectThrows(
    () => svc.prepareLink({ ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'rollback-link-1' }),
    'claim/not-resumable', 409,
  );
  // After rollback a fresh claim for the same identity is allowed.
  const proof2 = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  const relink = await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-1', idempotencyKey: 'rollback-link-2',
    proofToken: proof2.token, confirmation: confirmation('tok-owner-2'),
  });
  assert.equal(relink.linked, true);
  assert.equal(relink.idempotent, false);
  assert.equal(relink.claimId === link.claimId, false);
  assert.notEqual(relink.identity.id, oldIdentityId);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, 1);
  assert.deepEqual(snapshotLegacy(db), legacyBefore);

  const ownerClaims = svc.listClaims({ ownerUserId: 'u_owner' });
  assert.deepEqual(ownerClaims.map((claim) => claim.status).sort(), ['linked', 'pending', 'rolled_back']);
  const events = svc.listAuditEvents({}).map((event) => event.event);
  assert.equal(events.filter((event) => event === 'link_committed').length, 2);
  assert.equal(events.filter((event) => event === 'link_rolled_back').length, 1);

  // The previously revoked session stays revoked after relink; a new session works.
  expectThrows(() => svc.resolveSession(session.token), 'session/revoked', 401);
  const freshSession = svc.createSessionForUser({ userId: 'u_owner' });
  assert.equal(svc.resolveSession(freshSession.token).principal.userId, 'u_owner');

  // Read-only recovery snapshot reports the rollback, relink and pending claim.
  const recoveryBefore = accountTableCounts(db);
  const recovery = svc.recoveryReport({ ownerUserId: 'u_owner' });
  assert.equal(recovery.dryRun, true);
  assert.equal(recovery.writes, false);
  assert.equal(recovery.accountId, 'acc_u_owner');
  assert.equal(recovery.identities.length, 1);
  assert.equal(recovery.identities[0].id, relink.identity.id);
  assert.equal(recovery.claims.length, 3);
  assert.equal(recovery.pendingClaims, 1);
  assert.equal(recovery.auditEvents.length, 8);
  assert.deepEqual(accountTableCounts(db), recoveryBefore);
});

// ---------------------------------------------------------------------------
// first-party sessions: hash-only, idle + absolute expiry, revocation
// ---------------------------------------------------------------------------

test('first-party sessions are hash-only with sliding idle expiry, absolute expiry and revocation', (t) => {
  const db = seededLegacyDb(t);
  let nowMs = Date.parse(FIXED);
  const svc = makeService(db, { now: () => new Date(nowMs) });

  const session = svc.createSessionForUser({ userId: 'u_owner', idleTtlMs: 60_000, absoluteTtlMs: 180_000 });
  assert.equal(session.accountId, 'acc_u_owner');
  assert.equal(typeof session.token, 'string');
  assert.ok(session.token.length >= 32);
  assert.equal(session.idleExpiresAt, new Date(nowMs + 60_000).toISOString());
  assert.equal(session.absoluteExpiresAt, new Date(nowMs + 180_000).toISOString());

  const row = db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(session.sessionId);
  assert.equal(row.token_hash, hashAccountToken(session.token));
  // DB-level guards: idle expiry can never exceed absolute expiry, token hashes are unique.
  assert.throws(
    () => db.prepare(`INSERT INTO shall_account_sessions
      (id, account_id, token_hash, created_at, last_seen_at, idle_ttl_ms, idle_expires_at, absolute_expires_at)
      VALUES ('sess_bad_range', 'acc_u_owner', ?, ?, ?, 60000, ?, ?)`)
      .run(hashAccountToken('bad-range-token'), FIXED, FIXED, '2099-01-02T00:00:00.000Z', '2099-01-01T00:00:00.000Z'),
    /CHECK/,
  );
  assert.throws(
    () => db.prepare(`INSERT INTO shall_account_sessions
      (id, account_id, token_hash, created_at, last_seen_at, idle_ttl_ms, idle_expires_at, absolute_expires_at)
      VALUES ('sess_dup_hash', 'acc_u_owner', ?, ?, ?, 60000, ?, ?)`)
      .run(row.token_hash, FIXED, FIXED, '2099-01-01T00:00:00.000Z', '2099-01-02T00:00:00.000Z'),
    /UNIQUE/,
  );
  assert.ok(!Object.values(row).some((value) => typeof value === 'string' && value.includes(session.token)), 'raw session token must not be stored');
  assert.ok(!JSON.stringify(row).includes(session.token));

  // Unknown/garbage tokens are rejected.
  expectThrows(() => svc.resolveSession('not-a-session-token'), 'session/invalid', 401);
  expectThrows(() => svc.resolveSession(''), 'session/invalid', 401);

  // Sliding idle expiry: touching within idle TTL extends it.
  nowMs += 30_000;
  const firstResolve = svc.resolveSession(session.token);
  assert.equal(firstResolve.principal.accountId, 'acc_u_owner');
  assert.equal(firstResolve.session.lastSeenAt, new Date(nowMs).toISOString());
  assert.equal(firstResolve.session.idleExpiresAt, new Date(nowMs + 60_000).toISOString());
  nowMs += 50_000; // 50s after last seen (< 60s idle), 80s after creation
  assert.equal(svc.resolveSession(session.token).principal.userId, 'u_owner');
  nowMs += 60_000; // exactly idle-expired since last touch
  expectThrows(() => svc.resolveSession(session.token), 'session/expired-idle', 401);

  // Absolute expiry: touching often cannot extend past the hard deadline.
  const absBase = nowMs;
  const absSession = svc.createSessionForUser({ userId: 'u_owner', idleTtlMs: 100_000, absoluteTtlMs: 180_000 });
  nowMs = absBase + 50_000;
  assert.equal(svc.resolveSession(absSession.token).session.idleExpiresAt, new Date(absBase + 150_000).toISOString());
  nowMs = absBase + 120_000;
  assert.equal(svc.resolveSession(absSession.token).session.idleExpiresAt, new Date(absBase + 180_000).toISOString(), 'idle expiry is capped at absolute expiry');
  nowMs = absBase + 175_000;
  assert.equal(svc.resolveSession(absSession.token).principal.accountId, 'acc_u_owner');
  nowMs = absBase + 180_000;
  expectThrows(() => svc.resolveSession(absSession.token), 'session/expired-absolute', 401);

  // Explicit revocation (by id, by token and for every session of an account).
  nowMs = absBase + 200_000;
  const revoked = svc.revokeSession({ sessionId: absSession.sessionId, reason: 'synthetic logout' });
  assert.ok(revoked.revokedAt);
  assert.equal(revoked.revokedReason, 'synthetic logout');
  expectThrows(() => svc.resolveSession(absSession.token), 'session/revoked', 401);
  assert.equal(svc.revokeSession({ sessionId: absSession.sessionId, reason: 'again' }).revokedAt, revoked.revokedAt, 'revocation is idempotent');

  const byToken = svc.createSessionForUser({ userId: 'u_owner' });
  expectThrows(() => svc.revokeSessionByToken({ token: 'unknown', reason: 'x' }), 'session/not-found', 404);
  assert.ok(svc.revokeSessionByToken({ token: byToken.token, reason: 'by token' }).revokedAt);
  expectThrows(() => svc.resolveSession(byToken.token), 'session/revoked', 401);

  const all = svc.createSessionForUser({ userId: 'u_owner' });
  assert.equal(svc.revokeAllSessions({ accountId: 'acc_u_owner', reason: 'global logout' }).revoked >= 1, true);
  expectThrows(() => svc.resolveSession(all.token), 'session/revoked', 401);

  // TTL validation and inactive accounts cannot get sessions.
  expectThrows(() => svc.createSession({ accountId: 'acc_u_owner', idleTtlMs: 0 }), 'migration/invalid-input', 400);
  expectThrows(() => svc.createSession({ accountId: 'acc_u_owner', idleTtlMs: 10_000, absoluteTtlMs: 5_000 }), 'session/invalid-ttl', 400);
  expectThrows(() => svc.createSession({ accountId: 'acc_u_owner', absoluteTtlMs: 10 ** 12 }), 'migration/invalid-input', 400);
  expectThrows(() => svc.createSessionForUser({ userId: 'u_suspended' }), 'account/inactive', 403);
  expectThrows(() => svc.createSession({ accountId: 'acc_missing' }), 'account/not-found', 404);
  assert.equal(DEFAULT_SESSION_IDLE_TTL_MS, 30 * 60 * 1000);
  assert.equal(DEFAULT_SESSION_ABSOLUTE_TTL_MS, 12 * 60 * 60 * 1000);

  // Defaults work and idle never exceeds absolute.
  const defaults = svc.createSession({ accountId: 'acc_u_owner' });
  assert.equal(defaults.idleTtlMs, DEFAULT_SESSION_IDLE_TTL_MS);
  assert.equal(defaults.absoluteExpiresAt, new Date(nowMs + DEFAULT_SESSION_ABSOLUTE_TTL_MS).toISOString());
  const small = svc.createSession({ accountId: 'acc_u_owner', absoluteTtlMs: 10_000 });
  assert.equal(small.idleTtlMs, Math.min(DEFAULT_SESSION_IDLE_TTL_MS, 10_000));
});

// ---------------------------------------------------------------------------
// principal helpers + self-asserted header rejection
// ---------------------------------------------------------------------------

test('principal helpers are user-scoped and any self-asserted owner/role header is rejected', async (t) => {
  const db = seededLegacyDb(t);
  const tokens = tokensFor(['tok-owner', 'sub-owner-principal']);
  const svc = makeService(db, { tokens });
  const proof = svc.issueOwnerProof({ ownerUserId: 'u_owner' });
  await svc.linkLegacyOwner({
    ownerUserId: 'u_owner', issuer: ISSUER, subject: 'sub-owner-principal', idempotencyKey: 'principal-link-1',
    proofToken: proof.token, confirmation: { idToken: 'tok-owner' },
  });

  const ownerPrincipal = svc.principalForAccount('acc_u_owner');
  assert.equal(ownerPrincipal.accountId, 'acc_u_owner');
  assert.equal(ownerPrincipal.userId, 'u_owner');
  assert.equal(ownerPrincipal.tenantId, 't_owner');
  assert.equal(ownerPrincipal.displayName, 'Legacy Owner');
  assert.equal(ownerPrincipal.platformRole, 'org_owner');
  assert.equal(ownerPrincipal.isOwner, true);
  assert.deepEqual(ownerPrincipal.roles, ['org_admin', 'org_owner']);
  assert.deepEqual(ownerPrincipal.memberships.map((m) => ({ organizationId: m.organizationId, roles: m.roles })), [
    { organizationId: 'o_owner', roles: ['org_owner'] },
    { organizationId: 'o_owner2', roles: ['org_admin'] },
  ]);
  assert.equal(ownerPrincipal.memberships.every((m) => m.status === 'active'), true);
  expectThrows(() => svc.principalForAccount('acc_missing'), 'principal/not-found', 404);

  // Both accounts are their own tenant scopes; neither leaks the other's workspaces/projects.
  const otherSession = svc.createSessionForUser({ userId: 'u_other' });
  const otherPrincipal = svc.principalForSessionToken(otherSession.token);
  assert.equal(otherPrincipal.accountId, 'acc_u_other');
  assert.deepEqual(svc.workspacesForPrincipal(ownerPrincipal).map((w) => w.id), ['w_owner_1', 'w_owner_2', 'w_owner_3']);
  assert.deepEqual(svc.workspacesForPrincipal(otherPrincipal).map((w) => w.id), ['w_other']);
  expectThrows(() => svc.assertProjectAccess(ownerPrincipal, 'p_other_1'), 'principal/project-not-found', 404);
  expectThrows(() => svc.assertProjectAccess(otherPrincipal, 'p_owner_1'), 'principal/project-not-found', 404);
  expectThrows(() => svc.workspacesForPrincipal(null), 'principal/invalid', 400);
  expectThrows(() => svc.assertProjectAccess({}, 'p_owner_1'), 'migration/invalid-input', 400);

  // A real first-party session bearer token authenticates the DB-derived principal.
  const session = svc.createSessionForUser({ userId: 'u_owner' });
  const authed = svc.authenticateRequest({ headers: { authorization: `Bearer ${session.token}` } });
  assert.equal(authed.principal.accountId, 'acc_u_owner');
  assert.equal(authed.principal.isOwner, true);
  assert.equal(authed.session.id, session.sessionId);
  // WHATWG Headers and raw pair arrays also work.
  assert.equal(svc.authenticateRequest({ headers: new Headers({ Authorization: `Bearer ${session.token}` }) }).principal.userId, 'u_owner');
  assert.equal(svc.authenticateRequest({ headers: [['authorization', `Bearer ${session.token}`]] }).principal.userId, 'u_owner');

  // Arbitrary self-asserted owner/role/user headers are rejected even alongside a valid session.
  const forgedHeaders = [
    'x-shall-owner-id', 'x-shall-role', 'x-shall-roles', 'x-shall-user-id', 'x-shall-account-id',
    'x-shall-tenant-id', 'x-shall-permissions', 'x-user-id', 'x-user-role', 'x-owner-id', 'x-role',
    'x-forwarded-user', 'x-forwarded-email', 'x-auth-request-user', 'x-auth-request-groups',
    'x-remote-user', 'remote-user', 'x-authenticated-user', 'x-ms-client-principal',
    'x-amzn-oidc-identity', 'x-goog-authenticated-user-email',
  ];
  for (const header of forgedHeaders) {
    assert.equal(isSelfAssertedIdentityHeader(header), true, `${header} must be treated as an identity header`);
    assert.throws(
      () => svc.authenticateRequest({ headers: { authorization: `Bearer ${session.token}`, [header]: 'u_owner' } }),
      (error) => {
        assert.ok(error instanceof AccountMigrationError);
        assert.equal(error.code, 'principal/self-asserted-identity');
        assert.equal(error.status, 400);
        assert.equal(error.details.header, header);
        return true;
      },
      `${header} must be rejected even with a valid session`,
    );
    // Even without any session credential, the identity assertion is rejected as such.
    expectThrows(() => svc.authenticateRequest({ headers: { [header]: 'platform_admin' } }), 'principal/self-asserted-identity', 400);
  }
  // Header names are case-insensitive.
  expectThrows(() => svc.authenticateRequest({ headers: { Authorization: `Bearer ${session.token}`, 'X-Shall-Role': 'platform_admin' } }), 'principal/self-asserted-identity', 400);
  // Arbitrary suffixed role headers are rejected too; safe non-identity headers pass.
  assert.equal(isSelfAssertedIdentityHeader('x-shall-some-owner-header'), true);
  assert.equal(isSelfAssertedIdentityHeader('x-shall-role-override'), true);
  for (const safe of ['authorization', 'content-type', 'x-request-id', 'x-forwarded-for', 'x-shall-token', 'x-user-agent']) {
    assert.equal(isSelfAssertedIdentityHeader(safe), false, `${safe} must not be misclassified`);
  }
  assert.doesNotThrow(() => assertNoSelfAssertedIdentityHeaders({ authorization: 'Bearer x', 'content-type': 'application/json', 'x-request-id': 'r1', 'x-forwarded-for': '127.0.0.1' }));

  // Missing / malformed credentials never fall back to a header-derived owner.
  expectThrows(() => svc.authenticateRequest({ headers: {} }), 'session/missing', 401);
  expectThrows(() => svc.authenticateRequest({ headers: { authorization: 'Basic dXNlcjpwYXNz' } }), 'session/invalid', 401);
  expectThrows(() => svc.authenticateRequest({ headers: { authorization: 'Bearer not-a-real-token' } }), 'session/invalid', 401);
  expectThrows(() => bearerTokenFromHeaders({ 'x-shall-token': 'whatever' }), 'session/missing', 401);
  assert.equal(svc.authenticateRequest({ headers: { authorization: `Bearer ${session.token}`, 'x-shall-token': 'legacy-pairing-token' } }).principal.userId, 'u_owner', 'only the Bearer credential is consulted');

  // Role escalation cannot come from headers: the DB-derived roles did not change.
  const after = svc.principalForAccount('acc_u_owner');
  assert.deepEqual(after.roles, ['org_admin', 'org_owner']);
  assert.equal(after.roles.includes('platform_admin'), false);
});

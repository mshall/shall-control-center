// V10 R02 — SW-562/R02 account security model: genuine product-db account
// evidence (migration 0069 + accountSecurity.js) wired into the default
// isolated restore -> restoreEvidenceAdapter -> restoreDrill flow.
//
// Covers: additive migration/backfill/triggers, explicit consent/revocation
// transitions, clean disposable restore resolving both account_manifest_missing
// blockers only from real product-ledger rows, and fail-closed controls for
// revoked source, withdrawn/absent consent, lower epochs, scope mismatch,
// corrupt/missing ledger and tampered manifest/restored DB.
//
// Synthetic temp-only data. No keychain/credentials tests are run by this file.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_ERROR_CODES,
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceAccountEvidence,
} from '../src/restoreEvidenceAdapter.js';
import {
  ACCOUNT_SECURITY_ERROR_CODES,
  ACCOUNT_SECURITY_TABLES,
  deleteAccount,
  ensureAccountSecurityState,
  grantAccountConsent,
  hasAccountSecurityLedgerSchema,
  readAccountSecurityLedger,
  revokeAccount,
  verifyAccountSecurityManifest,
  withdrawAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w562-account-security-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const T_WITHDRAW = '2026-12-23T00:20:00.000Z';
const T_REGANT = '2026-12-23T00:25:00.000Z';
const T_REVOKE = '2026-12-23T00:30:00.000Z';
const T_DELETE = '2026-12-23T00:40:00.000Z';
const BACKUP_ISO = '2026-12-23T04:00:00.000Z';
const RESTORE_ISO = '2026-12-23T05:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T06:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([Object.freeze({ id: 'device:d1', subject: 'd1' })]),
  published: Object.freeze([]),
});

const LEDGER_TABLES = Object.freeze([
  'shall_account_security_state',
  'shall_account_revocation',
  'shall_account_security_audit',
]);

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic Brand"}') },
  { path: 'capture-settings.json', mode: 0o600, bytes: Buffer.from('{"capture":false}') },
  { path: 'resource-profile-state.json', mode: 0o640, bytes: Buffer.from('{"synthetic":true}') },
  { path: 'plugin-connections.json', mode: 0o644, bytes: Buffer.from('{"format":"shall.plugin-connections.metadata","version":1,"scopes":[],"attempts":[]}') },
  { path: 'attachments/notes.txt', mode: 0o640, bytes: Buffer.from('synthetic attachment notes\n') },
  { path: 'attachments/nested/deep.txt', mode: 0o604, bytes: Buffer.from('synthetic nested attachment\n') },
  { path: 'previews/preview.bin', mode: 0o644, bytes: Buffer.from([0, 1, 2, 3, 255, 0]) },
  { path: 'game-projects/demo/index.html', mode: 0o644, bytes: Buffer.from('<h1>synthetic project</h1>') },
]);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W411_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W411_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W411_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W411_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W411_PRIVATE_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W411_SYMLINK_MARKER\n'), 0o600);
}

function seedDatabase(db) {
  const insert = (sql, ...params) => db.prepare(sql).run(...params);
  db.exec('BEGIN');
  try {
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't1', 'synthetic-tenant', 'Synthetic Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o1', 't1', 'Synthetic Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w1', 'o1', 'Synthetic Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u2', 't1', 'other@example.invalid', 'Synthetic Other', 'engineer', 'active');
    insert('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)', 'o1', 'u1', 'org_owner');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)',
      'p1', 'w1', 'Synthetic Project', 'existing', 'active');
    // Real product revocation evidence is per-device: d1 is revoked at the
    // devices row; d2 is pending enrolment. There is no account epoch here.
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)',
      'd1', 'u1', 'Synthetic Device', 'revoked', AT);
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)',
      'd2', 'u1', 'Synthetic Device Two', 'pending_enrollment');
    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'sch1', 'u1', 't1', 'w1', 'Synthetic Schedule', 'UTC', '{"kind":"daily"}',
      '2026-12-23T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap1', 'external_write', 'project', 'p1', 'synthetic-payload-hash', 'pending', 'u1');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // Policy-excluded identity/session and account-dependent rows.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W411_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'W411_INVITE_MARKER_0000000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W411_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W411_ISSUER_MARKER', 'W411_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)', 'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W411_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W411_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W411_ISSUER_MARKER', 'W411_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W411_OWNER_PROOF_MARKER_0000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W411_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W411_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

function resealAccountManifest(manifest) {
  const { seal: sealBefore, ...unsigned } = manifest;
  manifest.seal = { ...sealBefore, digest: sha256Hex(canonicalJson(unsigned)) };
  return manifest;
}

function tableColumns(db, table) {
  return db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all().map((column) => column.name);
}

function tablesNamed(db, fragment) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name).filter((name) => name.includes(fragment));
}

function consentOrEpochColumns(db) {
  const hits = [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map((row) => row.name);
  for (const table of tables) {
    for (const column of tableColumns(db, table)) {
      if (/consent|epoch/i.test(column)) hits.push(`${table}.${column}`);
    }
  }
  return hits.sort();
}

function rowsInCollectedTable(manifest, tableName) {
  const table = manifest.data.tables.find((entry) => entry.name === tableName);
  return table ? table.rows.length : null;
}


function migrateUpTo(db, limit) {
  const chosen = MIGRATION_FILES.slice(0, limit);
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`);
  const done = new Set(db.prepare('SELECT version FROM schema_migrations').all().map((row) => row.version));
  const ran = [];
  for (const file of chosen) {
    const version = file.replace(/\.sql$/, '');
    if (done.has(version)) continue;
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

function openDb(path) {
  return new DatabaseSync(path, { readOnly: true });
}

function ledgerOf(dbPath, accountId) {
  const db = openDb(dbPath);
  try {
    const read = readAccountSecurityLedger(db, accountId);
    assert.equal(read.ok, true, `ledger ${accountId} must be valid: ${read.problems}`);
    return read.ledger;
  } finally {
    db.close();
  }
}

function ledgerFromOpenDb(db, accountId) {
  const read = readAccountSecurityLedger(db, accountId);
  assert.equal(read.ok, true, `ledger ${accountId} must be valid: ${read.problems}`);
  return read.ledger;
}

function createFixture(t, { security = 'granted', migrationsUpTo = MIGRATION_FILES.length } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w562-account-security-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrationsUpTo === MIGRATION_FILES.length ? migrate(db) : migrateUpTo(db, migrationsUpTo);
  assert.equal(ran.length, migrationsUpTo);
  seedDatabase(db);
  if (migrationsUpTo === MIGRATION_FILES.length && security !== 'none') {
    ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT });
    if (security === 'granted' || security === 'withdrawn' || security === 'revoked' || security === 'multi') {
      grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
    }
    if (security === 'withdrawn') withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_WITHDRAW });
    if (security === 'revoked') revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REVOKE });
    if (security === 'multi') {
      ensureAccountSecurityState(db, { accountId: 'acc_u2', at: AT });
      grantAccountConsent(db, { accountId: 'acc_u2', actor: 'owner:u2', at: T_GRANT });
    }
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  chmodSync(dbPath, 0o640);
  seedProfile(live, root);
  return { root, live, dbPath, outDir: join(root, 'archives'), migrationsUpTo };
}

function mutations(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    return fn(db);
  } finally {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch { /* read-only or closed */ }
    db.close();
  }
}

function createBackup(fixture) {
  const created = createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir: fixture.outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(BACKUP_ISO),
  });
  assert.equal(created.ok, true);
  const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  return { created, verified };
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS,
  };
}

function collectSource(fixture, verified, profileId = 'w562-source') {
  const profilePaths = verified.meta.profile.files.map((file) => file.path).sort();
  return {
    profilePaths,
    manifest: collectRestoreDrillManifest({
      profileId,
      profilePath: realpathSync(fixture.live),
      dbPath: fixture.dbPath,
      rootDir: fixture.live,
      filePaths: profilePaths,
    }),
  };
}

function doRestore(fixture, created, extra = {}) {
  return restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: join(fixture.root, 'live-data-isolated-restore'),
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
    ...extra,
  });
}

function collectTarget(restored, profilePaths, profileId = 'w562-target') {
  return collectRestoreDrillManifest({
    profileId,
    profilePath: restored.targetDir,
    dbPath: join(restored.targetDir, 'shall-control-center.db'),
    rootDir: restored.targetDir,
    filePaths: profilePaths,
    isolated: true,
  });
}

function readReportAndReceipts(restored) {
  const report = JSON.parse(readFileSync(join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8'));
  const receipts = readFileSync(join(restored.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8')
    .trim().split('\n').map((line) => JSON.parse(line));
  return { report, receipts };
}

test('SW-562/R02 migration 0069: additive ledger, not_recorded backfill, monotonic/append-only triggers', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'shall-w562-migration-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'shall-control-center.db');
  const db = openStore(dbPath);
  migrateUpTo(db, MIGRATION_FILES.findIndex((file) => file.startsWith('0069_')));
  assert.equal(hasAccountSecurityLedgerSchema(db), false, 'pre-0069 schema has no account security ledger');
  seedDatabase(db);
  const ran = migrate(db);
  assert.deepEqual(ran, ['0069_v10_account_security', '0070_v8_marketplace_assets', '0071_v8_marketplace_favorites_collections']);
  assert.equal(hasAccountSecurityLedgerSchema(db), true);

  const states = db.prepare('SELECT * FROM shall_account_security_state ORDER BY account_id').all();
  assert.equal(states.length, 2, 'one state row backfilled per existing shall_accounts row');
  assert.deepEqual(states.map((row) => row.account_id), ['acc_u1', 'acc_u2']);
  for (const row of states) {
    assert.equal(row.consent_state, 'not_recorded', 'migration never fabricates consent');
    assert.equal(row.consent_epoch, 0);
    assert.equal(row.revocation_epoch, 0);
    assert.equal(row.revision, 1);
    assert.equal(row.lifecycle_state, 'active');
  }
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_revocation').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_security_audit').get().n, 0);
  assert.equal(migrate(db).length, 0, 're-running migrate is a no-op');
  assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);

  const read = readAccountSecurityLedger(db, 'acc_u1');
  assert.equal(read.ok, true);
  assert.equal(read.ledger.consentState, 'not_recorded');
  assert.equal(read.ledger.account.consentEpoch, 0);
  assert.deepEqual(read.ledger.account.revoked, []);

  grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
  assert.throws(() => db.exec("UPDATE shall_account_security_state SET consent_epoch = 0 WHERE account_id = 'acc_u1'"), /consent-state transition/);
  assert.throws(() => db.exec("UPDATE shall_account_security_state SET consent_state = 'withdrawn' WHERE account_id = 'acc_u1'"), /consent-state transition/);
  assert.throws(() => db.exec("UPDATE shall_account_security_state SET revision = 1 WHERE account_id = 'acc_u1'"), /must not regress/);
  assert.throws(() => db.exec("UPDATE shall_account_security_state SET account_id = 'acc_x' WHERE account_id = 'acc_u1'"), /must not regress/);
  assert.throws(() => db.exec("DELETE FROM shall_account_security_state WHERE account_id = 'acc_u1'"), /permanent/);
  assert.throws(() => db.exec("DELETE FROM shall_account_security_audit"), /append-only/);
  assert.throws(() => db.exec("UPDATE shall_account_security_audit SET actor = 'x'"), /append-only/);

  revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REVOKE });
  assert.throws(() => db.exec("UPDATE shall_account_security_state SET lifecycle_state = 'active' WHERE account_id = 'acc_u1'"), /terminal/);
  assert.throws(() => db.exec("UPDATE shall_account_revocation SET reason_code = 'consent_withdrawn'"), /append-only/);
  assert.throws(() => db.exec("DELETE FROM shall_account_revocation"), /append-only/);
  db.close();
});

test('SW-562/R02 consent/revocation transitions are explicit, transactional, monotonic and terminal', (t) => {
  const fixture = createFixture(t, { security: 'none' });
  const db = new DatabaseSync(fixture.dbPath);
  t.after(() => { try { db.close(); } catch { /* closed */ } });
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shall_account_security_state WHERE account_id = 'acc_u1'").get().n, 0,
    'no state row is inferred for accounts seeded after migration');
  const missing = readAccountSecurityLedger(db, 'acc_u1');
  assert.equal(missing.ok, false);
  assert.ok(missing.problems.includes('account_security_state_missing'));

  const ensured = ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT });
  assert.equal(ensured.created, true);
  assert.equal(ensured.ledger.consentState, 'not_recorded');
  assert.equal(ensured.ledger.consentEpoch, 0);
  assert.equal(ensureAccountSecurityState(db, { accountId: 'acc_u1' }).created, false, 'ensure is idempotent');

  assert.throws(() => grantAccountConsent(db, { accountId: 'acc_u1', at: T_GRANT }), /actor/);
  assert.throws(() => grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: 'not-a-date' }), /valid date/);
  const granted = grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
  assert.equal(granted.consentState, 'granted');
  assert.equal(granted.consentEpoch, 1);
  assert.equal(granted.revocationEpoch, 0);
  assert.equal(granted.auditRows.length, 1);
  assert.equal(granted.auditRows[0].action, 'consent_granted');
  assert.equal(granted.auditRows[0].actor, 'owner:u1');
  assert.match(granted.auditRows[0].detail_digest, /^[0-9a-f]{64}$/);
  assert.equal(granted.revocationRows.length, 0);
  assert.throws(() => grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REGANT }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.CONFLICT);
  assert.equal(ledgerFromOpenDb(db, 'acc_u1').consentEpoch, 1, 'duplicate grant did not increment');

  const withdrawn = withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_WITHDRAW });
  assert.equal(withdrawn.consentState, 'withdrawn');
  assert.equal(withdrawn.consentEpoch, 2);
  assert.equal(withdrawn.revocationEpoch, 1);
  assert.deepEqual(withdrawn.account.revoked, ['consent:withdrawn:acc_u1:1']);
  assert.equal(withdrawn.auditRows.length, 2);
  assert.equal(withdrawn.auditRows[1].action, 'consent_withdrawn');
  assert.throws(() => withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_WITHDRAW }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.CONFLICT);

  const regranted = grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REGANT });
  assert.equal(regranted.consentState, 'granted');
  assert.equal(regranted.consentEpoch, 3);
  assert.equal(regranted.revocationEpoch, 1);
  assert.deepEqual(regranted.account.revoked, ['consent:withdrawn:acc_u1:1'], 'revocation evidence never shrinks');

  const revoked = revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REVOKE });
  assert.equal(revoked.lifecycleState, 'revoked');
  assert.equal(revoked.revocationEpoch, 2);
  assert.deepEqual(revoked.account.revoked, ['account:revoked:acc_u1:2', 'consent:withdrawn:acc_u1:1']);
  assert.equal(revoked.auditRows.at(-1).action, 'account_revoked');
  assert.equal(db.prepare("SELECT status FROM shall_accounts WHERE id = 'acc_u1'").get().status, 'disabled');
  assert.throws(() => grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_DELETE }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED);
  assert.throws(() => withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_DELETE }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED);
  assert.throws(() => revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_DELETE }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.CONFLICT);

  // The legacy user-status projection must never resurrect a terminal account.
  const service = new AccountMigrationService(db, { now: () => new Date(T_DELETE) });
  const projected = service.ensureAccountForUser('u1');
  assert.equal(projected.status, 'disabled');
  assert.equal(ledgerFromOpenDb(db, 'acc_u1').lifecycleState, 'revoked');
  assert.throws(() => service.createSession({ accountId: 'acc_u1' }), (error) => error.code === 'account/inactive');

  // SW-604 (W598-F1): revoked is fully terminal — no revoked -> deleted path.
  assert.throws(() => deleteAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_DELETE }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_REVOKED);
  assert.equal(ledgerFromOpenDb(db, 'acc_u1').lifecycleState, 'revoked');
  assert.equal(ledgerFromOpenDb(db, 'acc_u1').revocationEpoch, 2);

  // Deletion remains available directly from a non-terminal state only.
  db.prepare("INSERT INTO users(id,tenant_id,email,display_name,role,status,created_at) VALUES ('u_deleted','t1','deleted@example.invalid','Synthetic Deleted','engineer','active',?)").run(AT);
  db.prepare("INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES ('acc_deleted','u_deleted','active',?,?)").run(AT, AT);
  ensureAccountSecurityState(db, { accountId: 'acc_deleted', at: AT });
  const deleted = deleteAccount(db, { accountId: 'acc_deleted', actor: 'owner:u1', at: T_DELETE });
  assert.equal(deleted.lifecycleState, 'deleted');
  assert.equal(deleted.revocationEpoch, 1);
  assert.deepEqual(deleted.account.revoked, ['account:deleted:acc_deleted:1']);
  assert.equal(deleted.auditRows.at(-1).action, 'account_deleted');
  assert.throws(() => deleteAccount(db, { accountId: 'acc_deleted', actor: 'owner:u1', at: T_DELETE }),
    (error) => error.code === ACCOUNT_SECURITY_ERROR_CODES.ACCOUNT_DELETED);

  // An explicit grant for an account with no state row first creates the
  // default not_recorded row, then records the grant (never inferred consent).
  const auto = grantAccountConsent(db, { accountId: 'acc_u2', actor: 'server:bootstrap', at: T_GRANT });
  assert.equal(auto.consentState, 'granted');
  assert.equal(auto.consentEpoch, 1);
  assert.equal(auto.auditRows[0].actor, 'server:bootstrap');

  // New accounts created after migration get only the default not_recorded row.
  db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('u3', 't1', 'third@example.invalid', 'Synthetic Third', 'engineer', 'active', AT);
  const created = service.ensureAccountForUser('u3');
  assert.equal(created.status, 'active');
  const third = ledgerFromOpenDb(db, 'acc_u3');
  assert.equal(third.consentState, 'not_recorded');
  assert.equal(third.consentEpoch, 0);
  assert.equal(third.revocationEpoch, 0);
});

test('SW-562/R02 clean disposable restore: genuine product-db account evidence resolves both blockers (pass, 0 blockers)', {
  timeout: 300_000,
}, async (t) => {
  const fixture = createFixture(t, { security: 'granted' });
  const { created, verified } = createBackup(fixture);
  const snapshotTable = (name) => verified.meta.db.snapshot.tables.find((table) => table.name === name);
  assert.equal(snapshotTable('shall_account_security_state').rows, 1, 'archive carries the account security ledger row');
  assert.equal(snapshotTable('shall_account_security_audit').rows, 1);
  assert.equal(snapshotTable('shall_account_revocation').rows, 0);
  assert.equal(snapshotTable('shall_accounts').rows, 0, 'account identity table stays excluded');
  assert.equal(snapshotTable('shall_account_sessions').rows, 0);
  const archiveEntity = verified.summary.excludedTableNames.includes('shall_account_security_state');
  assert.equal(archiveEntity, false, 'the security ledger is NOT an excluded table');

  const { profilePaths, manifest: sourceBefore } = collectSource(fixture, verified);
  const restored = doRestore(fixture, created);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');
  const { report, receipts } = readReportAndReceipts(restored);

  assert.equal(report.accountEvidence.schema, 'shall.isolated-full-restore.account-evidence.v1');
  assert.deepEqual(report.accountEvidence.provenance, { evidenceSource: 'product-db', productModel: 'present' });
  assert.equal(report.accountEvidence.accountId, 'acc_u1');
  for (const side of ['source', 'target']) {
    const manifest = report.accountEvidence[side];
    assert.equal(manifest.schema, 'shall.isolated-full-restore.account-manifest.v2');
    assert.equal(manifest.version, 2);
    assert.deepEqual(manifest.provenance, { evidenceSource: 'product-db', productModel: 'present' });
    assert.equal(manifest.side, side);
    assert.equal(manifest.binding.archiveSha256, report.archive.archiveSha256);
    assert.equal(manifest.binding.backupId, report.archive.backupId);
    assert.equal(verifyAccountSecurityManifest(manifest, { side }).ok, true);
  }
  const expectedAccount = { accountId: 'acc_u1', consentEpoch: 1, revocationEpoch: 0, revoked: [] };
  assert.deepEqual(report.accountEvidence.source.account, expectedAccount);
  assert.deepEqual(report.accountEvidence.target.account, expectedAccount);
  assert.equal(report.accountEvidence.source.ledger.consentState, 'granted');
  assert.equal(report.accountEvidence.source.ledger.lifecycleState, 'active');
  assert.equal(report.securitySnapshot.accountId, 'acc_u1');
  assert.equal(report.securitySnapshot.consentEpoch, 1);
  assert.equal(report.securitySnapshot.revocationEpoch, 0);
  assert.equal(report.accountManifest, undefined, 'no v1/caller-supplied manifest field exists');

  const authoritative = verifyRestoreAccountEvidence({ targetDir: restored.targetDir, passphrase: PASSPHRASE });
  assert.equal(authoritative.ok, true);
  assert.equal(authoritative.accountId, 'acc_u1');
  assert.deepEqual(authoritative.sourceAccount, expectedAccount);
  assert.deepEqual(authoritative.targetAccount, expectedAccount);
  const targetDb = new DatabaseSync(join(restored.targetDir, 'shall-control-center.db'), { readOnly: true });
  let targetCounts;
  try {
    targetCounts = {
      accounts: targetDb.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n,
      state: targetDb.prepare('SELECT COUNT(*) AS n FROM shall_account_security_state').get().n,
      audit: targetDb.prepare('SELECT COUNT(*) AS n FROM shall_account_security_audit').get().n,
    };
  } finally { targetDb.close(); }
  assert.deepEqual(targetCounts, { accounts: 0, state: 1, audit: 1 },
    'restored target keeps the ledger tombstone but no account/credential/session rows');

  const sourceAfter = {
    profileId: 'w562-source',
    manifest: collectRestoreDrillManifest({
      profileId: 'w562-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath,
      rootDir: fixture.live, filePaths: profilePaths,
    }),
  };
  const targetAfter = collectTarget(restored, profilePaths);
  const targetBefore = {
    profile: { profileId: 'w562-target', path: restored.targetDir },
    isolated: true, files: [], data: { tables: [] },
  };
  const evaluated = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup: verified,
    sourceBefore: sourceBefore, sourceAfter: sourceAfter.manifest,
    targetBefore, targetAfter,
    sourceProfileId: 'w562-source', targetProfileId: 'w562-target',
    planId: 'w562-clean-disposable-restore',
    expectedSchema: expectedSchema(),
    targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  const drill = evaluated.report;
  assert.deepEqual(evaluated.input.sourceBefore.account, expectedAccount);
  assert.deepEqual(evaluated.input.sourceAfter.account, expectedAccount);
  assert.deepEqual(evaluated.input.targetAfter.account, expectedAccount);
  assert.equal(drill.checks.security.ok, true);
  assert.equal(drill.checks.security.accountId, 'acc_u1');
  assert.equal(drill.checks.security.consentEpochDelta, 0);
  assert.equal(drill.checks.security.revocationEpochDelta, 0);
  assert.deepEqual(drill.blockers, []);
  assert.equal(drill.verdict, 'pass');
  assert.equal(drill.ok, true);
  assert.equal(drill.diff.identical, true);
  t.diagnostic(`SW-562 clean restore verdict: ${drill.verdict}, blockers: ${drill.blockers.length} (${JSON.stringify(countBlockers(drill))}), provenance product-db/present`);

  const verify = verifyServiceAccountEvidence(report, {
    sourceBefore, sourceAfter: sourceAfter.manifest, targetAfter, targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  });
  assert.equal(verify.ok, true);
  assert.equal(verify.accountId, 'acc_u1');

  // Tampered report object (even with a resealed manifest) must not attach.
  const mutated = structuredClone(report);
  mutated.accountEvidence.target.account.consentEpoch = 99;
  mutated.accountEvidence.target.ledger.consentEpoch = 99;
  const { seal: oldSeal, ...unsigned } = mutated.accountEvidence.target;
  mutated.accountEvidence.target.seal = {
    ...oldSeal,
    digest: sha256Hex(canonicalJson(unsigned)),
  };
  assert.equal(verifyAccountSecurityManifest(mutated.accountEvidence.target, { side: 'target' }).ok, true,
    'unkeyed seal is recomputable — that is why the DB is re-derived');
  const tamperedCheck = verifyServiceAccountEvidence(mutated, {
    sourceBefore, sourceAfter: sourceAfter.manifest, targetAfter, targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  });
  assert.equal(tamperedCheck.ok, false);
  assert.ok(tamperedCheck.problems.includes('account_evidence_report_mismatch'));

  // A consistently re-sealed report+receipt chain that disagrees with the
  // actual restored DB still fails the authoritative row re-derivation.
  const tamperedDir = join(fixture.root, 'tampered-target');
  cpSync(restored.targetDir, tamperedDir, { recursive: true });
  const reportPath = join(tamperedDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsPath = join(tamperedDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const copyReport = JSON.parse(readFileSync(reportPath, 'utf8'));
  copyReport.accountEvidence.target.account.consentEpoch = 42;
  copyReport.accountEvidence.target.ledger.consentEpoch = 42;
  const targetUnsigned = { ...copyReport.accountEvidence.target };
  delete targetUnsigned.seal;
  copyReport.accountEvidence.target.seal = {
    algorithm: 'sha256', canonicalization: 'canonicalJson',
    digest: sha256Hex(canonicalJson(targetUnsigned)),
  };
  const copyReportBytes = Buffer.from(JSON.stringify(copyReport, null, 2), 'utf8');
  const copyReportSha = sha256Hex(copyReportBytes);
  const copyReceipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  copyReceipts[1].artifacts.recoveryReport.sha256 = copyReportSha;
  copyReceipts[1].artifacts.recoveryReport.bytes = copyReportBytes.length;
  const { receiptHash: oldReceiptHash, ...receipt2Unsigned } = copyReceipts[1];
  void oldReceiptHash;
  copyReceipts[1].receiptHash = sha256Hex(canonicalJson(receipt2Unsigned));
  writeFileSync(reportPath, copyReportBytes);
  writeFileSync(receiptsPath, `${copyReceipts.map((row) => JSON.stringify(row)).join('\n')}\n`);
  assert.throws(() => verifyRestoreAccountEvidence({ targetDir: tamperedDir }),
    (error) => error.code === ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_EVIDENCE_TAMPERED);
  const tamperedEval = verifyServiceAccountEvidence(copyReport, {
    sourceBefore, sourceAfter: sourceAfter.manifest, targetAfter, targetDir: tamperedDir,
    passphrase: PASSPHRASE,
  });
  assert.equal(tamperedEval.ok, false);
  assert.equal(tamperedEval.errorCode, ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_EVIDENCE_TAMPERED);

  // A tampered restored DB ledger is detected by the same re-derivation.
  const dbTamperedDir = join(fixture.root, 'db-tampered-target');
  cpSync(restored.targetDir, dbTamperedDir, { recursive: true });
  const tamperDb = new DatabaseSync(join(dbTamperedDir, 'shall-control-center.db'));
  tamperDb.exec('DROP TRIGGER trg_shall_account_security_audit_no_delete');
  tamperDb.prepare("DELETE FROM shall_account_security_audit WHERE account_id = 'acc_u1'").run();
  tamperDb.close();
  assert.throws(() => verifyRestoreAccountEvidence({ targetDir: dbTamperedDir }),
    (error) => error.code === ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_EVIDENCE_TAMPERED);
});

test('SW-562/R02 account consent/revocation and scope gates fail closed before any target is created', {
  timeout: 300_000,
}, async (t) => {
  const expectCode = (fn, code, label) => {
    assert.throws(fn, (error) => {
      assert.equal(error.code, code, `${label}: ${error.message}`);
      return true;
    }, label);
  };

  // not_recorded (state exists, consent was never granted)
  {
    const fixture = createFixture(t, { security: 'none' });
    mutations(fixture.dbPath, (db) => ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT }));
    const { created } = createBackup(fixture);
    const targetDir = join(fixture.root, 'target');
    expectCode(() => doRestore(fixture, created, { targetDir }), ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_CONSENT_REQUIRED, 'not_recorded');
    assert.equal(existsSync(targetDir), false);
  }

  // withdrawn consent
  {
    const fixture = createFixture(t, { security: 'withdrawn' });
    const { created } = createBackup(fixture);
    const targetDir = join(fixture.root, 'target');
    expectCode(() => doRestore(fixture, created, { targetDir }), ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_CONSENT_REQUIRED, 'withdrawn');
    assert.equal(existsSync(targetDir), false);
  }

  // revoked source (terminal)
  {
    const fixture = createFixture(t, { security: 'revoked' });
    const { created } = createBackup(fixture);
    const targetDir = join(fixture.root, 'target');
    expectCode(() => doRestore(fixture, created, { targetDir }), ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_REVOKED, 'revoked');
    assert.equal(existsSync(targetDir), false);
  }

  // source advanced after backup: archive consent/revocation epochs are lower
  {
    const fixture = createFixture(t, { security: 'granted' });
    const { created } = createBackup(fixture);
    mutations(fixture.dbPath, (db) => {
      withdrawAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_WITHDRAW });
      grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REGANT });
    });
    const before = ledgerOf(fixture.dbPath, 'acc_u1');
    assert.equal(before.consentEpoch, 3);
    assert.equal(before.revocationEpoch, 1);
    const targetDir = join(fixture.root, 'target');
    let thrown = null;
    try { doRestore(fixture, created, { targetDir }); } catch (error) { thrown = error; }
    assert.equal(thrown?.code, ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_EPOCH_REGRESSED);
    assert.equal(thrown.details.epoch, 'consent');
    assert.equal(thrown.details.archive, 1);
    assert.equal(thrown.details.source, 3);
    assert.equal(existsSync(targetDir), false);
  }

  // source revoked after backup (archive still says granted/active)
  {
    const fixture = createFixture(t, { security: 'granted' });
    const { created } = createBackup(fixture);
    mutations(fixture.dbPath, (db) => revokeAccount(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_REVOKE }));
    const targetDir = join(fixture.root, 'target');
    expectCode(() => doRestore(fixture, created, { targetDir }), ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_REVOKED, 'revoked-after-backup');
    assert.equal(existsSync(targetDir), false);
  }

  // corrupt live ledger (audit row removed with the trigger dropped)
  {
    const fixture = createFixture(t, { security: 'granted' });
    const { created } = createBackup(fixture);
    mutations(fixture.dbPath, (db) => {
      db.exec('DROP TRIGGER trg_shall_account_security_audit_no_delete');
      db.prepare('DELETE FROM shall_account_security_audit WHERE account_id = ?').run('acc_u1');
    });
    const bad = ledgerOf_raw(fixture.dbPath, 'acc_u1');
    assert.equal(bad.ok, false);
    assert.ok(bad.problems.includes('account_security_state_missing') || bad.problems.includes('account_security_audit_chain_invalid'));
    const targetDir = join(fixture.root, 'target');
    expectCode(() => doRestore(fixture, created, { targetDir }), ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_LEDGER_INVALID, 'corrupt-ledger');
    assert.equal(existsSync(targetDir), false);
  }

  // missing state row with the delete trigger dropped (corrupt ledger)
  {
    const fixture = createFixture(t, { security: 'granted' });
    const { created } = createBackup(fixture);
    mutations(fixture.dbPath, (db) => {
      db.exec('PRAGMA foreign_keys = OFF;');
      db.exec('DROP TRIGGER trg_shall_account_security_state_no_delete');
      db.prepare('DELETE FROM shall_account_security_state WHERE account_id = ?').run('acc_u1');
    });
    const targetDir = join(fixture.root, 'target');
    // The live source ledger lost the state row the archive still carries;
    // the scope comparison fails closed before any target is created.
    expectCode(() => doRestore(fixture, created, { targetDir }), ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_SCOPE_MISMATCH, 'missing-ledger');
    assert.equal(existsSync(targetDir), false);
  }

  // multi-account ledger: ambiguous scope is refused, explicit accountId works
  {
    const fixture = createFixture(t, { security: 'multi' });
    const { verified } = createBackup(fixture);
    const created2 = createFullDatabaseBackup({
      dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
      passphrase: PASSPHRASE, security: SECURITY, now: new Date(BACKUP_ISO),
    });
    void verified;
    const targetA = join(fixture.root, 'target-scope-required');
    expectCode(() => doRestore(fixture, created2, { targetDir: targetA }),
      ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_SCOPE_REQUIRED, 'scope-required');
    assert.equal(existsSync(targetA), false);
    const targetB = join(fixture.root, 'target-scope-explicit');
    const scoped = doRestore(fixture, created2, { targetDir: targetB, accountId: 'acc_u2' });
    assert.equal(scoped.ok, true);
    assert.equal(scoped.report.accountEvidence.accountId, 'acc_u2');
    assert.deepEqual(scoped.report.accountEvidence.source.account,
      { accountId: 'acc_u2', consentEpoch: 1, revocationEpoch: 0, revoked: [] });
    assert.equal(scoped.securitySnapshot.accountId, 'acc_u2');
    // An accountId that is in the source ledger but not the requested archive
    // scope is still refused when the archive has a single scope.
    const fixture2 = createFixture(t, { security: 'granted' });
    const { created } = createBackup(fixture2);
    const targetC = join(fixture2.root, 'target-wrong-scope');
    expectCode(() => doRestore(fixture2, created, { targetDir: targetC, accountId: 'acc_u2' }),
      ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_SCOPE_MISMATCH, 'wrong-account-scope');
    assert.equal(existsSync(targetC), false);
  }
});

test('SW-562/R02 legacy/account-free archives keep the honest 2-blocker verdict; later migration cannot fabricate evidence', {
  timeout: 300_000,
}, async (t) => {
  // Archive built at the previous head (no 0069 ledger). Restore migrates it:
  // shall_accounts is excluded/empty in the archive, so 0069 backfills no
  // state rows; no account evidence is emitted and both blockers remain.
  const fixture = createFixture(t, { migrationsUpTo: MIGRATION_FILES.findIndex((file) => file.startsWith('0069_')) });
  {
    const checkDb = openDb(fixture.dbPath);
    try { assert.equal(hasAccountSecurityLedgerSchema(checkDb), false); } finally { checkDb.close(); }
  }
  const { created, verified } = createBackup(fixture);
  const { profilePaths, manifest: sourceBefore } = collectSource(fixture, verified);
  const restored = doRestore(fixture, created);
  assert.equal(restored.ok, true);
  const { report, receipts } = readReportAndReceipts(restored);
  assert.equal(report.accountEvidence, null, 'no account evidence is fabricated for a pre-0069 archive');
  assert.equal(report.securitySnapshot.accountId, null);
  assert.equal(report.securitySnapshot.consentEpoch, null);
  const targetDb = new DatabaseSync(join(restored.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM shall_account_security_state').get().n, 0);
  } finally { targetDb.close(); }
  assert.throws(() => verifyRestoreAccountEvidence({ targetDir: restored.targetDir }),
    (error) => error.code === ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_EVIDENCE_TAMPERED);

  const sourceAfter = collectRestoreDrillManifest({
    profileId: 'w562-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath,
    rootDir: fixture.live, filePaths: profilePaths,
  });
  const targetAfter = collectTarget(restored, profilePaths);
  const targetBefore = {
    profile: { profileId: 'w562-target', path: restored.targetDir }, isolated: true, files: [], data: { tables: [] },
  };
  const evaluated = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup: verified,
    sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w562-source', targetProfileId: 'w562-target',
    planId: 'w562-legacy-archive',
    expectedSchema: expectedSchema(),
    targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  // Older archive/source schema (pre-0069, 67 migrations) cannot pass the current plan;
  // the two account blockers are still present (not silently zeroed).
  assert.ok(evaluated.report.blockers.some((blocker) => blocker.code === 'restoreDrill/account_manifest_missing'));
  const counts = countBlockers(evaluated.report);
  assert.equal(counts.account_manifest_missing, 2);
  assert.equal(evaluated.input.sourceBefore.account, undefined);
  assert.equal(evaluated.input.targetAfter.account, undefined);

  // An old archive restored into a source that has since migrated and gained
  // a real ledger is refused as missing ledger evidence.
  const fixture2 = createFixture(t, { migrationsUpTo: MIGRATION_FILES.findIndex((file) => file.startsWith('0069_')) });
  const backup2 = createBackup(fixture2);
  mutations(fixture2.dbPath, (db) => {
    migrate(db);
    const state = ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT });
    void state;
    grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
  });
  const target2 = join(fixture2.root, 'target');
  assert.throws(() => doRestore(fixture2, backup2.created, { targetDir: target2 }),
    (error) => error.code === ISOLATED_RESTORE_ERROR_CODES.ACCOUNT_SECURITY_LEDGER_MISSING);
  assert.equal(existsSync(target2), false);
});


function ledgerOf_raw(dbPath, accountId) {
  const db = openDb(dbPath);
  try { return readAccountSecurityLedger(db, accountId); } finally { db.close(); }
}

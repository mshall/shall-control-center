// V10 R02 / C4 — SAFE isolated full-database restore service tests.
//
// Synthetic temp dirs only. No owner/real dataDir, no HTTP route, no browser,
// no live restore or promotion. The fixture uses the canonical promise chain
// (real 70 migrations) and the real encrypted-backup module; the service is
// imported directly from the additive module this branch adds.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_AUDIT_DIRECTORY,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_RECEIPT_SCHEMA,
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_REPORT_SCHEMA,
  createFullDatabaseBackup,
  preflightIsolatedRestoreTarget,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
} from '../src/isolatedRestoreService.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_SCHEMA_VERSION = MIGRATION_FILES.length;
const PASSPHRASE = 'synthetic-only-passphrase-358-r02';
const AT = '2026-12-23T00:00:00.000Z';
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});
const MARKERS = Object.freeze([
  'SYNTHETIC_ROOT_ENV_MARKER',
  'SYNTHETIC_ROOT_CRED_MARKER',
  'SYNTHETIC_ATTACH_ENV_MARKER',
  'SYNTHETIC_ATTACH_CRED_MARKER',
  'SYNTHETIC_SESSION_MARKER',
  'SYNTHETIC_INVITE_MARKER',
  'SYNTHETIC_PAIRING_MARKER',
  'SYNTHETIC_REMOTE_SESSION_MARKER',
  'SYNTHETIC_ACCOUNT_SESSION_MARKER',
  'SYNTHETIC_OWNER_PROOF_MARKER',
  'SYNTHETIC_CLAIM_MARKER',
  'SYNTHETIC_ISSUER_MARKER',
  'SYNTHETIC_SUBJECT_MARKER',
  'SYNTHETIC_AUDIT_DETAIL_MARKER',
  'SYNTHETIC_SHARE_DETAIL_MARKER',
  'SYNTHETIC_DISALLOWED_SECRET_MARKER',
  'SYNTHETIC_SYMLINK_MARKER',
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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function treeFingerprint(root) {
  if (!existsSync(root)) return null;
  const entries = [];
  const walk = (abs, rel) => {
    const stat = lstatSync(abs);
    const mode = stat.mode & 0o777;
    if (stat.isSymbolicLink()) {
      entries.push({ path: rel, type: 'symlink', link: readlinkSync(abs) });
      return;
    }
    if (stat.isDirectory()) {
      entries.push({ path: rel, type: 'dir', mode });
      for (const name of readdirSync(abs).sort()) walk(join(abs, name), rel ? `${rel}/${name}` : name);
      return;
    }
    entries.push({ path: rel, type: 'file', mode, size: stat.size, sha256: sha256(readFileSync(abs)) });
  };
  walk(root, '');
  return entries;
}

function filesUnder(root) {
  const out = [];
  const walk = (abs, rel) => {
    for (const name of readdirSync(abs).sort()) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = lstatSync(childAbs);
      if (stat.isDirectory()) { walk(childAbs, childRel); continue; }
      if (stat.isFile()) out.push(childRel);
    }
  };
  walk(root, '');
  return out;
}

function assertNoMarkers(where, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(String(value));
  for (const marker of MARKERS) {
    assert.equal(bytes.includes(Buffer.from(marker)), false, `${where} leaked marker ${marker}`);
  }
}

function assertNoMarkersInTree(root) {
  for (const relativePath of filesUnder(root)) {
    assertNoMarkers(relativePath, readFileSync(join(root, relativePath)));
  }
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
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)', 'p1', 'w1', 'Synthetic Project', 'existing', 'active');
    insert('INSERT INTO devices(id,user_id,name) VALUES (?,?,?)', 'd1', 'u1', 'Synthetic Device');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // Session/token rows: these markers must never survive the archive or restore.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'SYNTHETIC_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'SYNTHETIC_INVITE_MARKER_0000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'SYNTHETIC_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');

    // Account/identity/proof/migration and dependent share rows.
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'SYNTHETIC_ISSUER_MARKER', 'SYNTHETIC_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)',
      'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'SYNTHETIC_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'SYNTHETIC_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'SYNTHETIC_ISSUER_MARKER', 'SYNTHETIC_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'SYNTHETIC_CLAIM_MARKER_000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"SYNTHETIC_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"SYNTHETIC_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('SYNTHETIC_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"SYNTHETIC_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('SYNTHETIC_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"SYNTHETIC_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('SYNTHETIC_DISALLOWED_SECRET_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('SYNTHETIC_SYMLINK_MARKER\n'), 0o600);
  symlinkSync(join(root, 'outside-secret.txt'), join(live, 'attachments/link-out.txt'));
}

function createFixture(t, { migrationsUpTo = MIGRATION_FILES.length } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-r02-c4-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrationsUpTo === MIGRATION_FILES.length ? migrate(db) : migrateUpTo(db, migrationsUpTo);
  assert.equal(ran.length, migrationsUpTo, 'fixture applied the requested number of migrations');
  seedDatabase(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  chmodSync(dbPath, 0o640);
  seedProfile(live, root);
  return { root, live, dbPath, migrationsUpTo, outDir: join(root, 'archives') };
}

function backupFixture(fixture, now = new Date('2026-12-23T01:02:03.000Z')) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir: fixture.outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now,
  });
}

function assertThrowsCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.equal(error.code, code);
    return true;
  });
}

test('SW-358/R02/C4: create → verify → isolated restore reproduces kept rows/files/modes, removes secret state, migrates and audits', (t) => {
  const fixture = createFixture(t);
  const liveBefore = treeFingerprint(fixture.live);

  const created = backupFixture(fixture);
  assert.equal(created.ok, true);
  const expectedExcluded = created.summary.excludedTableRowCount;
  assert.ok(expectedExcluded > 0);
  assert.equal(existsSync(created.archivePath), true);
  assert.equal(statSync(created.archivePath).mode & 0o777, 0o600);
  assert.equal(filesUnder(fixture.outDir).length, 1, 'only the encrypted archive remains in outDir; no plaintext snapshot');
  const archiveBytes = readFileSync(created.archivePath);
  assertNoMarkers('encrypted archive bytes', archiveBytes);
  assert.equal(treeFingerprint(fixture.live).length, liveBefore.length, 'create did not add/remove a live path');
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'create did not modify the live dataDir');

  const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.schema.version, EXPECTED_SCHEMA_VERSION);
  assert.equal(verified.summary.db.schemaVersion, EXPECTED_SCHEMA_VERSION);
  // 168 tables before migration 0069 + 3 account security ledger tables.
  assert.equal(verified.summary.db.tableCount, 175);
  assert.equal(verified.summary.profileFileCount, PROFILE.length);
  assert.equal(verified.summary.excludedFileCount, 4);
  assert.equal(verified.summary.excludedTableRowCount, expectedExcluded);
  assert.deepEqual(verified.security.epochs, SECURITY.epochs);
  const excludedPaths = verified.manifest.excluded.map((entry) => entry.path).sort();
  assert.deepEqual(excludedPaths, ['.env', 'attachments/.env', 'attachments/credentials.json', 'credentials.json']);
  for (const entry of verified.manifest.excluded) {
    assert.deepEqual(Object.keys(entry).sort(), ['path', 'reason', ...(entry.rule ? ['rule'] : [])].sort());
  }
  assert.equal(verified.meta.profile.skipped.some((entry) => entry.path === 'attachments/link-out.txt' && entry.reason === 'symlink-not-followed'), true);
  assert.equal(verified.meta.profile.skipped.some((entry) => entry.path === 'attachments/.env'), false);
  assertNoMarkers('verified manifest', JSON.stringify(verified.manifest));
  assertNoMarkers('verified meta', JSON.stringify(verified.meta));

  // The target has the same string prefix as live-data; segment-aware
  // containment must allow a sibling while refusing an in-tree path later.
  const target = join(fixture.root, 'live-data-isolated-restore');
  const pre = preflightIsolatedRestoreTarget({ targetDir: target, liveDataDir: fixture.live });
  assert.equal(pre.ok, true);
  assert.equal(existsSync(target), false, 'preflight is read-only');
  assert.equal(pre.targetDir, join(realpathSync(fixture.root), 'live-data-isolated-restore'));

  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: target,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date('2026-12-23T02:03:04.000Z'),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');
  assert.equal(restored.targetDir, pre.targetDir);
  assert.equal(restored.schema.status, 'up_to_date');
  assert.equal(restored.schema.verified, true);
  assert.deepEqual(restored.schema.applied, []);
  assert.equal(restored.schema.migrationsBefore, EXPECTED_SCHEMA_VERSION);
  assert.equal(restored.schema.migrationsAfter, EXPECTED_SCHEMA_VERSION);

  // Measured, actual comparison (not a declared-zero constant).
  assert.equal(restored.dataLoss.status, 'measured');
  assert.equal(restored.dataLoss.intentionalRows, expectedExcluded);
  assert.equal(restored.dataLoss.unintendedRows, 0);
  assert.equal(restored.dataLoss.unintendedBytes, 0);
  assert.equal(restored.dataLoss.rows, expectedExcluded);
  assert.ok(restored.dataLoss.intentionalBytes > 0);
  assert.equal(restored.dataComparison.commonTablesDigestMatched, true);
  assert.equal(restored.dataComparison.source.rowCount - restored.dataComparison.restored.rowCount, expectedExcluded);
  assert.equal(restored.dataComparison.intentionalExclusions.tables.length, EXCLUDED_TABLE_ROWS.length);
  for (const name of EXCLUDED_TABLE_ROWS) {
    const entry = restored.dataComparison.intentionalExclusions.tables.find((table) => table.name === name);
    assert.ok(entry && entry.existed && entry.rowsRemoved > 0, `${name} was explicitly cleared`);
  }
  assert.equal(restored.recoveryTime.status, 'measured');
  assert.ok(Number.isInteger(restored.recoveryTime.elapsedMs) && restored.recoveryTime.elapsedMs >= 0);
  assert.ok(Number.isFinite(Date.parse(restored.recoveryTime.startedAt)));
  assert.ok(Number.isFinite(Date.parse(restored.recoveryTime.finishedAt)));
  assert.equal(Date.parse(restored.recoveryTime.finishedAt) - Date.parse(restored.recoveryTime.startedAt), restored.recoveryTime.elapsedMs);

  // Restored DB: canonical schema, kept rows, FKs and triggers intact; every
  // excluded table semantically empty (not just "removed from the manifest").
  const restoredDbPath = join(restored.targetDir, 'shall-control-center.db');
  assert.equal(statSync(restoredDbPath).mode & 0o777, 0o640, 'DB mode restored from source');
  assert.equal(existsSync(`${restoredDbPath}-wal`), false);
  assert.equal(existsSync(`${restoredDbPath}-shm`), false);
  const db = new DatabaseSync(restoredDbPath, { readOnly: true });
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, EXPECTED_SCHEMA_VERSION);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users').get().c, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM projects').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM devices').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM audit_events').get().c, 2);
    assert.deepEqual(db.prepare('SELECT id,email FROM users ORDER BY id').all().map((row) => ({ ...row })), [
      { id: 'u1', email: 'owner@example.invalid' },
      { id: 'u2', email: 'other@example.invalid' },
    ]);
    for (const name of EXCLUDED_TABLE_ROWS) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c, 0, `${name} is empty in restored DB`);
    }
    const triggers = db.prepare("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='shall_account_migration_audit' ORDER BY name").all()
      .map((row) => row.name);
    assert.deepEqual(triggers, ['trg_shall_account_audit_no_delete', 'trg_shall_account_audit_no_update'],
      'append-only triggers were restored after row removal');
  } finally { db.close(); }

  // Profile files: exact bytes + mode, no symlinks, no excluded/unlisted paths.
  const restoredProfile = filesUnder(restored.targetDir).filter((path) => !path.startsWith(`${ISOLATED_RESTORE_AUDIT_DIRECTORY}/`)
    && path !== 'shall-control-center.db');
  assert.deepEqual(restoredProfile, PROFILE.map((file) => file.path).sort());
  for (const file of PROFILE) {
    const absolute = join(restored.targetDir, file.path);
    assert.equal(statSync(absolute).isFile(), true, `${file.path} exists`);
    assert.equal(statSync(absolute).isSymbolicLink(), false);
    assert.equal(statSync(absolute).mode & 0o777, file.mode, `${file.path} mode preserved`);
    assert.deepEqual(readFileSync(absolute), file.bytes, `${file.path} bytes preserved`);
  }
  for (const absent of ['.env', 'credentials.json', 'attachments/.env', 'attachments/credentials.json',
    'attachments/link-out.txt', 'secrets/private.txt']) {
    assert.equal(existsSync(join(restored.targetDir, absent)), false, `${absent} is not restored`);
  }
  assert.deepEqual(filesUnder(join(restored.targetDir, ISOLATED_RESTORE_AUDIT_DIRECTORY)).sort(),
    ['receipts.jsonl', 'recovery-report.json']);
  assert.equal(statSync(join(restored.targetDir, ISOLATED_RESTORE_AUDIT_DIRECTORY)).mode & 0o777, 0o700);
  assertNoMarkersInTree(restored.targetDir);

  // Audit receipt hash chain: backup-verified (epoch 1) -> isolated-restore (epoch 2).
  const receiptText = readFileSync(join(restored.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8');
  const receipts = receiptText.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(receipts.length, 2);
  assert.equal(receipts[0].schema, ISOLATED_RESTORE_RECEIPT_SCHEMA);
  assert.equal(receipts[0].chainEpoch, 1);
  assert.equal(receipts[0].previousHash, null);
  assert.equal(receipts[0].kind, 'backup-verified');
  assert.equal(receipts[1].chainEpoch, 2);
  assert.equal(receipts[1].previousHash, receipts[0].receiptHash);
  assert.equal(receipts[1].kind, 'isolated-restore');
  assert.deepEqual(receipts[1].securityEpochs.backup, SECURITY.epochs);
  assert.equal(receipts[1].securityEpochs.currentChecked, true);
  assert.deepEqual(receipts[1].securityEpochs.current, SECURITY.epochs);
  assert.deepEqual(receipts[1].dataLoss, restored.dataLoss);
  assert.equal(receipts[1].schemaResult.status, 'up_to_date');
  assert.equal(receipts[1].artifacts.recoveryReport.path, ISOLATED_RESTORE_REPORT_PATH);
  assert.equal(receipts[1].artifacts.recoveryReport.sha256,
    sha256(readFileSync(join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')))));
  const chain = verifyRestoreAuditChain({ targetDir: restored.targetDir });
  assert.equal(chain.ok, true);
  assert.equal(chain.count, 2);
  assert.equal(chain.tipEpoch, 2);
  assert.equal(chain.tipHash, receipts[1].receiptHash);
  assert.equal(restored.receipts.tipHash, chain.tipHash);

  const reportOnDisk = JSON.parse(readFileSync(join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8'));
  assert.deepEqual(reportOnDisk, restored.report);
  assert.equal(reportOnDisk.dataLoss, undefined);
  assert.deepEqual(reportOnDisk.dataComparison.dataLoss, restored.dataLoss);
  assert.equal(reportOnDisk.profileFiles.restored, PROFILE.length);
  assert.equal(reportOnDisk.profileFiles.modesPreserved, true);
  assert.equal(reportOnDisk.profileFiles.modesVerifiedByPostRestoreStat, true);
  assertNoMarkers('recovery report', JSON.stringify(reportOnDisk));
  assertNoMarkers('receipts', receiptText);
  t.diagnostic(`SW-358 synthetic sample: elapsedMs=${restored.recoveryTime.elapsedMs} `
    + `sourceRows=${restored.dataComparison.source.rowCount} restoredRows=${restored.dataComparison.restored.rowCount} `
    + `intentionalRows=${restored.dataLoss.intentionalRows} intentionalBytes=${restored.dataLoss.intentionalBytes} `
    + `unintendedRows=${restored.dataLoss.unintendedRows} unintendedBytes=${restored.dataLoss.unintendedBytes} `
    + `profileFiles=${restored.profileFiles.restored} profileBytes=${restored.profileFiles.bytes}`);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'create/verify/restore never changed the live dataDir');
});

test('SW-358/R02/C4: wrong pass, tamper, missing confirm and stale epochs are refused with zero target/live changes', (t) => {
  const fixture = createFixture(t);
  const created = backupFixture(fixture);
  const liveBefore = treeFingerprint(fixture.live);
  const archiveBefore = readFileSync(created.archivePath);
  const outBefore = treeFingerprint(fixture.outDir);

  const wrongPassTarget = join(fixture.root, 'wrong-pass-target');
  assertThrowsCode(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: 'wrong-synthetic-passphrase-000', targetDir: wrongPassTarget,
    liveDataDir: fixture.live, confirm: true,
  }), 'ERR_BACKUP_AUTH_FAILED');
  assert.equal(existsSync(wrongPassTarget), false);
  assert.throws(() => verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: 'wrong-synthetic-passphrase-000' }),
    (error) => error.code === 'ERR_BACKUP_AUTH_FAILED');

  const weakTarget = join(fixture.root, 'weak-pass-target');
  assertThrowsCode(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: 'short', targetDir: weakTarget,
    liveDataDir: fixture.live, confirm: true,
  }), 'ERR_BACKUP_WEAK_KEY');
  assert.equal(existsSync(weakTarget), false);

  const noConfirmTarget = join(fixture.root, 'no-confirm-target');
  assertThrowsCode(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: noConfirmTarget,
    liveDataDir: fixture.live,
  }), E.CONFIRM_REQUIRED);
  assert.equal(existsSync(noConfirmTarget), false);

  const staleTarget = join(fixture.root, 'stale-epoch-target');
  assertThrowsCode(() => restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: staleTarget,
    liveDataDir: fixture.live, confirm: true,
    currentSecurity: { epochs: { access: 4, device: 4, publication: 5 }, revoked: [], published: [] },
  }), E.SECURITY_EPOCH_STALE);
  assert.equal(existsSync(staleTarget), false);

  const tamperedArchive = join(fixture.root, 'tampered.shallenc');
  const tampered = Buffer.from(archiveBefore);
  tampered[tampered.length - 1] ^= 0x01;
  writeFileSync(tamperedArchive, tampered, { mode: 0o600 });
  chmodSync(tamperedArchive, 0o600);
  const tamperedTarget = join(fixture.root, 'tampered-target');
  assert.throws(() => verifyFullDatabaseBackup({ archivePath: tamperedArchive, passphrase: PASSPHRASE }),
    (error) => error.code === 'ERR_BACKUP_AUTH_FAILED');
  assertThrowsCode(() => restoreFullDatabaseBackup({
    archivePath: tamperedArchive, passphrase: PASSPHRASE, targetDir: tamperedTarget,
    liveDataDir: fixture.live, confirm: true,
  }), 'ERR_BACKUP_AUTH_FAILED');
  assert.equal(existsSync(tamperedTarget), false);

  assert.deepEqual(readFileSync(created.archivePath), archiveBefore, 'the original archive was not modified');
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'failed attempts did not touch live dataDir');
  assert.deepEqual(treeFingerprint(fixture.outDir), outBefore, 'failed attempts did not touch the archive directory');
  assert.equal(existsSync(wrongPassTarget) || existsSync(noConfirmTarget) || existsSync(staleTarget), false);
});

test('SW-358/R02/C4: target preflight refuses live/inside/existing/symlink/parent cases and allows a sibling prefix', (t) => {
  const fixture = createFixture(t);
  const created = backupFixture(fixture);
  const liveBefore = treeFingerprint(fixture.live);

  // Existing live directory, an in-tree child and a path with .. all refuse.
  assertThrowsCode(() => preflightIsolatedRestoreTarget({ targetDir: fixture.live, liveDataDir: fixture.live }), E.TARGET_EXISTS);
  assertThrowsCode(() => preflightIsolatedRestoreTarget({ targetDir: join(fixture.live, 'restore-child'), liveDataDir: fixture.live }), E.TARGET_NOT_ISOLATED);
  assertThrowsCode(() => preflightIsolatedRestoreTarget({
    targetDir: join(fixture.root, 'live-data', '..', 'live-data', 'restore-child'), liveDataDir: fixture.live,
  }), E.TARGET_NOT_ISOLATED);

  // A symlinked parent aliasing the live directory is canonicalized then refused.
  const alias = join(fixture.root, 'live-data-alias');
  symlinkSync(fixture.live, alias);
  assertThrowsCode(() => preflightIsolatedRestoreTarget({ targetDir: join(alias, 'restore-child'), liveDataDir: fixture.live }), E.TARGET_NOT_ISOLATED);
  assert.equal(existsSync(join(fixture.live, 'restore-child')), false);

  // A symlink target itself and an existing (even empty-ish) dir refuse without touching contents.
  const danglingLink = join(fixture.root, 'target-link');
  symlinkSync(join(fixture.root, 'does-not-exist'), danglingLink);
  assertThrowsCode(() => preflightIsolatedRestoreTarget({ targetDir: danglingLink, liveDataDir: fixture.live }), E.TARGET_EXISTS);
  const existing = join(fixture.root, 'existing-target');
  mkdirSync(existing, { mode: 0o755 });
  writeFileSync(join(existing, 'sentinel.txt'), 'keep me', { mode: 0o640 });
  const existingBefore = treeFingerprint(existing);
  assertThrowsCode(() => preflightIsolatedRestoreTarget({ targetDir: existing, liveDataDir: fixture.live }), E.TARGET_EXISTS);
  assert.deepEqual(treeFingerprint(existing), existingBefore);
  assertThrowsCode(() => preflightIsolatedRestoreTarget({ targetDir: join(fixture.root, 'missing-parent', 'child'), liveDataDir: fixture.live }), E.TARGET_PARENT_INVALID);

  // The sibling whose name shares the live path's string prefix is safe and untouched by preflight.
  const sibling = join(fixture.root, 'live-data-isolated-ok');
  const pre = preflightIsolatedRestoreTarget({ targetDir: sibling, liveDataDir: fixture.live });
  assert.equal(pre.ok, true);
  assert.equal(existsSync(sibling), false);

  // Restore using the valid archive must fail before creating anything.
  const restoreCases = [
    { targetDir: fixture.live, code: E.TARGET_EXISTS },
    { targetDir: join(fixture.live, 'restore-child'), code: E.TARGET_NOT_ISOLATED },
    { targetDir: join(alias, 'restore-child'), code: E.TARGET_NOT_ISOLATED },
    { targetDir: existing, code: E.TARGET_EXISTS },
  ];
  for (const entry of restoreCases) {
    assertThrowsCode(() => restoreFullDatabaseBackup({
      archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: entry.targetDir,
      liveDataDir: fixture.live, confirm: true,
    }), entry.code);
  }
  assert.deepEqual(treeFingerprint(existing), existingBefore, 'existing target was not overwritten or merged into');
  assert.equal(existsSync(join(fixture.live, 'restore-child')), false);

  // Output inside the live dataDir is refused before creating it.
  const insideOut = join(fixture.live, 'backup-output');
  assertThrowsCode(() => createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: insideOut, passphrase: PASSPHRASE, security: SECURITY,
  }), E.OUTPUT_INSIDE_LIVE);
  assert.equal(existsSync(insideOut), false);

  // A non-empty hot WAL is refused instead of being silently ignored by an
  // immutable read or modified by a read-write open.
  const hotSource = join(fixture.root, 'hot-source');
  mkdirSync(hotSource);
  const hotDb = join(hotSource, 'shall-control-center.db');
  copyFileSync(fixture.dbPath, hotDb);
  writeFileSync(`${hotDb}-wal`, 'synthetic-hot-wal');
  const hotOut = join(fixture.root, 'hot-archive-output');
  assertThrowsCode(() => createFullDatabaseBackup({
    dbPath: hotDb, dataDir: hotSource, outDir: hotOut, passphrase: PASSPHRASE, security: SECURITY,
  }), E.SOURCE_NOT_AT_REST);
  assert.equal(existsSync(hotOut), false);

  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'all refused preflight/restore operations left live dataDir unchanged');
});

test('SW-358/R02/C4: an older archived schema is really migrated; migration-disabled restore is honestly pending; receipt/report tamper is detected', (t) => {
  const PRE_0069_SCHEMA_VERSION = MIGRATION_FILES.findIndex((file) => file.startsWith('0069_'));
  const fixture = createFixture(t, { migrationsUpTo: PRE_0069_SCHEMA_VERSION });
  const created = backupFixture(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.schema.version, PRE_0069_SCHEMA_VERSION);
  const expectedApplied = MIGRATION_FILES.slice(PRE_0069_SCHEMA_VERSION).map((file) => file.replace(/\.sql$/, ''));

  const target = join(fixture.root, 'migrated-restore');
  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: target,
    liveDataDir: fixture.live, confirm: true, currentSecurity: SECURITY,
  });
  assert.equal(restored.complete, true);
  assert.equal(restored.schema.status, 'migrated');
  assert.equal(restored.schema.verified, true);
  assert.deepEqual(restored.schema.applied, expectedApplied);
  assert.equal(restored.schema.migrationsBefore, PRE_0069_SCHEMA_VERSION);
  assert.equal(restored.schema.migrationsAfter, EXPECTED_SCHEMA_VERSION);
  assert.ok(restored.dataComparison.tablesAddedByMigration.includes('shall_account_security_state'));
  assert.ok(restored.dataComparison.tablesAddedByMigration.includes('shall_account_revocation'));
  assert.ok(restored.dataComparison.tablesAddedByMigration.includes('shall_account_security_audit'));
  assert.equal(restored.dataLoss.unintendedRows, 0);
  assert.equal(restored.dataLoss.unintendedBytes, 0);
  const db = new DatabaseSync(join(restored.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, EXPECTED_SCHEMA_VERSION);
    assert.ok(db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='schedules'").get());
    for (const name of EXCLUDED_TABLE_ROWS) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c, 0);
    }
  } finally { db.close(); }
  assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);

  // Honest pending path: bytes/state are restored but schema is NOT claimed as migrated.
  const pendingTarget = join(fixture.root, 'pending-restore');
  const pending = restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir: pendingTarget,
    liveDataDir: fixture.live, confirm: true, migrateOnRestore: false,
  });
  assert.equal(pending.ok, true);
  assert.equal(pending.complete, false);
  assert.equal(pending.outcome, 'restored_schema_pending');
  assert.equal(pending.schema.status, 'pending');
  assert.equal(pending.schema.verified, false);
  assert.equal(pending.schema.pending, true);
  assert.deepEqual(pending.schema.applied, []);
  assert.equal(pending.schema.migrationsAfter, PRE_0069_SCHEMA_VERSION);
  const pendingDb = new DatabaseSync(join(pending.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(pendingDb.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, PRE_0069_SCHEMA_VERSION);
    assert.equal(pendingDb.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='shall_account_security_state'").get(), undefined);
  } finally { pendingDb.close(); }

  const receiptsPath = join(pendingTarget, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const reportPath = join(pendingTarget, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsOriginal = readFileSync(receiptsPath, 'utf8');
  const reportOriginal = readFileSync(reportPath);
  const receipts = receiptsOriginal.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(receipts[1].schemaResult.status, 'pending');
  assert.equal(receipts[1].schemaResult.verified, false);
  const report = JSON.parse(reportOriginal.toString('utf8'));
  assert.equal(report.outcome, 'restored_schema_pending');
  assert.equal(report.schema, ISOLATED_RESTORE_REPORT_SCHEMA);
  assert.equal(report.schemaResult.pending, true);
  assert.equal(report.schemaResult.verified, false);

  receipts[1].dataLoss.rows += 1;
  writeFileSync(receiptsPath, `${receipts.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
  assertThrowsCode(() => verifyRestoreAuditChain({ targetDir: pendingTarget }), E.AUDIT_TAMPERED);

  writeFileSync(receiptsPath, receiptsOriginal);
  const changedReport = Buffer.from(reportOriginal);
  changedReport[changedReport.length - 1] ^= 0x01;
  writeFileSync(reportPath, changedReport);
  assertThrowsCode(() => verifyRestoreAuditChain({ targetDir: pendingTarget }), E.AUDIT_TAMPERED);

  writeFileSync(reportPath, reportOriginal);
  assert.equal(verifyRestoreAuditChain({ targetDir: pendingTarget }).ok, true);
});

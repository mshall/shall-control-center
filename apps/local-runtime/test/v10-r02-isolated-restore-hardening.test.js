// V10 R02 / SW-574 — isolated restore target hardening (W563 G1/G4/G5/G6).
//
// Synthetic temp dirs only; no Keychain/SecureStore/credential tests are
// imported or exercised and no live dataDir is touched. These tests drive the
// real isolated restore service, adapter and restoreDrill evaluator against a
// real migrated SQLite database and check the ACTUAL restored rows (not only
// the sealed runtime manifest copies).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_HARDENING_SCHEMA,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRestoreHardening,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import {
  ensureAccountSecurityState,
  grantAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';
import { ScheduleService } from '../../../packages/shall-product/src/schedules.js';
import { OfflineOutboxService } from '../../../packages/shall-product/src/offlineOutbox.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { createApp } from '../src/app.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const EXPECTED_MIGRATIONS = readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith('.sql')).sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-only-w574-hardening-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const RESTORE_ISO_2 = '2026-12-23T10:30:00.000Z';
const BACKUP_ISO_2 = '2026-12-23T11:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const EMPTY_DURABLE_JOB_COUNTS = Object.freeze({
  prompt_runs: 0,
  goals: 0,
  compute_leases: 0,
  task_leases: 0,
  game_build_jobs: 0,
  autopilot_runs: 0,
  agent_assignments: 0,
  handoff_packages: 0,
  worktrees: 0,
  watchdog_recovery_checkpoints: 0,
});
const DURABLE_JOB_COUNTS = Object.freeze({
  schedule_runs: 3,
  schedule_occurrences: 4,
  ...EMPTY_DURABLE_JOB_COUNTS,
});

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W574 Brand"}') },
  { path: 'attachments/note.txt', mode: 0o600, bytes: Buffer.from('synthetic w574 attachment\n') },
]);

const WORKER_TOKEN_ACTIVE = 'W574_WORKER_TOKEN_ACTIVE_MARKER_000000000000000000000000000000';
const WORKER_TOKEN_REVOKED = 'W574_WORKER_TOKEN_REVOKED_MARKER_00000000000000000000000000000';

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, 'restore-audit', 'recovery-report.json'), 'utf8'));
}

function readReceipts(targetDir) {
  return readFileSync(join(targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function captureThrow(fn) {
  try {
    fn();
    return { threw: false, code: null };
  } catch (error) {
    return { threw: true, code: error?.code ?? null, message: String(error?.message ?? error) };
  }
}

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedDatabase(db) {
  const insert = (sql, ...params) => db.prepare(sql).run(...params);
  db.exec('BEGIN');
  try {
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't1', 'synthetic-w574', 'Synthetic Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o1', 't1', 'Synthetic Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w1', 'o1', 'Synthetic Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u1', 't1', 'owner@example.invalid', 'Synthetic Owner', 'org_owner', 'active');
    insert('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)', 'o1', 'u1', 'org_owner');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)',
      'p1', 'w1', 'Synthetic Project', 'existing', 'active');

    // Devices: online, pending, offline-with-revoked_at, already revoked.
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'd_online', 'u1', 'Synthetic Online', 'online');
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'd_pending', 'u1', 'Synthetic Pending', 'pending_enrollment');
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)',
      'd_offline', 'u1', 'Synthetic Offline', 'offline', AT);
    insert('INSERT INTO devices(id,user_id,name,state,revoked_at) VALUES (?,?,?,?,?)',
      'd_revoked', 'u1', 'Synthetic Revoked', 'revoked', AT);

    // Schedules: one active, one already paused.
    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'sch_active', 'u1', 't1', 'w1', 'Synthetic Active Schedule', 'UTC', '{"kind":"daily"}',
      '2026-12-23T00:00:00.000Z', 'u1', AT, AT);
    insert('INSERT INTO schedules(id,owner_user_id,tenant_id,workspace_id,title,timezone,recurrence_json,starts_at,created_by,created_at,updated_at,state,paused_at,pause_reason,revision) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      'sch_paused', 'u1', 't1', 'w1', 'Synthetic Paused Schedule', 'UTC', '{"kind":"weekly"}',
      '2026-12-23T00:00:00.000Z', 'u1', AT, AT, 'paused', AT, 'owner_pause', 2);

    insert('INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'occ_queued', 'sch_active', AT, AT, 'queued', 0, AT, AT, null);
    insert('INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'occ_running', 'sch_active', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z', 'running', 0, AT, AT, null);
    insert('INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'occ_pending', 'sch_active', '2026-12-30T00:00:00.000Z', '2026-12-30T00:00:00.000Z', 'pending', 0, AT, AT, null);
    insert('INSERT INTO schedule_occurrences(id,schedule_id,nominal_at,scheduled_for,status,catch_up,created_at,updated_at,completed_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'occ_done', 'sch_active', '2026-12-21T00:00:00.000Z', '2026-12-21T00:00:00.000Z', 'succeeded', 0, AT, AT, AT);

    insert('INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at,started_at,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'run_queued', 'sch_active', 'occ_queued', 1, 'queued', 'w574-idem-queued', 0, 0, AT, null, null);
    insert('INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at,started_at,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'run_running', 'sch_active', 'occ_running', 1, 'running', 'w574-idem-running', 0, 0, AT, AT, null);
    insert('INSERT INTO schedule_runs(id,schedule_id,occurrence_id,attempt,status,idempotency_key,catch_up,requires_approval,queued_at,started_at,finished_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      'run_done', 'sch_active', 'occ_done', 1, 'succeeded', 'w574-idem-done', 0, 0, AT, AT, AT);

    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_pending', 'external_write', 'project', 'p1', 'synthetic-hash-pending', 'pending', 'u1');
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_approved', 'external_write', 'project', 'p1', 'synthetic-hash-approved', 'approved', 'u1');
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_rejected', 'external_write', 'project', 'p1', 'synthetic-hash-rejected', 'rejected', 'u1');
    insert('INSERT INTO approvals(id,kind,scope,scope_id,payload_hash,status,requested_by) VALUES (?,?,?,?,?,?,?)',
      'ap_expired', 'external_write', 'project', 'p1', 'synthetic-hash-expired', 'expired', 'u1');

    insert('INSERT INTO permission_grants(id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at,revoked_at,revoked_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'pg_active', 'u1', 'p1', 'full_admin', 'project_policy', 'p1', 3600, '{}', AT, '2030-01-01T00:00:00.000Z', null, null);
    insert('INSERT INTO permission_grants(id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at,revoked_at,revoked_reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'pg_revoked', 'u1', 'p1', 'full_admin', 'project_policy', 'p1', 3600, '{}', AT, '2030-01-01T00:00:00.000Z', AT, 'W574_PRIOR_REVOKE');

    insert('INSERT INTO spending_authorizations(id,scope,scope_id,category,max_amount_cents,expires_at,approved_by,created_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'sp_active', 'project', 'p1', 'C', 100, '2030-01-01T00:00:00.000Z', 'u1', AT, null);
    insert('INSERT INTO spending_authorizations(id,scope,scope_id,category,max_amount_cents,expires_at,approved_by,created_at,revoked_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'sp_revoked', 'project', 'p1', 'C', 100, '2030-01-01T00:00:00.000Z', 'u1', AT, AT);

    insert('INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at,worker_token_hash,worker_token_issued_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'cn_token', 'u1', 'Synthetic Node Token', 'macos', 'arm64', 'enrolled', AT, WORKER_TOKEN_ACTIVE, AT);
    insert('INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at,worker_token_hash,worker_token_issued_at) VALUES (?,?,?,?,?,?,?,?,?)',
      'cn_revoked', 'u1', 'Synthetic Node Revoked', 'macos', 'arm64', 'revoked', AT, WORKER_TOKEN_REVOKED, AT);
    insert('INSERT INTO compute_nodes(id,owner_user_id,name,os,arch,status,last_heartbeat_at) VALUES (?,?,?,?,?,?,?)',
      'cn_none', 'u1', 'Synthetic Node No Token', 'linux', 'x64', 'paused', AT);

    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a1', AT, 't1', 'u1', 'synthetic.event', '{"n":1}');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a2', AT, 't1', 'u1', 'synthetic.event', '{"n":2}');
    insert('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)',
      'synthetic.setting', '{"theme":"dark"}', AT);

    // One policy-excluded session/account pair (the account ledger is kept).
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)',
      'acc_u1', 'u1', 'active', AT, AT);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w574-restore-hardening-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  const outDir = join(root, 'archives');
  mkdirSync(live, { mode: 0o700 });
  mkdirSync(outDir, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(live, file.path, file.bytes, file.mode);
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrate(db);
  assert.equal(ran.length, EXPECTED_SCHEMA_VERSION);
  seedDatabase(db);
  ensureAccountSecurityState(db, { accountId: 'acc_u1', at: AT });
  grantAccountConsent(db, { accountId: 'acc_u1', actor: 'owner:u1', at: T_GRANT });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return { root, live, outDir, dbPath };
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS.slice(),
  };
}

function manifestFor({ profileId, profilePath, dbPath, rootDir, isolated }) {
  return collectRestoreDrillManifest({
    profileId,
    profilePath,
    dbPath,
    rootDir,
    filePaths: PROFILE.map((file) => file.path),
    isolated,
  });
}

function backup(fixture, now = BACKUP_ISO, outDir = fixture.outDir) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(now),
  });
}

function restore(fixture, archivePath, targetDir, now = RESTORE_ISO, extra = {}) {
  return restoreFullDatabaseBackup({
    archivePath,
    passphrase: PASSPHRASE,
    targetDir,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(now),
    ...extra,
  });
}

test('SW-574/R02 G1/G4/G5: restore transactionally neutralises runtime/credential rows before sealing; real rows + manifest + drill agree', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const created = backup(fixture);
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: created.archivePath, passphrase: PASSPHRASE });
  const sourceBefore = manifestFor({
    profileId: 'w574-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath, rootDir: fixture.live, isolated: false,
  });
  const targetDir = join(fixture.root, 'restore-target');
  const restored = restore(fixture, created.archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');

  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const report = readReport(targetDir);
  assert.equal(report.hardening.schema, ISOLATED_RESTORE_HARDENING_SCHEMA);
  assert.equal(report.hardening.applied, true);
  assert.equal(report.hardening.transactional, true);
  assert.equal(report.hardening.totals.rowsChanged, 14);
  assert.deepEqual(
    report.hardening.transformations.map((entry) => [entry.table, entry.changedCount]),
    [['schedules', 1], ['schedule_runs', 2], ['schedule_occurrences', 2], ['devices', 3],
      ['approvals', 2], ['permission_grants', 1], ['spending_authorizations', 1], ['compute_nodes', 2],
      ['shall_offline_outbox', 0], ['prompt_runs', 0], ['goals', 0], ['compute_leases', 0],
      ['task_leases', 0], ['game_build_jobs', 0], ['autopilot_runs', 0], ['agent_assignments', 0],
      ['handoff_packages', 0], ['worktrees', 0], ['watchdog_recovery_checkpoints', 0],
      ['preview_sessions', 0], ['device_policies', 0], ['project_devices', 0],
      ['permission_proposals', 0], ['proactive_scan_settings', 0], ['agent_handoffs', 0],
      ['plugins', 0], ['agent_definitions', 0], ['agent_integrations', 0], ['feature_overrides', 0],
      ['game_budgets', 0], ['game_monetization_policies', 0], ['game_sandbox_entitlements', 0],
      ['game_sandbox_wallets', 0], ['model_champions', 0], ['model_installations', 0],
      ['objectives', 0], ['project_agent_availability', 0], ['providers', 0], ['tenant_plans', 0]],
  );
  assert.equal(report.hardening.transformations.length, 39);
  assert.equal(report.hardening.totals.tablesInPolicy, 39);
  assert.deepEqual(
    report.hardening.transformations.find((entry) => entry.table === 'devices').changedRows,
    ['d_offline', 'd_online', 'd_pending'],
  );
  assert.equal(report.hardening.credentialScan.scrubbedColumns.includes('compute_nodes.worker_token_hash'), true);
  assert.equal(report.hardening.credentialScan.scrubbedColumns.includes('compute_nodes.worker_token_issued_at'), true);
  assert.equal(report.hardening.schemaNotes.schedules.includes('enabled=false'), true);

  // Receipts carry the same transformation/count evidence as the report.
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].hardening.applied, true);
  assert.equal(receipts[1].hardening.transactional, true);
  assert.equal(receipts[1].hardening.totals.rowsChanged, 14);
  assert.deepEqual(receipts[1].runtime.durableJobCounts, DURABLE_JOB_COUNTS);
  assert.equal(receipts[1].runtime.manifestSealDigest, report.runtimeManifest.seal.digest);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);

  const db = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.deepEqual(db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0]), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    for (const name of EXCLUDED_TABLE_ROWS) {
      assert.equal(db.prepare(`SELECT COUNT(*) AS c FROM "${name}"`).get().c, 0, `${name} is empty`);
    }

    // G1: schedules physically paused; only the active row changed.
    const schedules = Object.fromEntries(db.prepare('SELECT * FROM schedules ORDER BY id').all().map((row) => [row.id, row]));
    assert.equal(schedules.sch_active.state, 'paused');
    assert.equal(schedules.sch_active.paused_at, RESTORE_ISO);
    assert.equal(schedules.sch_active.paused_by, null);
    assert.equal(schedules.sch_active.pause_reason, HARDENING_REASON);
    assert.equal(schedules.sch_active.revision, 2);
    assert.equal(schedules.sch_paused.state, 'paused');
    assert.equal(schedules.sch_paused.paused_at, AT);
    assert.equal(schedules.sch_paused.pause_reason, 'owner_pause');
    assert.equal(schedules.sch_paused.revision, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schedules WHERE state = 'active'").get().c, 0);

    // G1/G5: queued/running runs and occurrences are cancelled; terminal rows
    // and the never-queued pending occurrence keep their state.
    const runs = Object.fromEntries(db.prepare('SELECT * FROM schedule_runs ORDER BY id').all().map((row) => [row.id, row]));
    assert.equal(runs.run_queued.status, 'cancelled');
    assert.equal(runs.run_queued.finished_at, RESTORE_ISO);
    assert.equal(runs.run_queued.error, HARDENING_REASON);
    assert.equal(runs.run_running.status, 'cancelled');
    assert.equal(runs.run_running.finished_at, RESTORE_ISO);
    assert.equal(runs.run_done.status, 'succeeded');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schedule_runs WHERE status IN ('queued','running')").get().c, 0);
    const occurrences = Object.fromEntries(db.prepare('SELECT * FROM schedule_occurrences ORDER BY id').all().map((row) => [row.id, row]));
    assert.equal(occurrences.occ_queued.status, 'cancelled');
    assert.equal(occurrences.occ_queued.completed_at, RESTORE_ISO);
    assert.equal(occurrences.occ_running.status, 'cancelled');
    assert.equal(occurrences.occ_running.completed_at, RESTORE_ISO);
    assert.equal(occurrences.occ_pending.status, 'pending');
    assert.equal(occurrences.occ_pending.completed_at, null);
    assert.equal(occurrences.occ_done.status, 'succeeded');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schedule_occurrences WHERE status IN ('queued','running')").get().c, 0);

    // G1: devices are all revoked; prior revocation timestamps survive.
    assert.deepEqual(
      db.prepare('SELECT id, state, revoked_at FROM devices ORDER BY id').all().map((row) => [row.id, row.state, row.revoked_at]),
      [
        ['d_offline', 'revoked', AT],
        ['d_online', 'revoked', RESTORE_ISO],
        ['d_pending', 'revoked', RESTORE_ISO],
        ['d_revoked', 'revoked', AT],
      ],
    );

    // G1: pending/approved approvals are invalidated; inert statuses survive.
    assert.deepEqual(
      db.prepare('SELECT id, status FROM approvals ORDER BY id').all().map((row) => [row.id, row.status]),
      [['ap_approved', 'invalidated'], ['ap_expired', 'expired'], ['ap_pending', 'invalidated'], ['ap_rejected', 'rejected']],
    );

    // G4: no grant/spending authorization remains active; old revocations keep their reason.
    assert.deepEqual(
      db.prepare('SELECT id, revoked_at, revoked_reason FROM permission_grants ORDER BY id').all().map((row) => [row.id, row.revoked_at, row.revoked_reason]),
      [['pg_active', RESTORE_ISO, HARDENING_REASON], ['pg_revoked', AT, 'W574_PRIOR_REVOKE']],
    );
    assert.deepEqual(
      db.prepare('SELECT id, revoked_at FROM spending_authorizations ORDER BY id').all().map((row) => [row.id, row.revoked_at]),
      [['sp_active', RESTORE_ISO], ['sp_revoked', AT]],
    );

    // G4: worker credential hashes/issued-at are scrubbed; node status is untouched.
    assert.deepEqual(
      db.prepare('SELECT id, status, worker_token_hash, worker_token_issued_at FROM compute_nodes ORDER BY id').all()
        .map((row) => [row.id, row.status, row.worker_token_hash, row.worker_token_issued_at]),
      [
        ['cn_none', 'paused', null, null],
        ['cn_revoked', 'revoked', null, null],
        ['cn_token', 'enrolled', null, null],
      ],
    );
    assert.equal(readFileSync(targetDbPath).includes(Buffer.from(WORKER_TOKEN_ACTIVE)), false);
    assert.equal(readFileSync(targetDbPath).includes(Buffer.from(WORKER_TOKEN_REVOKED)), false);

    // Account ledger kept intact for the consent/revocation gates.
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_state').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_state WHERE consent_state = ?').get('granted').c, 1);
  } finally {
    db.close();
  }

  // G5: durable jobs are represented in the sealed manifest with their own
  // counts/collections (and the legacy 4-collection counts shape is intact).
  const manifest = report.runtimeManifest;
  assert.equal(manifest.runtime.sealed, true);
  assert.deepEqual(manifest.runtime.counts, { schedules: 2, devices: 4, approvals: 4, inFlightWrites: 0 });
  assert.deepEqual(manifest.runtime.durableJobs.counts, DURABLE_JOB_COUNTS);
  assert.equal(manifest.runtime.outbox.present, false);
  assert.deepEqual(manifest.runtime.outbox.counts, {
    entries: 0, pending: 0, inflight: 0, acked: 0, failed: 0, conflict: 0,
    leased: 0, dispatchable: 0, attachments: 0, attachmentsIncomplete: 0,
  });
  assert.deepEqual(manifest.runtime.durableJobs.collections.schedule_runs.map((record) => record.id).sort(),
    ['run_done', 'run_queued', 'run_running']);
  assert.deepEqual(manifest.runtime.durableJobs.collections.schedule_occurrences.map((record) => record.id).sort(),
    ['occ_done', 'occ_pending', 'occ_queued', 'occ_running']);
  for (const record of [
    ...manifest.runtime.durableJobs.collections.schedule_runs,
    ...manifest.runtime.durableJobs.collections.schedule_occurrences,
  ]) {
    assert.equal(record.state, 'pending_reconciliation');
    assert.equal(record.active, false);
    assert.equal(record.pendingReconciliation, true);
    assert.equal(record.inFlight, false);
    assert.equal(record.replayable, false);
    assert.equal(record.status === 'queued' || record.status === 'running', false);
  }
  assert.deepEqual(report.runtimeSnapshot.durableJobCounts, DURABLE_JOB_COUNTS);
  const verifiedManifest = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.deepEqual(verifiedManifest.durableJobCounts, DURABLE_JOB_COUNTS);

  // Full adapter -> restoreDrill evidence path: the sanctioned hardening is
  // digest-bound and accepted; the genuine account ledger closes the remaining
  // account blockers. A clean restore must still PASS with 0 blockers.
  const sourceAfter = manifestFor({
    profileId: 'w574-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath, rootDir: fixture.live, isolated: false,
  });
  const canonicalTargetDir = restored.targetDir;
  const targetAfter = manifestFor({
    profileId: 'w574-target', profilePath: canonicalTargetDir, dbPath: targetDbPath, rootDir: canonicalTargetDir, isolated: true,
  });
  const targetBefore = { profile: { profileId: 'w574-target', path: canonicalTargetDir }, isolated: true, files: [], data: { tables: [] } };
  const evaluation = evaluateServiceRestoreEvidence({
    report,
    receipts,
    verifiedBackup,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: 'w574-source',
    targetProfileId: 'w574-target',
    planId: 'w574-v10-r02-isolated-restore-hardening',
    expectedSchema: expectedSchema(),
    targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  const drill = evaluation.report;
  assert.equal(drill.verdict, 'pass');
  assert.equal(drill.ok, true);
  assert.deepEqual(drill.blockers, []);
  assert.equal(drill.checks.data.ok, true);
  assert.equal(drill.checks.data.hardening.applied, true);
  assert.equal(drill.checks.data.hardening.rowsChanged, 14);
  assert.equal(drill.checks.runtime.ok, true);
  assert.equal(drill.checks.runtime.allInactive, true);
  assert.deepEqual(drill.checks.runtime.durableJobCounts, DURABLE_JOB_COUNTS);
  assert.equal(drill.diff.identical, true);
  assert.equal(evaluation.input.hardening.transformations.length, 8);
  assert.deepEqual(evaluation.input.targetAfter.durableJobs.counts, DURABLE_JOB_COUNTS);

  // No silent restart: the real ScheduleService tick (the executor's due-work
  // path) sees zero active schedules and queues nothing at a later time.
  const runDb = new DatabaseSync(targetDbPath);
  try {
    runDb.exec('PRAGMA foreign_keys = ON;');
    const schedules = new ScheduleService(runDb, { clock: () => Date.parse('2026-12-24T00:00:00.000Z') });
    const tick = schedules.tick({ now: '2026-12-24T00:00:00.000Z' });
    assert.equal(tick.schedules, 0);
    assert.equal(tick.queued, 0);
    assert.equal(tick.runsQueued, 0);
    assert.equal(runDb.prepare("SELECT COUNT(*) AS c FROM schedule_runs WHERE status IN ('queued','running')").get().c, 0);
    assert.equal(runDb.prepare('SELECT state FROM schedules WHERE id = ?').get('sch_active').state, 'paused');
  } finally {
    runDb.close();
  }

  // Negative control (digest-bound hardening evidence): a tampered claim no
  // longer matches the collected target rows, so the adapter refuses it and
  // the evaluator blocks with ordinary data-row hash blockers.
  const tamperedReport = structuredClone(report);
  const scheduleTransform = tamperedReport.hardening.transformations.find((entry) => entry.table === 'schedules');
  scheduleTransform.changedRowDigests[0].afterSha256 = '0'.repeat(64);
  const tamperedVerify = verifyServiceRestoreHardening(tamperedReport, { sourceBefore, targetAfter });
  assert.equal(tamperedVerify.ok, false);
  assert.ok(tamperedVerify.problems.includes('restore_hardening_row_digest_mismatch:schedules'));
  const tamperedEval = evaluateServiceRestoreEvidence({
    report: tamperedReport, receipts, verifiedBackup,
    sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w574-source', targetProfileId: 'w574-target',
    planId: 'w574-v10-r02-isolated-restore-hardening-tampered',
    expectedSchema: expectedSchema(), targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(tamperedEval.report.verdict, 'blocked');
  assert.equal(tamperedEval.report.checks.data.ok, false);
  assert.ok(tamperedEval.report.blockers.some((blocker) => blocker.code === 'restoreDrill/data_row_hash_mismatch'));
  assert.equal(tamperedEval.input.hardening, undefined);

  const missingHardening = structuredClone(report);
  delete missingHardening.hardening;
  const missingEval = evaluateServiceRestoreEvidence({
    report: missingHardening, receipts, verifiedBackup,
    sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w574-source', targetProfileId: 'w574-target',
    planId: 'w574-v10-r02-isolated-restore-hardening-missing',
    expectedSchema: expectedSchema(), targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(missingEval.report.verdict, 'blocked');
  assert.equal(missingEval.report.checks.data.ok, false);

  // Negative control (post-seal row mutation): re-activating the restored
  // schedule in a copy of the target is rejected by the authoritative verifier.
  const tamperDir = join(fixture.root, 'restore-target-tampered');
  cpSync(targetDir, tamperDir, { recursive: true });
  const tamperedDb = new DatabaseSync(join(tamperDir, 'shall-control-center.db'));
  try {
    tamperedDb.prepare("UPDATE schedules SET state = 'active', paused_at = NULL, paused_by = NULL, pause_reason = NULL WHERE id = ?").run('sch_active');
  } finally {
    tamperedDb.close();
  }
  const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: tamperDir }));
  assert.equal(caught.threw, true);
  assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
  const tamperedTargetAfter = manifestFor({
    profileId: 'w574-target-tampered', profilePath: tamperDir,
    dbPath: join(tamperDir, 'shall-control-center.db'), rootDir: tamperDir, isolated: true,
  });
  const runtimeVerify = verifyServiceRuntimeManifest(manifest, { targetAfter: tamperedTargetAfter, targetDir: tamperDir });
  assert.equal(runtimeVerify.ok, false);
  const evaluatedTamperedRow = evaluateServiceRestoreEvidence({
    report, receipts, verifiedBackup,
    sourceBefore, sourceAfter, targetBefore, targetAfter: tamperedTargetAfter,
    sourceProfileId: 'w574-source', targetProfileId: 'w574-target-tampered',
    planId: 'w574-v10-r02-isolated-restore-hardening-row-tamper',
    expectedSchema: expectedSchema(), targetDir: tamperDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  assert.equal(evaluatedTamperedRow.report.verdict, 'blocked');
  assert.equal(evaluatedTamperedRow.report.checks.data.ok, false);
});

test('SW-574/R02 G5 replay: a second-generation backup/restore is idempotent and keeps every job neutralised', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const created = backup(fixture);
  const target1 = join(fixture.root, 'restore-generation-1');
  const first = restore(fixture, created.archivePath, target1);
  assert.equal(first.ok, true);
  assert.equal(first.hardening.totals.rowsChanged, 14);

  // A new backup of the ALREADY-hardened target. Restoring it must not change
  // a single row again (idempotent replay), and must not restart any job.
  const outDir2 = join(fixture.root, 'archives-generation-2');
  mkdirSync(outDir2, { mode: 0o700 });
  const created2 = createFullDatabaseBackup({
    dbPath: join(target1, 'shall-control-center.db'),
    dataDir: target1,
    outDir: outDir2,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(BACKUP_ISO_2),
  });
  const target2 = join(fixture.root, 'restore-generation-2');
  const second = restoreFullDatabaseBackup({
    archivePath: created2.archivePath,
    passphrase: PASSPHRASE,
    targetDir: target2,
    liveDataDir: target1,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO_2),
  });
  assert.equal(second.ok, true);
  assert.equal(second.complete, true);
  assert.equal(second.hardening.applied, true);
  assert.equal(second.hardening.totals.rowsChanged, 0);
  for (const entry of second.hardening.transformations) assert.equal(entry.changedCount, 0);
  assert.equal(second.hardening.byteDelta, 0);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: target2, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir: target2, passphrase: PASSPHRASE }).ok, true);

  const db = new DatabaseSync(join(target2, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT state FROM schedules WHERE id = ?').get('sch_active').state, 'paused');
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schedule_runs WHERE status IN ('queued','running')").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schedule_occurrences WHERE status IN ('queued','running')").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM devices WHERE state <> 'revoked'").get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM approvals WHERE status IN ('pending','approved')").get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM permission_grants WHERE revoked_at IS NULL').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM spending_authorizations WHERE revoked_at IS NULL').get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM compute_nodes WHERE worker_token_hash IS NOT NULL').get().c, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM schedule_runs WHERE status = 'cancelled'").get().c, 2);
  } finally {
    db.close();
  }
});

test('SW-574/R02 negative controls: hardening failure rolls back, G6 unrecorded migration tables and unhandled credential columns fail closed', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const created = backup(fixture);
  const sourceBefore = manifestFor({
    profileId: 'w574-neg-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath, rootDir: fixture.live, isolated: false,
  });
  assert.equal(existsSync(join(fixture.live, 'shall-control-center.db')), true);
  assert.equal(sourceBefore.data.tables.some((table) => table.name === 'schedules'), true);

  // (a) A failing trigger makes the hardening UPDATE abort mid-transaction.
  // The whole transaction rolls back, the target is removed and the live
  // dataDir/archive stay untouched.
  const targetFail = join(fixture.root, 'restore-hardening-fails');
  const failMigrations = (db) => {
    const applied = migrate(db);
    db.exec("CREATE TRIGGER w574_fail_hardening BEFORE UPDATE ON devices BEGIN SELECT RAISE(ABORT, 'w574 injected hardening failure'); END;");
    return applied;
  };
  const failure = captureThrow(() => restore(fixture, created.archivePath, targetFail, RESTORE_ISO, { migrations: failMigrations }));
  assert.equal(failure.threw, true);
  assert.equal(failure.code, E.HARDENING_FAILED);
  assert.match(String(failure.message), /rolled back/);
  assert.equal(existsSync(targetFail), false, 'failed hardening leaves no partially hardened target');
  assert.equal(sha256Hex(readFileSync(created.archivePath)), created.archiveSha256);

  // (b) W563-G6: a migration callback that adds a table but records no
  // schema_migrations row is now rejected (previously accepted).
  const targetG6 = join(fixture.root, 'restore-g6-unrecorded');
  const g6Migrations = (db) => {
    db.exec('CREATE TABLE w574_unrecorded_probe (id TEXT PRIMARY KEY)');
    return [];
  };
  const g6 = captureThrow(() => restore(fixture, created.archivePath, targetG6, RESTORE_ISO, { migrations: g6Migrations }));
  assert.equal(g6.threw, true);
  assert.equal(g6.code, E.SCHEMA_MISMATCH);
  assert.equal(existsSync(targetG6), false);

  // (c) A credential-named column outside the known scrub/allow list fails
  // closed instead of silently restoring credential material.
  const futureDbPath = join(fixture.root, 'future-credential-live', 'shall-control-center.db');
  mkdirSync(dirname(futureDbPath), { recursive: true });
  cpSync(fixture.dbPath, futureDbPath);
  const futureDb = new DatabaseSync(futureDbPath);
  try {
    futureDb.exec('CREATE TABLE w574_future_credentials (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL)');
    futureDb.prepare('INSERT INTO w574_future_credentials(id, token_hash) VALUES (?, ?)').run('fc1', 'W574_FUTURE_CREDENTIAL_MARKER');
  } finally {
    futureDb.close();
  }
  const futureLive = join(fixture.root, 'future-credential-live');
  for (const file of PROFILE) writeProfileFile(futureLive, file.path, file.bytes, file.mode);
  const futureOut = join(fixture.root, 'archives-future');
  mkdirSync(futureOut, { mode: 0o700 });
  const futureBackup = createFullDatabaseBackup({
    dbPath: futureDbPath,
    dataDir: futureLive,
    outDir: futureOut,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(BACKUP_ISO),
  });
  const targetCredential = join(fixture.root, 'restore-unhandled-credential');
  const credential = captureThrow(() => restoreFullDatabaseBackup({
    archivePath: futureBackup.archivePath,
    passphrase: PASSPHRASE,
    targetDir: targetCredential,
    liveDataDir: futureLive,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  }));
  assert.equal(credential.threw, true);
  assert.equal(credential.code, E.CREDENTIAL_COLUMN_UNHANDLED);
  assert.equal(existsSync(targetCredential), false);
});

test('SW-574/R02 createApp-created tables: outbox lease token scrubbed, entries sealed non-dispatching, counts in sealed manifest', {
  timeout: 300_000,
}, async (t) => {
  // Regression for the real runtime schema: createApp adds shall_offline_outbox
  // (and other runtime tables) beyond the 70 migrations. A migrate-only
  // fixture cannot see shall_offline_outbox.lease_token.
  const root = mkdtempSync(join(tmpdir(), 'shall-w574-createapp-outbox-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'runtime.sqlite');
  let runtime = null;
  let accountId;
  try {
    runtime = createApp({
      dbPath, dataDir: live, autoStartScheduler: false, v7WatchdogTickMs: 0, v7HostResourceFacts: () => ({}),
    });
    const db = runtime.db;
    const bootstrap = runtime.bootstrap;

    // Grant the account consent ledger the restore gate requires.
    const migration = new AccountMigrationService(db, {
      verifyIdentity: async (_confirmation, claim) => ({
        verified: true, issuer: claim.issuer, subject: claim.subject,
        verifiedAt: new Date().toISOString(), method: 'w574-synthetic-test-identity',
      }),
    });
    let ownerAccount = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id);
    if (!ownerAccount) ownerAccount = migration.ensureAccountForUser(bootstrap.owner.id);
    accountId = typeof ownerAccount === 'string' ? ownerAccount : ownerAccount.id;
    ensureAccountSecurityState(db, { accountId, at: '2026-12-23T09:00:00.000Z' });
    grantAccountConsent(db, { accountId, actor: 'owner:w574', at: '2026-12-23T09:00:01.000Z' });

    // Real outbox rows: one plain pending entry and one leased/inflight entry.
    const outbox = runtime.offlineOutbox;
    outbox.enqueue({
      commandId: 'w574-outbox-pending', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1',
      payload: { text: 'synthetic pending outbox row' }, now: new Date('2026-12-23T09:01:00.000Z'),
    });
    outbox.enqueue({
      commandId: 'w574-outbox-inflight', kind: 'prompt.create', scopeType: 'project', scopeId: 'p1',
      payload: { text: 'synthetic inflight outbox row' }, now: new Date('2026-12-23T09:01:00.000Z'),
    });
    db.prepare(`UPDATE shall_offline_outbox SET state = 'inflight', lease_token = ?, lease_expires_at = ?,
      needs_reconcile = 0, next_attempt_at = ? WHERE command_id = ?`).run(
      'W574_OFFLINE_OUTBOX_LEASE_TOKEN_MARKER', '2026-12-23T09:30:00.000Z', '2026-12-23T09:01:00.000Z',
      'w574-outbox-inflight',
    );

    writeFileSync(join(live, 'brand.json'), '{"name":"W574 CreateApp Brand"}');
    chmodSync(join(live, 'brand.json'), 0o600);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* already closed */ }
  }

  const outDir = join(root, 'archives');
  mkdirSync(outDir, { mode: 0o700 });
  const created = createFullDatabaseBackup({
    dbPath, dataDir: live, outDir, passphrase: PASSPHRASE,
    now: new Date(BACKUP_ISO),
  });
  const targetDir = join(root, 'createapp-restored');
  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath, passphrase: PASSPHRASE, targetDir,
    liveDataDir: live, confirm: true, accountId, now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');
  assert.equal(restored.hardening.credentialScan.scrubbedColumns.includes('shall_offline_outbox.lease_token'), true);
  assert.equal(restored.hardening.credentialScan.secretLikeColumns.includes('shall_offline_outbox.lease_token'), true);
  const outboxTransform = restored.hardening.transformations.find((entry) => entry.table === 'shall_offline_outbox');
  assert.equal(outboxTransform.present, true);
  assert.equal(outboxTransform.changedCount, 2);
  assert.deepEqual(outboxTransform.changedRows, ['1', '2']);

  const manifest = restored.report.runtimeManifest;
  assert.equal(manifest.runtime.outbox.present, true);
  assert.equal(manifest.runtime.outbox.sealed, true);
  assert.equal(manifest.runtime.outbox.pendingReconciliation, true);
  assert.deepEqual(manifest.runtime.outbox.counts, {
    entries: 2, pending: 2, inflight: 0, acked: 0, failed: 0, conflict: 0,
    leased: 0, dispatchable: 0, attachments: 0, attachmentsIncomplete: 0,
  });
  assert.equal(restored.report.runtimeSnapshot.outboxCounts.entries, 2);
  assert.equal(readReceipts(targetDir)[1].runtime.outboxCounts.dispatchable, 0);
  const verifiedManifest = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.deepEqual(verifiedManifest.outboxCounts, manifest.runtime.outbox.counts);
  assert.equal(verifiedManifest.outbox.present, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);

  const targetDbPath = join(targetDir, 'runtime.sqlite');
  const db = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    const rows = db.prepare(`SELECT command_id, state, needs_reconcile, next_attempt_at, lease_token, lease_expires_at
      FROM shall_offline_outbox ORDER BY command_id`).all()
      .map((row) => ({ ...row }));
    assert.deepEqual(rows, [
      { command_id: 'w574-outbox-inflight', state: 'pending', needs_reconcile: 1, next_attempt_at: null, lease_token: null, lease_expires_at: null },
      { command_id: 'w574-outbox-pending', state: 'pending', needs_reconcile: 1, next_attempt_at: null, lease_token: null, lease_expires_at: null },
    ]);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE state = 'inflight'").get().c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE lease_token IS NOT NULL OR lease_expires_at IS NOT NULL').get().c, 0);
  } finally {
    db.close();
  }
  assert.equal(readFileSync(targetDbPath).includes(Buffer.from('W574_OFFLINE_OUTBOX_LEASE_TOKEN_MARKER')), false);

  // The real OutboxService cannot claim a restored entry: no candidate is
  // dispatchable and no executor call happens.
  const dispatchDb = new DatabaseSync(targetDbPath);
  let executorCalls = 0;
  try {
    const restoredOutbox = new OfflineOutboxService(dispatchDb);
    const result = await restoredOutbox.dispatchNext({
      now: '2026-12-23T12:00:00.000Z',
      executor: { execute: async () => { executorCalls += 1; return { status: 'acked' }; } },
    });
    assert.equal(result.dispatched, false);
    assert.equal(executorCalls, 0);
    assert.equal(dispatchDb.prepare('SELECT state FROM shall_offline_outbox WHERE command_id = ?').get('w574-outbox-inflight').state, 'pending');
    assert.equal(dispatchDb.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE state = ?').get('inflight').c, 0);
    assert.equal(dispatchDb.prepare('SELECT COUNT(*) AS c FROM shall_offline_outbox WHERE lease_token IS NOT NULL').get().c, 0);
  } finally {
    dispatchDb.close();
  }
});

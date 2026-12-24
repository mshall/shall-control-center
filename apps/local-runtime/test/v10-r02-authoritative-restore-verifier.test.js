// V10 R02 — SW-420/R02 authoritative restore-verifier contract.
//
// Proves the W414-F1/F2/F3 fixes on a real synthetic restore:
//   - verifyServiceRuntimeManifest / evaluateServiceRestoreEvidence anchor the
//     sealed manifest's restoredState to the actual target with the
//     authoritative verifyRestoreRuntimeManifest (wrong profile digest,
//     migration count/digest, table digest/set, or database path all reject);
//   - a same-length post-emission DB row change is rejected by the adapter;
//   - extra unlisted target files are rejected by a directory inventory while
//     the expected restore-audit files and SQLite sidecars stay allowed;
//   - the real restore -> adapter -> restoreDrill verdict remains blocked with
//     exactly the two honest account_manifest_missing blockers and runtime ok.
//
// Synthetic temp-only. No real dataDir, owner database, network or secret.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_REPORT_PATH,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w420-authoritative-restore-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T11:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([Object.freeze({ id: 'device:d1', subject: 'd1' })]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', mode: 0o640, bytes: Buffer.from('{"name":"Synthetic W420 Brand"}') },
  { path: 'capture-settings.json', mode: 0o600, bytes: Buffer.from('{"capture":false}') },
  { path: 'resource-profile-state.json', mode: 0o640, bytes: Buffer.from('{"synthetic":true}') },
  { path: 'plugin-connections.json', mode: 0o644, bytes: Buffer.from('{"format":"shall.plugin-connections.metadata","version":1,"scopes":[],"attempts":[]}') },
  { path: 'repair-audit.sqlite', mode: 0o600, bytes: Buffer.from('synthetic W420 repair-audit profile placeholder') },
  { path: 'attachments/notes.txt', mode: 0o640, bytes: Buffer.from('synthetic w420 attachment notes\n') },
  { path: 'attachments/nested/deep.txt', mode: 0o604, bytes: Buffer.from('synthetic w420 nested attachment\n') },
  { path: 'previews/preview.bin', mode: 0o644, bytes: Buffer.from([0, 1, 2, 3, 255, 0]) },
]);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, ...relativePath.split('/'));
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W420_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W420_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W420_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W420_ATTACH_CRED_MARKER"}'), 0o600);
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
    insert('INSERT INTO devices(id,user_id,name,state) VALUES (?,?,?,?)', 'd2', 'u1', 'Synthetic Device Two', 'pending_enrollment');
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
    // Policy-excluded identity/session rows (explicitly not restored).
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W420_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)',
      'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W420_ISSUER_MARKER', 'W420_SUBJECT_MARKER', AT, AT);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w420-authoritative-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  assert.equal(migrate(db).length, EXPECTED_SCHEMA_VERSION);
  seedDatabase(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  chmodSync(dbPath, 0o640);
  seedProfile(live);
  return { root, live, dbPath, outDir: join(root, 'archives') };
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

function captureThrow(fn) {
  try {
    fn();
    return { threw: false, code: null };
  } catch (error) {
    return { threw: true, code: error?.code ?? null };
  }
}

function resealRuntimeManifest(manifest) {
  const { seal: sealBefore, ...unsigned } = manifest;
  manifest.seal = { ...sealBefore, digest: sha256Hex(canonicalJson(unsigned)) };
  return manifest;
}

test('SW-420/R02 authoritative restore verifier: adapter anchors restoredState to the actual target (F1/F2/F3); real verdict stays blocked with exactly 2 account blockers', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t);
  const liveCanonical = realpathSync(fixture.live);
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
  const profilePaths = [...verified.meta.profile.files.map((file) => file.path)].sort();
  assert.deepEqual(profilePaths, PROFILE.map((file) => file.path).sort());

  const SOURCE_PROFILE_ID = 'w420-authoritative-restore-source';
  const TARGET_PROFILE_ID = 'w420-authoritative-restore-target';
  const sourceBefore = collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: liveCanonical,
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: profilePaths,
  });

  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: join(fixture.root, 'live-data-isolated-restore'),
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');

  const targetDir = restored.targetDir;
  const targetDbPath = join(targetDir, 'shall-control-center.db');
  const reportPath = join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  const manifest = report.runtimeManifest;
  assert.ok(manifest && manifest.runtime?.sealed === true);
  assert.equal(manifest.restoredState.databaseFile, 'shall-control-center.db');
  assert.equal(manifest.restoredState.profileFiles.some((file) => file.path === 'repair-audit.sqlite'), true);

  const sourceAfter = collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: liveCanonical,
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: profilePaths,
  });
  const targetAfter = collectRestoreDrillManifest({
    profileId: TARGET_PROFILE_ID,
    profilePath: targetDir,
    dbPath: targetDbPath,
    rootDir: targetDir,
    filePaths: profilePaths,
    isolated: true,
  });
  const targetBefore = {
    profile: { profileId: TARGET_PROFILE_ID, path: targetDir },
    isolated: true,
    files: [],
    data: { tables: [] },
  };
  const expectedSchema = {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS,
  };
  const receipts = readFileSync(
    join(targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8',
  ).trim().split('\n').map((line) => JSON.parse(line));
  const evaluateArgs = {
    report,
    receipts,
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: SOURCE_PROFILE_ID,
    targetProfileId: TARGET_PROFILE_ID,
    planId: 'w420-v10-r02-authoritative-restore-verifier',
    expectedSchema,
    targetDir,
    passphrase: PASSPHRASE,
  };
  const evaluateWith = (overrides = {}) => evaluateServiceRestoreEvidence(
    { ...evaluateArgs, ...overrides },
    { now: EVAL_NOW },
  );

  // -----------------------------------------------------------------------
  // 1. The authoritative verifier exposes the actual target facts the adapter
  //    anchors to; the real baseline verdict is unchanged: exactly 2 accounts.
  // -----------------------------------------------------------------------
  const authoritative = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(authoritative.ok, true);
  assert.equal(authoritative.databaseFile, manifest.restoredState.databaseFile);
  assert.equal(authoritative.migrationCount, manifest.restoredState.migrationCount);
  assert.equal(authoritative.migrationsSha256, manifest.restoredState.migrationsSha256);
  assert.equal(authoritative.tablesDigest, manifest.restoredState.tablesDigest);
  assert.deepEqual(authoritative.tables, manifest.restoredState.tables);
  assert.equal(authoritative.profileFilesDigest, manifest.restoredState.profileFilesDigest);
  assert.deepEqual(authoritative.profileFiles, manifest.restoredState.profileFiles);
  assert.deepEqual(authoritative.runtimeCounts, manifest.runtime.counts);

  const baselineVerify = verifyServiceRuntimeManifest(manifest, { targetAfter, targetDir, passphrase: PASSPHRASE });
  assert.equal(baselineVerify.ok, true);
  assert.deepEqual(baselineVerify.runtime, manifest.runtime.collections);
  // Caller-collected targetAfter.profile.path is accepted as the target
  // context when targetDir is omitted (backward-compatible callers). Keyed
  // evidence still needs the backup passphrase for the HMAC check.
  assert.equal(verifyServiceRuntimeManifest(manifest, { targetAfter, passphrase: PASSPHRASE }).ok, true);
  const noKeyAdapter = verifyServiceRuntimeManifest(manifest, { targetAfter });
  assert.equal(noKeyAdapter.ok, false, 'keyed runtime evidence is not a pass without the passphrase');
  assert.ok(noKeyAdapter.problems.includes('runtime_manifest_authenticity_unverified'));

  const baseline = evaluateWith();
  const drill = baseline.report;
  assert.equal(drill.verdict, 'blocked');
  assert.equal(drill.ok, false);
  assert.deepEqual(countBlockers(drill), { account_manifest_missing: 2 });
  assert.equal(drill.blockers.length, 2);
  assert.equal(drill.checks.runtime.ok, true);
  assert.equal(drill.checks.data.ok, true);
  assert.equal(drill.checks.files.ok, true);
  assert.equal(drill.checks.audit.ok, true);
  assert.deepEqual(baseline.input.targetAfter.runtime, manifest.runtime.collections);
  assert.equal(baseline.input.sourceBefore.runtime, undefined);

  // Without any actual target path, fail closed instead of trusting a resealed
  // manifest. targetAfter without profile.path + no explicit targetDir.
  const targetWithoutPath = structuredClone(targetAfter);
  delete targetWithoutPath.profile;
  const noContext = verifyServiceRuntimeManifest(manifest, { targetAfter: targetWithoutPath });
  assert.equal(noContext.ok, false);
  assert.equal(noContext.runtime, null);
  assert.ok(noContext.problems.includes('runtime_manifest_authoritative_target_required'));
  const noContextEval = evaluateWith({ targetAfter: targetWithoutPath, targetDir: undefined });
  assert.equal(noContextEval.report.checks.runtime.ok, false);
  assert.ok((countBlockers(noContextEval.report).runtime_manifest_missing ?? 0) >= 1);

  // -----------------------------------------------------------------------
  // 2. W414-F1: resealed manifests with wrong restored-state claims reject
  //    against the actual target, and the evaluator no longer mistakes them
  //    for the valid baseline.
  // -----------------------------------------------------------------------
  const f1Cases = [
    {
      label: 'profileFilesDigestWrong',
      mutate: (m) => { m.restoredState.profileFilesDigest = 'f'.repeat(64); },
      problem: 'runtime_manifest_authoritative_profile_files_mismatch',
    },
    {
      label: 'migrationCountWrong',
      mutate: (m) => { m.restoredState.migrationCount += 1; },
      problem: 'runtime_manifest_authoritative_migration_mismatch',
    },
    {
      label: 'migrationsSha256Wrong',
      mutate: (m) => { m.restoredState.migrationsSha256 = 'e'.repeat(64); },
      problem: 'runtime_manifest_authoritative_migration_mismatch',
    },
    {
      label: 'perTableSha256Wrong',
      mutate: (m) => {
        const table = m.restoredState.tables.find((entry) => entry.name === 'devices');
        table.sha256 = 'd'.repeat(64);
        m.restoredState.tablesDigest = sha256Hex(canonicalJson(m.restoredState.tables));
      },
      problem: 'runtime_manifest_authoritative_tables_mismatch',
    },
    {
      label: 'tableNameSetReplacedByDuplicate',
      mutate: (m) => {
        const zeroRow = m.restoredState.tables.filter((entry) => entry.rows === 0);
        assert.ok(zeroRow.length >= 2);
        zeroRow[0].name = zeroRow[1].name;
        m.restoredState.tablesDigest = sha256Hex(canonicalJson(m.restoredState.tables));
      },
      problem: 'runtime_manifest_authoritative_tables_mismatch',
    },
    {
      label: 'databaseFilePointsOutside',
      mutate: (m) => { m.restoredState.databaseFile = '../outside.db'; },
      problem: 'runtime_manifest_authoritative_database_file_mismatch',
    },
  ];
  for (const f1Case of f1Cases) {
    const clone = structuredClone(report);
    f1Case.mutate(clone.runtimeManifest);
    resealRuntimeManifest(clone.runtimeManifest);
    const verification = verifyServiceRuntimeManifest(clone.runtimeManifest, { targetAfter, targetDir, passphrase: PASSPHRASE });
    assert.equal(verification.ok, false, f1Case.label);
    assert.equal(verification.runtime, null, f1Case.label);
    assert.ok(verification.problems.includes(f1Case.problem),
      `${f1Case.label}: expected ${f1Case.problem} in ${JSON.stringify(verification.problems)}`);
    assert.ok(verification.problems.includes('runtime_manifest_target_manifest_required') === false,
      `${f1Case.label}: targetAfter was supplied`);
    const evaluated = evaluateWith({ report: clone });
    assert.equal(evaluated.report.verdict, 'blocked', f1Case.label);
    assert.equal(evaluated.report.checks.runtime.ok, false, f1Case.label);
    const counts = countBlockers(evaluated.report);
    assert.equal(counts.account_manifest_missing, 2, f1Case.label);
    assert.equal(counts.runtime_manifest_missing, 1, f1Case.label);
    assert.equal(evaluated.input.targetAfter.runtime, undefined, f1Case.label);
  }
  // The actual target is untouched by those in-memory clones.
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.deepEqual(countBlockers(evaluateWith().report), { account_manifest_missing: 2 });

  // -----------------------------------------------------------------------
  // 3. W414-F2: same-length post-emission DB row change is caught by the
  //    authoritative verifier and therefore by the adapter.
  // -----------------------------------------------------------------------
  const originalDbBytes = readFileSync(targetDbPath);
  {
    const db = new DatabaseSync(targetDbPath);
    try {
      const before = db.prepare('SELECT name FROM devices WHERE id = ?').get('d2');
      db.prepare('UPDATE devices SET name = ? WHERE id = ?').run('Synthetic Device Tw0', 'd2');
      const after = db.prepare('SELECT name FROM devices WHERE id = ?').get('d2');
      assert.equal(after.name.length, before.name.length);
      assert.notEqual(after.name, before.name);
    } finally {
      db.close();
    }

    const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir }));
    assert.equal(caught.threw, true);
    assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);

    const mutatedTargetAfter = collectRestoreDrillManifest({
      profileId: TARGET_PROFILE_ID,
      profilePath: targetDir,
      dbPath: targetDbPath,
      rootDir: targetDir,
      filePaths: profilePaths,
      isolated: true,
    });
    const adapter = verifyServiceRuntimeManifest(manifest, {
      targetAfter: mutatedTargetAfter,
      targetDir,
      passphrase: PASSPHRASE,
    });
    assert.equal(adapter.ok, false);
    assert.equal(adapter.runtime, null);
    assert.ok(adapter.problems.includes('runtime_manifest_authoritative_verification_failed'));

    const drillAfter = evaluateWith({ targetAfter: mutatedTargetAfter }).report;
    assert.equal(drillAfter.verdict, 'blocked');
    assert.equal(drillAfter.checks.runtime.ok, false);
    assert.equal(drillAfter.checks.data.ok, false);
    const counts = countBlockers(drillAfter);
    assert.ok((counts.runtime_manifest_missing ?? 0) >= 1);
    assert.ok((counts.data_row_hash_mismatch ?? 0) >= 1);
  }
  writeFileSync(targetDbPath, originalDbBytes);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    rmSync(`${targetDbPath}${suffix}`, { force: true });
  }
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.deepEqual(countBlockers(evaluateWith().report), { account_manifest_missing: 2 });

  // -----------------------------------------------------------------------
  // 4. W414-F3: extra unlisted target files reject; expected audit files and
  //    SQLite sidecar/WAL conventions remain allowed (no real-restore false
  //    positive).
  // -----------------------------------------------------------------------
  {
    const extraPath = join(targetDir, 'attachments', 'credentials.json');
    writeFileSync(extraPath, '{"added":"post-emission-extra"}', { mode: 0o600 });
    const extra = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir }));
    assert.equal(extra.threw, true);
    assert.equal(extra.code, E.RUNTIME_MANIFEST_TAMPERED);

    const extraVerify = verifyServiceRuntimeManifest(manifest, { targetAfter, targetDir, passphrase: PASSPHRASE });
    assert.equal(extraVerify.ok, false);
    assert.equal(extraVerify.runtime, null);
    assert.ok(extraVerify.problems.includes('runtime_manifest_authoritative_verification_failed'));

    const extraEval = evaluateWith().report;
    assert.equal(extraEval.verdict, 'blocked');
    assert.equal(extraEval.checks.runtime.ok, false);
    const extraCounts = countBlockers(extraEval);
    assert.equal(extraCounts.account_manifest_missing, 2);
    assert.equal(extraCounts.runtime_manifest_missing, 1);

    rmSync(extraPath, { force: true });
    assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  }
  {
    const allowedSidecars = [
      'shall-control-center.db-wal', 'shall-control-center.db-shm', 'shall-control-center.db-journal',
      'repair-audit.sqlite-wal', 'repair-audit.sqlite-shm', 'repair-audit.sqlite-journal',
    ];
    for (const name of allowedSidecars) {
      writeFileSync(join(targetDir, name), Buffer.from('synthetic sidecar convention'));
    }
    try {
      assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true,
        'restore-audit files + DB/WAL sidecars are allowed by the inventory');
      const withSidecars = verifyServiceRuntimeManifest(manifest, { targetAfter, targetDir, passphrase: PASSPHRASE });
      assert.equal(withSidecars.ok, true);
    } finally {
      for (const name of allowedSidecars) rmSync(join(targetDir, name), { force: true });
    }
    assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  }

  // -----------------------------------------------------------------------
  // 5. W414-F4 boundary is preserved: runtime collection semantics remain the
  //    evaluator's responsibility (adapter still passes resealed active data;
  //    the evaluator blocks it). No semantic relaxation was introduced.
  // -----------------------------------------------------------------------
  {
    const active = structuredClone(report);
    active.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').active = true;
    resealRuntimeManifest(active.runtimeManifest);
    const activeVerify = verifyServiceRuntimeManifest(active.runtimeManifest, { targetAfter, targetDir, passphrase: PASSPHRASE });
    assert.equal(activeVerify.ok, true, 'adapter remains structural for runtime semantics');
    const activeDrill = evaluateWith({ report: active }).report;
    assert.equal(activeDrill.verdict, 'blocked');
    assert.equal(activeDrill.checks.runtime.ok, false);
    assert.ok((countBlockers(activeDrill).runtime_active ?? 0) >= 1);
  }

  // -----------------------------------------------------------------------
  // 6. Final baseline: real restore -> adapter -> restoreDrill still blocked
  //    with exactly the two honest account_manifest_missing blockers.
  // -----------------------------------------------------------------------
  const finalEval = evaluateWith();
  assert.deepEqual(countBlockers(finalEval.report), { account_manifest_missing: 2 });
  assert.equal(finalEval.report.checks.runtime.ok, true);
  assert.equal(finalEval.report.checks.runtime.allInactive, true);
  assert.deepEqual(finalEval.input.targetAfter.runtime, manifest.runtime.collections);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
});

// V10 R02 / C4 — SW-372 restore evidence contract.
//
// Synthetic temp-only drill. It exercises the additive isolated full-database
// restore service and maps its ACTUAL receipts/report + actual DB/file
// observations through restoreEvidenceAdapter.js into the merged pure
// restoreDrill evaluator.
//
// What this proves:
//   - W367-G6 is fixed: report.schema is the report-schema id and schema
//     verification evidence is report.schemaResult;
//   - the report now carries completed ordered steps, an actual statfs space
//     observation, a real security-ledger snapshot, explicit sanctioned row
//     exclusion categories with row/byte accounting, and a sealed
//     restored-runtime manifest verified against the actual restored state
//     (SW-398; proof in v10-r02-runtime-manifest-proof.test.js);
//   - restoreDrill evaluates the real evidence with the sanctioned row
//     exclusions applied and no fabricated account proof: blockers drop from
//     27 to exactly 2 account_manifest_missing;
//   - tampered evidence, missing/unknown evidence and an early/pending restore
//     remain blocked.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  EXCLUDED_ACCOUNT_DEPENDENT_TABLES,
  EXCLUDED_IDENTITY_AND_SESSION_TABLES,
  EXCLUDED_TABLE_ROWS,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_RECEIPT_SCHEMA,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_REPORT_SCHEMA,
  ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  mapServiceExcludedFiles,
  mapServiceRowExclusions,
} from '../src/restoreEvidenceAdapter.js';
import {
  RESTORE_DRILL_REQUIRED_STEPS,
  evaluateRestoreRehearsal,
} from '../../../packages/shall-product/src/restoreDrill.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w372-restore-evidence-passphrase';
const AT = '2026-12-23T00:00:00.000Z';
const BACKUP_ISO = '2026-12-23T04:00:00.000Z';
const RESTORE_ISO = '2026-12-23T05:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T06:00:00.000Z');

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 3, device: 4, publication: 5 }),
  revoked: Object.freeze([Object.freeze({ id: 'device:d1', subject: 'd1' })]),
  published: Object.freeze([]),
});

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
const EXCLUDED_SECRET_PATHS = Object.freeze([
  '.env', 'attachments/.env', 'attachments/credentials.json', 'credentials.json',
]);

const sha256Hex = (value) => createHash('sha256').update(value).digest('hex');
const sha256Text = (text) => sha256Hex(Buffer.from(String(text), 'utf8'));
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

function openImmutable(dbPath) {
  return new DatabaseSync(`${pathToFileURL(dbPath).href}?immutable=1`, { readOnly: true });
}

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W372_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W372_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W372_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W372_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W372_PRIVATE_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W372_SYMLINK_MARKER\n'), 0o600);
  symlinkSync(join(root, 'outside-secret.txt'), join(live, 'attachments/link-out.txt'));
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

    // Policy-excluded identity/session and account-dependent rows.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W372_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'W372_INVITE_MARKER_0000000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W372_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W372_ISSUER_MARKER', 'W372_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)', 'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W372_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W372_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W372_ISSUER_MARKER', 'W372_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W372_OWNER_PROOF_MARKER_0000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W372_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W372_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w372-restore-evidence-'));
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
  seedProfile(live, root);
  return { root, live, dbPath, outDir: join(root, 'archives') };
}

function readRestoreArtifacts(targetDir) {
  const receiptsPath = join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const reportPath = join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsRaw = readFileSync(receiptsPath, 'utf8');
  const reportRaw = readFileSync(reportPath);
  const receipts = receiptsRaw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const report = JSON.parse(reportRaw.toString('utf8'));
  return { receiptsPath, reportPath, receiptsRaw, reportRaw, receipts, report };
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
  try { fn(); return { threw: false, code: null }; } catch (error) { return { threw: true, code: error?.code ?? null }; }
}

test('SW-372/R02 real isolated restore evidence maps into restoreDrill: 27 -> 3 honest blockers; tamper, unknown and pending stay blocked', {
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
  assert.equal(verified.archiveSha256, created.archiveSha256);
  assert.equal(verified.backupId, created.backupId);

  const profilePaths = [...verified.meta.profile.files.map((file) => file.path)].sort();
  assert.equal(profilePaths.length, PROFILE.length);
  assert.deepEqual(
    [...new Set(verified.manifest.excluded.map((entry) => entry.path))].sort(),
    [...EXCLUDED_SECRET_PATHS].sort(),
  );

  const SOURCE_PROFILE_ID = 'w372-r02-isolated-source-live';
  const TARGET_PROFILE_ID = 'w372-r02-isolated-target';
  const PENDING_TARGET_PROFILE_ID = 'w372-r02-isolated-pending-target';

  // Capture the source manifest BEFORE the restore; capture it again afterwards
  // to prove the original profile is unchanged.
  const sourceBefore = collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: liveCanonical,
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: profilePaths,
  });

  const targetCandidate = join(fixture.root, 'live-data-isolated-restore');
  const restored = restoreFullDatabaseBackup({
    archivePath: created.archivePath,
    passphrase: PASSPHRASE,
    targetDir: targetCandidate,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  });
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.outcome, 'restored_and_schema_verified');

  const artifacts = readRestoreArtifacts(restored.targetDir);
  const { report: reportOnDisk, receipts, reportRaw, receiptsRaw, receiptsPath, reportPath } = artifacts;

  // -----------------------------------------------------------------------
  // 1. W367-G6 fixed: the report-schema id is preserved.
  // -----------------------------------------------------------------------
  assert.equal(reportOnDisk.schema, ISOLATED_RESTORE_REPORT_SCHEMA);
  assert.equal(typeof reportOnDisk.schema, 'string');
  assert.equal(typeof reportOnDisk.schemaResult, 'object');
  assert.deepEqual(reportOnDisk.schemaResult, restored.schema);
  assert.equal(reportOnDisk.schemaResult.status, 'up_to_date');
  assert.equal(reportOnDisk.schemaResult.verified, true);
  assert.deepEqual(reportOnDisk, restored.report);
  assert.equal(reportOnDisk.version, 1);
  assert.equal(receipts[1].artifacts.recoveryReport.sha256, sha256Hex(reportRaw));

  // -----------------------------------------------------------------------
  // 2. Ordered actual steps, real space observation, security snapshot,
  //    explicit row-exclusion accounting and honest runtime snapshot.
  // -----------------------------------------------------------------------
  const stepNames = reportOnDisk.steps.map((step) => step.name);
  assert.equal(new Set(stepNames).size, stepNames.length, 'no duplicate step records');
  for (const required of RESTORE_DRILL_REQUIRED_STEPS) assert.ok(stepNames.includes(required), `step ${required} recorded`);
  assert.ok(stepNames.indexOf('check_space') < stepNames.indexOf('check_schema'));
  assert.ok(stepNames.indexOf('check_schema') < stepNames.indexOf('migrate'));
  assert.ok(stepNames.indexOf('migrate') < stepNames.indexOf('write'));
  assert.ok(stepNames.indexOf('write') < stepNames.indexOf('verify_restored'));
  for (const step of reportOnDisk.steps) assert.equal(step.outcome, 'ok', `step ${step.name} actually completed ok`);
  // One extra, real step: the transactional restored-target hardening pass
  // runs after migration/exclusions and before the final write/verification.
  assert.equal(reportOnDisk.steps.length, RESTORE_DRILL_REQUIRED_STEPS.length + 1);
  assert.equal(stepNames.includes('harden_restored_runtime'), true);
  assert.ok(stepNames.indexOf('migrate') < stepNames.indexOf('harden_restored_runtime'));
  assert.ok(stepNames.indexOf('harden_restored_runtime') < stepNames.indexOf('write'));

  assert.equal(reportOnDisk.space.status, 'sufficient');
  assert.ok(Number.isSafeInteger(reportOnDisk.space.availableBytes) && reportOnDisk.space.availableBytes >= 0);
  assert.ok(Number.isSafeInteger(reportOnDisk.space.requiredBytes) && reportOnDisk.space.requiredBytes > 0);
  assert.ok(reportOnDisk.space.availableBytes >= reportOnDisk.space.requiredBytes);
  assert.equal(reportOnDisk.space.observedBeforeTargetCreation, true);
  assert.match(reportOnDisk.space.method, /statfsSync/);

  const loss = reportOnDisk.dataComparison.dataLoss;
  assert.ok(loss.intentionalRows > 0 && loss.intentionalBytes > 0);
  assert.equal(loss.unintendedRows, 0);
  assert.equal(loss.unintendedBytes, 0);
  assert.equal(reportOnDisk.dataExclusions.rows, loss.intentionalRows);
  assert.equal(reportOnDisk.dataExclusions.bytes, loss.intentionalBytes);
  assert.deepEqual(reportOnDisk.dataExclusions.categories.identityAndSession, [...EXCLUDED_IDENTITY_AND_SESSION_TABLES]);
  assert.deepEqual(reportOnDisk.dataExclusions.categories.accountDependent, [...EXCLUDED_ACCOUNT_DEPENDENT_TABLES]);
  assert.equal(reportOnDisk.dataExclusions.tables.length, EXCLUDED_TABLE_ROWS.length);
  for (const table of reportOnDisk.dataExclusions.tables) {
    assert.ok(['identityAndSession', 'accountDependent'].includes(table.category));
    assert.ok(table.existed === true && table.rowsRemoved > 0);
  }

  const snapshot = reportOnDisk.securitySnapshot;
  assert.equal(snapshot.currentChecked, true);
  assert.deepEqual(snapshot.backup, SECURITY);
  assert.deepEqual(snapshot.current, SECURITY);
  assert.deepEqual(snapshot.revocationDomains, ['access', 'device', 'publication']);
  assert.deepEqual(snapshot.revokedIds, ['device:d1']);
  assert.equal(snapshot.accountId, null);
  assert.equal(snapshot.consentEpoch, null);
  assert.equal(snapshot.revocationEpoch, null);
  assert.ok(snapshot.unavailableFields && Object.keys(snapshot.unavailableFields).length === 3);

  assert.equal(reportOnDisk.runtimeSnapshot.sealed, true);
  assert.equal(reportOnDisk.runtimeSnapshot.manifestSchema, ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA);
  assert.equal(reportOnDisk.runtimeSnapshot.sealDigest, reportOnDisk.runtimeManifest.seal.digest);
  assert.equal(reportOnDisk.runtimeSnapshot.restoredTableRows.devices, 1);

  const chain = verifyRestoreAuditChain({ targetDir: restored.targetDir });
  assert.equal(chain.ok, true);
  assert.equal(chain.count, 2);
  assert.equal(chain.tipHash, receipts[1].receiptHash);

  // -----------------------------------------------------------------------
  // 3. Real manifests captured from actual state, then mapped by the adapter.
  // -----------------------------------------------------------------------
  const sourceAfter = collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: liveCanonical,
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: profilePaths,
  });
  assert.deepEqual(sourceAfter, sourceBefore, 'the live source profile is byte-for-byte unchanged');

  const targetAfter = collectRestoreDrillManifest({
    profileId: TARGET_PROFILE_ID,
    profilePath: restored.targetDir,
    dbPath: join(restored.targetDir, 'shall-control-center.db'),
    rootDir: restored.targetDir,
    filePaths: profilePaths,
    isolated: true,
  });
  const targetBefore = {
    profile: { profileId: TARGET_PROFILE_ID, path: restored.targetDir },
    isolated: true,
    files: [],
    data: { tables: [] },
  };
  assert.equal(targetAfter.profile.path, reportOnDisk.target.canonicalPath);

  const expectedSchema = {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS,
  };
  const evaluated = evaluateServiceRestoreEvidence({
    report: reportOnDisk,
    receipts,
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: SOURCE_PROFILE_ID,
    targetProfileId: TARGET_PROFILE_ID,
    planId: 'w372-v10-r02-restore-evidence-contract',
    expectedSchema,
    targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  const drill = evaluated.report;
  const baselineInput = evaluated.input;

  // Real path exclusions are mapped from the actual default secret denylist.
  assert.equal(drill.checks.exclusions.ok, true);
  assert.equal(drill.checks.exclusions.backupCovered, true);
  assert.equal(drill.checks.exclusions.restoredAny, false);
  assert.ok(drill.checks.exclusions.counts.tokens >= EXCLUDED_SECRET_PATHS.length);
  assert.equal(drill.checks.exclusions.counts.deviceSecrets, 0);
  assert.deepEqual(mapServiceExcludedFiles(reportOnDisk.archive.excludedFiles).tokens, [...EXCLUDED_SECRET_PATHS].sort());
  assert.deepEqual(mapServiceRowExclusions(reportOnDisk), {
    identityAndSession: [...EXCLUDED_IDENTITY_AND_SESSION_TABLES].sort(),
    accountDependent: [...EXCLUDED_ACCOUNT_DEPENDENT_TABLES].sort(),
  });

  // The sanctioned row exclusions are accounted for instead of fabricating rows.
  assert.equal(drill.checks.data.ok, true);
  assert.equal(drill.checks.data.summary.rows.missing, 0);
  assert.equal(drill.checks.data.summary.bytes.missing, 0);
  assert.equal(drill.checks.data.summary.rows.intentional, loss.intentionalRows);
  assert.equal(drill.checks.data.summary.bytes.intentional, loss.intentionalBytes);
  assert.equal(drill.checks.data.intentionalExclusions.rows, loss.intentionalRows);
  assert.equal(drill.checks.data.intentionalExclusions.bytes, loss.intentionalBytes);
  assert.equal(drill.intentionalExclusions.rows, loss.intentionalRows);
  assert.equal(drill.checks.data.tables.find((table) => table.name === 'sessions').sanctionedExclusionCategory, 'identityAndSession');

  // Steps/space/receipts are the actual service evidence, not synthesized.
  assert.equal(drill.checks.restore.ok, true);
  assert.equal(drill.checks.restore.allRequiredStepsOk, true);
  assert.equal(drill.checks.restore.outcome, 'completed');
  assert.equal(drill.checks.space.ok, true);
  assert.equal(drill.checks.space.status, 'sufficient');
  assert.equal(drill.checks.measured.ok, true);
  assert.equal(drill.recoveryTime.status, 'measured');
  assert.equal(drill.recoveryTime.elapsedMs, reportOnDisk.recoveryTime.elapsedMs);
  assert.equal(drill.dataLoss.status, 'measured');
  assert.equal(drill.dataLoss.rows, loss.rows);
  assert.equal(drill.dataLoss.bytes, loss.bytes);
  assert.equal(drill.dataLoss.intentionalRows, loss.intentionalRows);
  assert.equal(drill.dataLoss.intentionalBytes, loss.intentionalBytes);
  assert.equal(drill.dataLoss.unintendedRows, 0);
  assert.equal(drill.dataLoss.unintendedBytes, 0);

  for (const check of ['isolation', 'backup', 'restore', 'space', 'schema', 'data', 'files', 'audit', 'exclusions', 'measured', 'runtime']) {
    assert.equal(drill.checks[check].ok, true, `restoreDrill check ${check} is ok on real evidence`);
  }

  // Runtime is now a sealed manifest verified against the actual restored
  // state. The ONLY remaining honest blockers: no account consent/revocation
  // epoch model exists in the service product evidence.
  assert.equal(drill.verdict, 'blocked');
  assert.equal(drill.ok, false);
  assert.equal(drill.blockers.length, 2);
  assert.deepEqual(countBlockers(drill), {
    account_manifest_missing: 2,
  });
  assert.equal(drill.checks.security.ok, false);
  assert.equal(drill.checks.runtime.ok, true);
  assert.equal(drill.diff.identical, false);

  // -----------------------------------------------------------------------
  // 4. Tampered evaluator evidence is still blocked.
  // -----------------------------------------------------------------------
  {
    const tampered = structuredClone(baselineInput);
    const rowTable = tampered.targetAfter.data.tables.find(
      (table) => table.rows.length > 0 && !EXCLUDED_TABLE_ROWS.includes(table.name),
    );
    assert.ok(rowTable, 'a non-excluded restored table has rows');
    rowTable.rows[0].sha256 = '0'.repeat(64);
    const blocked = evaluateRestoreRehearsal(tampered, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/data_row_hash_mismatch'));
  }
  {
    const tampered = structuredClone(baselineInput);
    tampered.restore.steps.find((step) => step.name === 'verify_restored').outcome = 'failed';
    const blocked = evaluateRestoreRehearsal(tampered, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/restore_step_failed'));
  }
  {
    // Drop the sanctioned exclusion declaration: the 15 really removed rows
    // must come back as ordinary missing-row blockers.
    const tampered = structuredClone(baselineInput);
    delete tampered.sourceBefore.excludedData;
    delete tampered.backup.excludedData;
    const blocked = evaluateRestoreRehearsal(tampered, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    const counts = countBlockers(blocked);
    assert.equal(counts.data_row_missing, loss.intentionalRows);
    assert.ok(counts.row_exclusion_manifest_missing >= 2);
  }
  {
    // A sanctioned excluded table that actually contains restored rows blocks.
    const tampered = structuredClone(baselineInput);
    tampered.targetAfter.data.tables.find((table) => table.name === 'sessions').rows.push({
      id: 'forged-session', sha256: 'a'.repeat(64), bytes: 3,
    });
    const blocked = evaluateRestoreRehearsal(tampered, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/row_exclusion_content_restored'));
  }
  {
    // A data-loss breakdown that does not add up is rejected.
    const tampered = structuredClone(baselineInput);
    tampered.receipts.dataLoss.unintendedRows = 1;
    const blocked = evaluateRestoreRehearsal(tampered, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/data_loss_invalid'));
  }
  {
    // With sanctioned exclusions the intentional/unintended split must be
    // represented, not silently left as an unknown breakdown.
    const incomplete = structuredClone(baselineInput);
    for (const field of ['intentionalRows', 'intentionalBytes', 'unintendedRows', 'unintendedBytes']) {
      delete incomplete.receipts.dataLoss[field];
    }
    const blocked = evaluateRestoreRehearsal(incomplete, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/data_loss_intentional_unknown'));
  }

  // -----------------------------------------------------------------------
  // 5. Tampering the actual service report/receipts is still rejected by the
  //    real hash chain.
  // -----------------------------------------------------------------------
  {
    const changedReceipts = structuredClone(receipts);
    changedReceipts[1].dataLoss.rows += 1;
    writeFileSync(receiptsPath, `${changedReceipts.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
    const caught = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
    assert.equal(caught.threw, true);
    assert.equal(caught.code, E.AUDIT_TAMPERED);
    writeFileSync(receiptsPath, receiptsRaw);

    const changedReport = Buffer.from(reportRaw);
    changedReport[changedReport.length - 1] ^= 0x01;
    writeFileSync(reportPath, changedReport);
    const caughtReport = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
    assert.equal(caughtReport.threw, true);
    assert.equal(caughtReport.code, E.AUDIT_TAMPERED);
    writeFileSync(reportPath, reportRaw);
    assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);
  }

  // -----------------------------------------------------------------------
  // 6. Missing/unknown evidence is still blocked (never back-filled).
  // -----------------------------------------------------------------------
  {
    const unknown = structuredClone(baselineInput);
    delete unknown.restore.steps;
    delete unknown.restore.space;
    delete unknown.receipts.recovery;
    delete unknown.receipts.dataLoss;
    const blocked = evaluateRestoreRehearsal(unknown, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    const counts = countBlockers(blocked);
    assert.equal(counts.restore_steps_missing, 1);
    assert.equal(counts.restore_step_missing, RESTORE_DRILL_REQUIRED_STEPS.length);
    assert.equal(counts.space_unknown, 1);
    assert.equal(counts.recovery_time_unknown, 1);
    assert.equal(counts.data_loss_unknown, 1);
    assert.equal(blocked.checks.space.status, 'unknown');
    assert.equal(blocked.recoveryTime.status, 'unknown');
    assert.equal(blocked.dataLoss.status, 'unknown');
  }
  {
    const unknown = structuredClone(baselineInput);
    unknown.backup.outcome = 'unverified';
    delete unknown.targetAfter.schema;
    delete unknown.targetAfter.account;
    const blocked = evaluateRestoreRehearsal(unknown, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/backup_unverified'));
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/schema_manifest_missing'));
  }

  // -----------------------------------------------------------------------
  // 7. Early/pending restore stays blocked: completed=false maps to the raw
  //    pending outcome and its migrate step is an honest skipped record.
  // -----------------------------------------------------------------------
  {
    const pendingCandidate = join(fixture.root, 'live-data-isolated-pending');
    const pending = restoreFullDatabaseBackup({
      archivePath: created.archivePath,
      passphrase: PASSPHRASE,
      targetDir: pendingCandidate,
      liveDataDir: fixture.live,
      confirm: true,
      currentSecurity: SECURITY,
      migrateOnRestore: false,
      now: new Date(RESTORE_ISO),
    });
    assert.equal(pending.complete, false);
    assert.equal(pending.outcome, 'restored_schema_pending');
    assert.equal(pending.report.schema, ISOLATED_RESTORE_REPORT_SCHEMA);
    assert.equal(pending.report.schemaResult.pending, true);
    assert.equal(pending.report.schemaResult.verified, false);
    assert.equal(pending.report.steps.find((step) => step.name === 'migrate').outcome, 'skipped');

    const pendingArtifacts = readRestoreArtifacts(pending.targetDir);
    assert.equal(pendingArtifacts.report.outcome, 'restored_schema_pending');
    assert.equal(pendingArtifacts.receipts[1].schemaResult.pending, true);
    assert.equal(verifyRestoreAuditChain({ targetDir: pending.targetDir }).ok, true);

    const pendingSourceAfter = collectRestoreDrillManifest({
      profileId: SOURCE_PROFILE_ID,
      profilePath: liveCanonical,
      dbPath: fixture.dbPath,
      rootDir: fixture.live,
      filePaths: profilePaths,
    });
    assert.deepEqual(pendingSourceAfter, sourceBefore);
    const pendingTargetAfter = collectRestoreDrillManifest({
      profileId: PENDING_TARGET_PROFILE_ID,
      profilePath: pending.targetDir,
      dbPath: join(pending.targetDir, 'shall-control-center.db'),
      rootDir: pending.targetDir,
      filePaths: profilePaths,
      isolated: true,
    });
    const pendingTargetBefore = {
      profile: { profileId: PENDING_TARGET_PROFILE_ID, path: pending.targetDir },
      isolated: true,
      files: [],
      data: { tables: [] },
    };
    const pendingEvaluated = evaluateServiceRestoreEvidence({
      report: pendingArtifacts.report,
      receipts: pendingArtifacts.receipts,
      verifiedBackup: verified,
      sourceBefore,
      sourceAfter: pendingSourceAfter,
      targetBefore: pendingTargetBefore,
      targetAfter: pendingTargetAfter,
      sourceProfileId: SOURCE_PROFILE_ID,
      targetProfileId: PENDING_TARGET_PROFILE_ID,
      planId: 'w372-v10-r02-restore-evidence-contract-pending',
      expectedSchema,
      targetDir: pending.targetDir,
      passphrase: PASSPHRASE,
    }, { now: EVAL_NOW });
    const pendingDrill = pendingEvaluated.report;
    const pendingCounts = countBlockers(pendingDrill);
    assert.equal(pendingDrill.verdict, 'blocked');
    assert.equal(pendingCounts.restore_incomplete, 1);
    assert.equal(pendingCounts.restore_step_skipped, 1);
    assert.equal(pendingCounts.account_manifest_missing, 2);
    assert.equal(pendingCounts.runtime_manifest_missing, 1);
    assert.equal(pendingCounts.goal_approval_reconciliation_missing, 1,
      'a pending restore without the verified reconciliation fact fails closed');
    assert.equal(pendingDrill.checks.restore.allRequiredStepsOk, false);
    assert.equal(pendingDrill.checks.restore.outcome, 'restored_schema_pending');
    assert.deepEqual(pendingDrill.checks.data.ok, true);
    assert.equal(pendingDrill.checks.space.ok, true);
    assert.equal(pendingDrill.blockers.length, 6);
  }

  t.diagnostic(`baseline restoreDrill verdict: ${drill.verdict} (${drill.blockers.length} blockers: ${JSON.stringify(countBlockers(drill))})`);
  t.diagnostic(`intentional exclusions: ${loss.intentionalRows} rows / ${loss.intentionalBytes} bytes; unintended: 0 / 0`);
});

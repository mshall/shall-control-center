// V10 R02 — SW-398 sealed restored-runtime manifest proof.
//
// Synthetic temp-only drill. It proves that the additive isolated full-database
// restore service now emits a REAL restored-runtime manifest, SHA-256 sealed
// over canonical JSON and verified against the actual restored state:
//   - restored schema version + migration head, table list/counts/digests,
//     app/runtime version and real restored profile file hashes/modes;
//   - runtime collections derived from the actual restored schedules/devices/
//     approvals rows (no persisted in-flight-write table -> []) and sealed
//     inactive with the product's planRuntimeRestore (revoked subjects stay
//     revoked);
//   - the adapter maps the verified manifest into targetAfter.runtime, so the
//     real restore -> adapter -> restoreDrill verdict is blocked with exactly
//     2 account_manifest_missing blockers and checks.runtime.ok === true;
//   - tampered, resealed, missing and unknown runtime manifests stay blocked,
//     and direct evaluator tampering still reports runtime blockers (the
//     evaluator is not weakened).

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
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_REPORT_PATH,
  ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import { evaluateRestoreRehearsal } from '../../../packages/shall-product/src/restoreDrill.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATION_FILES = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
const EXPECTED_MIGRATIONS = MIGRATION_FILES.map((file) => file.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = EXPECTED_MIGRATIONS.length;
const APP_PACKAGE = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8'));
const RUNTIME_PACKAGE = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const PASSPHRASE = 'synthetic-w398-runtime-manifest-passphrase';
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
const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

function writeFixtureFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function seedProfile(live, root) {
  for (const file of PROFILE) writeFixtureFile(live, file.path, file.bytes, file.mode);
  writeFixtureFile(live, '.env', Buffer.from('W398_ROOT_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'credentials.json', Buffer.from('{"secret":"W398_ROOT_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'attachments/.env', Buffer.from('W398_ATTACH_ENV_MARKER=nope\n'), 0o600);
  writeFixtureFile(live, 'attachments/credentials.json', Buffer.from('{"password":"W398_ATTACH_CRED_MARKER"}'), 0o600);
  writeFixtureFile(live, 'secrets/private.txt', Buffer.from('W398_PRIVATE_MARKER\n'), 0o600);
  writeFixtureFile(root, 'outside-secret.txt', Buffer.from('W398_SYMLINK_MARKER\n'), 0o600);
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
    // Two actual runtime devices: d1 is revoked by the backup security ledger,
    // d2 is physically revoked by the restore hardening pass.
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

    // Policy-excluded identity/session and account-dependent rows.
    insert('INSERT INTO sessions(id,user_id,expires_at) VALUES (?,?,?)', 's1', 'u1', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO pairing_tokens(id,user_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'pt1', 'u1', 'W398_PAIRING_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO invites(id,org_id,email,role,token_hash,expires_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'i1', 'o1', 'invite@example.invalid', 'org_owner', 'W398_INVITE_MARKER_0000000000000000000000000000000000000', '2030-01-01T00:00:00.000Z', 'u1');
    insert('INSERT INTO remote_sessions(id,device_id,token_hash,expires_at) VALUES (?,?,?,?)',
      'rs1', 'd1', 'W398_REMOTE_SESSION_MARKER_000000000000000000000000000000000', '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u1', 'u1', 'active', AT, AT);
    insert('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)', 'acc_u2', 'u2', 'active', AT, AT);
    insert('INSERT INTO shall_account_identities(id,account_id,issuer,subject,verified_at,created_at) VALUES (?,?,?,?,?,?)',
      'id1', 'acc_u1', 'W398_ISSUER_MARKER', 'W398_SUBJECT_MARKER', AT, AT);
    insert('INSERT INTO shall_account_memberships(id,account_id,organization_id,status,created_at,updated_at) VALUES (?,?,?,?,?,?)',
      'accmem_o1_u1', 'acc_u1', 'o1', 'active', AT, AT);
    insert('INSERT INTO shall_account_membership_roles(membership_id,role,granted_at) VALUES (?,?,?)', 'accmem_o1_u1', 'org_owner', AT);
    insert('INSERT INTO shall_account_sessions(id,account_id,token_hash,created_at,last_seen_at,idle_ttl_ms,idle_expires_at,absolute_expires_at) VALUES (?,?,?,?,?,?,?,?)',
      'as1', 'acc_u1', 'W398_ACCOUNT_SESSION_MARKER_00000000000000000000000000000000', AT, AT, 1000,
      '2030-01-01T00:00:00.000Z', '2030-01-02T00:00:00.000Z');
    insert('INSERT INTO shall_account_owner_proofs(id,owner_user_id,token_hash,issued_at,expires_at) VALUES (?,?,?,?,?)',
      'proof1', 'u1', 'W398_OWNER_PROOF_MARKER_0000000000000000000000000000000000', AT, '2030-01-01T00:00:00.000Z');
    insert('INSERT INTO shall_account_migration_claims(id,legacy_user_id,account_id,issuer,subject,idempotency_key,status,identity_id,proof_token_hash,inventory_fingerprint,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      'claim1', 'u1', 'acc_u1', 'W398_ISSUER_MARKER', 'W398_SUBJECT_MARKER', 'idem-1', 'linked', 'id1',
      'W398_OWNER_PROOF_MARKER_0000000000000000000000000000000000', 'synthetic-fingerprint', AT, AT);
    insert('INSERT INTO shall_account_migration_audit(id,at,event,claim_id,actor_user_id,account_id,detail_json) VALUES (?,?,?,?,?,?,?)',
      'ma1', AT, 'link_committed', 'claim1', 'u1', 'acc_u1', '{"marker":"W398_AUDIT_DETAIL_MARKER"}');
    insert('INSERT INTO shall_resource_shares(id,tenant_id,account_id,resource_type,resource_id,actions_json,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)',
      'share1', 't1', 'acc_u1', 'project', 'p1', '["read"]', 'acc_u2', AT);
    insert('INSERT INTO shall_resource_share_audit(id,at,event,share_id,tenant_id,account_id,resource_type,resource_id,actor_account_id,detail_json) VALUES (?,?,?,?,?,?,?,?,?,?)',
      'sa1', AT, 'share_created', 'share1', 't1', 'acc_u1', 'project', 'p1', 'acc_u2', '{"marker":"W398_SHARE_DETAIL_MARKER"}');
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w398-runtime-manifest-'));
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

test('SW-398/R02 actual restore emits and verifies a sealed restored-runtime manifest: runtime_manifest_missing resolves; tamper, reseal, unknown and missing stay blocked', {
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
  assert.equal(profilePaths.length, PROFILE.length);

  const SOURCE_PROFILE_ID = 'w398-r02-runtime-manifest-source';
  const TARGET_PROFILE_ID = 'w398-r02-runtime-manifest-target';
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

  const reportPath = join(restored.targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsPath = join(restored.targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const originalReportBytes = readFileSync(reportPath);
  const originalReceiptsBytes = readFileSync(receiptsPath);
  const report = JSON.parse(originalReportBytes.toString('utf8'));
  const receipts = originalReceiptsBytes.toString('utf8').trim().split('\n').map((line) => JSON.parse(line));

  // -----------------------------------------------------------------------
  // 1. The emitted manifest is real restored state and its SHA-256 seal holds.
  // -----------------------------------------------------------------------
  const manifest = report.runtimeManifest;
  assert.ok(manifest, 'report carries the sealed restored-runtime manifest');
  assert.equal(manifest.schema, ISOLATED_RESTORE_RUNTIME_MANIFEST_SCHEMA);
  assert.equal(manifest.version, 1);
  assert.equal(manifest.seal.algorithm, 'sha256');
  assert.equal(manifest.seal.canonicalization, 'canonicalJson');
  assert.match(manifest.seal.digest, /^[0-9a-f]{64}$/);
  {
    const { seal, ...unsigned } = manifest;
    assert.equal(seal.digest, sha256Hex(canonicalJson(unsigned)), 'seal equals sha256(canonicalJson(manifest without seal))');
  }
  assert.deepEqual(restored.runtimeManifest, manifest);
  assert.equal(report.runtimeSnapshot.sealed, true);
  assert.equal(report.runtimeSnapshot.sealDigest, manifest.seal.digest);
  assert.equal(report.runtimeSnapshot.restoredTableRows.devices, 2);

  const state = manifest.restoredState;
  assert.equal(state.databaseFile, 'shall-control-center.db');
  assert.equal(state.schemaVersion, EXPECTED_SCHEMA_VERSION);
  assert.equal(state.migrationHead, EXPECTED_MIGRATIONS[EXPECTED_MIGRATIONS.length - 1]);
  assert.equal(state.migrationCount, EXPECTED_MIGRATIONS.length);
  assert.equal(state.migrationsSha256, sha256Hex(canonicalJson(EXPECTED_MIGRATIONS)));
  assert.ok(Array.isArray(state.tables) && state.tables.length > 0);
  assert.equal(state.tables.length, state.tableCount);
  assert.ok(state.rowCount > 0 && state.byteCount > 0);
  assert.equal(state.tablesDigest, sha256Hex(canonicalJson(state.tables)));
  assert.ok(state.tables.every((table) => /^[0-9a-f]{64}$/.test(table.sha256)
    && Number.isSafeInteger(table.rows) && Number.isSafeInteger(table.bytes)));
  assert.equal(state.tables.find((table) => table.name === 'devices').rows, 2);
  assert.equal(state.tables.find((table) => table.name === 'schedules').rows, 1);
  assert.equal(state.tables.find((table) => table.name === 'approvals').rows, 1);

  assert.equal(manifest.versions.app.name, APP_PACKAGE.name);
  assert.equal(manifest.versions.app.version, APP_PACKAGE.version);
  assert.equal(manifest.versions.runtime.name, RUNTIME_PACKAGE.name);
  assert.equal(manifest.versions.runtime.version, RUNTIME_PACKAGE.version);
  assert.equal(manifest.versions.node, process.version);
  assert.equal(manifest.versions.sqlite, process.versions.sqlite ?? null);

  assert.equal(state.profileFiles.length, profilePaths.length);
  assert.equal(state.profileFilesDigest, sha256Hex(canonicalJson(state.profileFiles)));
  for (const file of state.profileFiles) {
    const absolute = join(restored.targetDir, ...file.path.split('/'));
    assert.equal(sha256Hex(readFileSync(absolute)), file.sha256, `${file.path} manifest hash is the actual restored file hash`);
    assert.equal(readFileSync(absolute).length, file.bytes);
    assert.equal(file.mode, PROFILE.find((entry) => entry.path === file.path).mode);
  }

  // Both restored device rows are physically revoked by the hardening pass.
  assert.equal(manifest.runtime.sealed, true);
  assert.equal(manifest.runtime.pendingReconciliation, true);
  assert.deepEqual(manifest.runtime.counts, { schedules: 1, devices: 2, approvals: 1, inFlightWrites: 0 });
  assert.deepEqual(manifest.runtime.collections.inFlightWrites, []);
  assert.equal(manifest.runtime.collections.schedules[0].id, 'sch1');
  assert.equal(manifest.runtime.collections.schedules[0].state, 'pending_reconciliation');
  assert.equal(manifest.runtime.collections.schedules[0].enabled, false);
  assert.equal(manifest.runtime.collections.schedules[0].nextRunAt, null);
  assert.equal(manifest.runtime.collections.approvals[0].id, 'ap1');
  assert.equal(manifest.runtime.collections.approvals[0].state, 'pending_reconciliation');
  assert.equal(manifest.runtime.collections.approvals[0].effective, false);
  assert.equal(manifest.runtime.collections.approvals[0].effectiveAt, null);
  assert.equal(manifest.runtime.collections.approvals[0].requiresReapproval, true);
  for (const record of [
    ...manifest.runtime.collections.schedules,
    ...manifest.runtime.collections.devices,
    ...manifest.runtime.collections.approvals,
  ]) {
    assert.equal(record.active, false);
    assert.equal(record.pendingReconciliation, true);
    assert.ok(['pending_reconciliation', 'revoked', 'dropped_replay'].includes(record.state));
  }
  assert.equal(manifest.runtime.collections.devices.find((device) => device.id === 'd1').state, 'revoked');
  assert.equal(manifest.runtime.collections.devices.find((device) => device.id === 'd1').trusted, false);
  assert.equal(manifest.runtime.collections.devices.find((device) => device.id === 'd2').state, 'revoked');
  assert.equal(manifest.runtime.collections.devices.find((device) => device.id === 'd2').trusted, false);
  assert.equal(manifest.runtime.collections.devices.find((device) => device.id === 'd2').enabled, false);

  // Re-derive everything from the actual restored target and verify the seal.
  const verifiedManifest = verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE });
  assert.equal(verifiedManifest.ok, true);
  assert.equal(verifiedManifest.sealDigest, manifest.seal.digest);
  assert.equal(verifiedManifest.schemaVersion, EXPECTED_SCHEMA_VERSION);
  assert.equal(verifiedManifest.migrationHead, state.migrationHead);
  assert.equal(verifiedManifest.tableCount, state.tableCount);
  assert.equal(verifiedManifest.rowCount, state.rowCount);
  assert.equal(verifiedManifest.byteCount, state.byteCount);
  assert.deepEqual(verifiedManifest.runtimeCounts, manifest.runtime.counts);
  assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);

  // -----------------------------------------------------------------------
  // 2. Actual collected manifests -> adapter -> restoreDrill: runtime is ok,
  //    blockers are exactly the two honest account_manifest_missing.
  // -----------------------------------------------------------------------
  const sourceAfter = collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: liveCanonical,
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: profilePaths,
  });
  assert.deepEqual(sourceAfter, sourceBefore, 'the live source profile is unchanged');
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
  const expectedSchema = {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: EXPECTED_MIGRATIONS,
  };
  const evaluateWithReport = (nextReport) => evaluateServiceRestoreEvidence({
    report: nextReport,
    receipts,
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: SOURCE_PROFILE_ID,
    targetProfileId: TARGET_PROFILE_ID,
    planId: 'w398-v10-r02-runtime-manifest-proof',
    expectedSchema,
    targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
  const evaluated = evaluateWithReport(report);
  const drill = evaluated.report;

  assert.equal(verifyServiceRuntimeManifest(manifest, { targetAfter, passphrase: PASSPHRASE }).ok, true);
  assert.deepEqual(evaluated.input.targetAfter.runtime, manifest.runtime.collections);
  assert.equal(evaluated.input.sourceBefore.runtime, undefined, 'no source runtime proof is fabricated');
  assert.equal(drill.checks.runtime.ok, true);
  assert.equal(drill.checks.runtime.allInactive, true);
  assert.deepEqual(drill.checks.runtime.violations, []);
  assert.deepEqual(drill.checks.runtime.counts.restored, manifest.runtime.counts);
  for (const check of ['isolation', 'backup', 'restore', 'space', 'schema', 'data', 'files', 'audit', 'exclusions', 'measured', 'runtime']) {
    assert.equal(drill.checks[check].ok, true, `restoreDrill check ${check} is ok on real evidence`);
  }
  assert.equal(drill.checks.security.ok, false);
  assert.equal(drill.verdict, 'blocked');
  assert.equal(drill.ok, false);
  assert.equal(drill.blockers.length, 2);
  assert.deepEqual(countBlockers(drill), { account_manifest_missing: 2 });
  assert.equal(drill.blockers.every((blocker) => blocker.code === 'restoreDrill/account_manifest_missing'), true);
  assert.equal(drill.diff.identical, false);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).sealDigest, manifest.seal.digest);

  // -----------------------------------------------------------------------
  // 3. Missing and unknown runtime manifests stay blocked.
  // -----------------------------------------------------------------------
  {
    const missing = structuredClone(report);
    delete missing.runtimeManifest;
    const blocked = evaluateWithReport(missing).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.deepEqual(countBlockers(blocked), { account_manifest_missing: 2, runtime_manifest_missing: 1, goal_approval_reconciliation_missing: 1 });
    assert.equal(blocked.checks.runtime.ok, false);
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/runtime_manifest_missing'));
  }
  {
    const unknown = structuredClone(report);
    unknown.runtimeManifest = { schema: 'shall.unknown.runtime-manifest', version: 99, sealed: false };
    const blocked = evaluateWithReport(unknown).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.equal(countBlockers(blocked).runtime_manifest_missing, 1);
    assert.equal(blocked.checks.runtime.ok, false);
  }
  {
    const sealedFalse = structuredClone(report);
    sealedFalse.runtimeManifest.runtime.sealed = false;
    const blocked = evaluateWithReport(sealedFalse).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.equal(countBlockers(blocked).runtime_manifest_missing, 1);
  }

  // -----------------------------------------------------------------------
  // 4. Tampered runtime manifest content without resealing: the SHA-256 seal
  //    fails, the adapter refuses to map runtime evidence, evaluator blocks.
  // -----------------------------------------------------------------------
  {
    const tampered = structuredClone(report);
    tampered.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').active = true;
    const verification = verifyServiceRuntimeManifest(tampered.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
    assert.equal(verification.ok, false);
    assert.ok(verification.problems.includes('runtime_manifest_seal_mismatch'));
    assert.equal(verification.runtime, null);
    const blocked = evaluateWithReport(tampered).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.deepEqual(countBlockers(blocked), { account_manifest_missing: 2, runtime_manifest_missing: 1, goal_approval_reconciliation_missing: 1 });
    assert.equal(blocked.checks.runtime.ok, false);
  }

  // -----------------------------------------------------------------------
  // 5. Resealed tampering: seal is valid, so evaluator checks still block.
  //    This proves mapping the manifest does not weaken restoreDrill.
  // -----------------------------------------------------------------------
  {
    const tampered = structuredClone(report);
    tampered.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').active = true;
    resealRuntimeManifest(tampered.runtimeManifest);
    assert.equal(verifyServiceRuntimeManifest(tampered.runtimeManifest, { targetAfter, passphrase: PASSPHRASE }).ok, true);
    const blocked = evaluateWithReport(tampered).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(countBlockers(blocked).runtime_active >= 1);
    assert.equal(blocked.checks.runtime.ok, false);
    assert.equal(blocked.checks.runtime.allInactive, false);
  }
  {
    const tampered = structuredClone(report);
    tampered.runtimeManifest.runtime.collections.devices.find((device) => device.id === 'd2').trusted = true;
    resealRuntimeManifest(tampered.runtimeManifest);
    const blocked = evaluateWithReport(tampered).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(countBlockers(blocked).device_trusted >= 1);
    assert.equal(blocked.checks.runtime.ok, false);
  }
  {
    // A resealed manifest whose restored-state facts disagree with the actual
    // target manifest is rejected by the adapter (runtime_manifest_missing).
    const tampered = structuredClone(report);
    tampered.runtimeManifest.restoredState.rowCount += 1;
    resealRuntimeManifest(tampered.runtimeManifest);
    const verification = verifyServiceRuntimeManifest(tampered.runtimeManifest, { targetAfter, passphrase: PASSPHRASE });
    assert.equal(verification.ok, false);
    assert.ok(verification.problems.includes('runtime_manifest_row_count_mismatch'));
    const blocked = evaluateWithReport(tampered).report;
    assert.equal(blocked.verdict, 'blocked');
    assert.equal(countBlockers(blocked).runtime_manifest_missing, 1);
    assert.equal(blocked.checks.runtime.ok, false);
  }
  {
    // Direct evaluator-input tampering (bypassing the adapter) still blocks.
    const tamperedInput = structuredClone(evaluated.input);
    tamperedInput.targetAfter.runtime.devices.find((device) => device.id === 'd2').trusted = true;
    const blocked = evaluateRestoreRehearsal(tamperedInput, { now: EVAL_NOW });
    assert.equal(blocked.verdict, 'blocked');
    assert.ok(blocked.blockers.some((blocker) => blocker.code === 'restoreDrill/device_trusted'));
  }

  // -----------------------------------------------------------------------
  // 6. On-disk tampering is detected. Recomputing the unkeyed receipt chain
  //    still leaves the manifest SHA-256 seal mismatch exposed.
  // -----------------------------------------------------------------------
  {
    const changed = JSON.parse(originalReportBytes.toString('utf8'));
    changed.runtimeManifest.runtime.collections.devices[0].active = true;
    const changedBytes = Buffer.from(JSON.stringify(changed, null, 2), 'utf8');
    const changedReceipts = JSON.parse(JSON.stringify(receipts));
    changedReceipts[1].artifacts.recoveryReport.sha256 = sha256Hex(changedBytes);
    changedReceipts[1].artifacts.recoveryReport.bytes = changedBytes.length;
    delete changedReceipts[1].receiptHash;
    changedReceipts[1].receiptHash = sha256Hex(canonicalJson(changedReceipts[1]));
    writeFileSync(reportPath, changedBytes);
    writeFileSync(receiptsPath, `${changedReceipts.map((receipt) => JSON.stringify(receipt)).join('\n')}\n`);
    assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);
    const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
    assert.equal(caught.threw, true);
    assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
    writeFileSync(reportPath, originalReportBytes);
    writeFileSync(receiptsPath, originalReceiptsBytes);
    assert.equal(verifyRestoreRuntimeManifest({ targetDir: restored.targetDir, passphrase: PASSPHRASE }).ok, true);
  }
  {
    const baselineBytes = Buffer.from(originalReportBytes);
    baselineBytes[baselineBytes.length - 1] ^= 0x01;
    writeFileSync(reportPath, baselineBytes);
    const caught = captureThrow(() => verifyRestoreAuditChain({ targetDir: restored.targetDir }));
    assert.equal(caught.threw, true);
    assert.equal(caught.code, E.AUDIT_TAMPERED);
    writeFileSync(reportPath, originalReportBytes);
    assert.equal(verifyRestoreAuditChain({ targetDir: restored.targetDir }).ok, true);
  }

  // -----------------------------------------------------------------------
  // 7. Changing the actual restored DB after emission is detected too: the
  //    manifest is re-derived from the real restored state, not trusted).
  // -----------------------------------------------------------------------
  {
    const db = new DatabaseSync(join(restored.targetDir, 'shall-control-center.db'));
    try {
      db.prepare('UPDATE devices SET name = ? WHERE id = ?').run('tampered after manifest emission', 'd2');
    } finally {
      db.close();
    }
    const caught = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: restored.targetDir }));
    assert.equal(caught.threw, true);
    assert.equal(caught.code, E.RUNTIME_MANIFEST_TAMPERED);
  }

  t.diagnostic(`runtime manifest seal ${manifest.seal.digest.slice(0, 16)}…; tables=${state.tableCount} rows=${state.rowCount} bytes=${state.byteCount}`);
  t.diagnostic(`runtime counts ${JSON.stringify(manifest.runtime.counts)}; restoreDrill verdict ${drill.verdict} (${drill.blockers.length} blockers: ${JSON.stringify(countBlockers(drill))})`);
});

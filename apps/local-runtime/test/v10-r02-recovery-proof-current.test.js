// V10 R02 — independent current-candidate recovery-proof verification.
//
// Task R02-RECOVERY-PROOF, worker w670, on candidate
// 11f90ecbcee6b10e9b398b0608d044b86f965766 (swarm/r02-recovery-proof).
//
// Independent, targeted, keychain-free, local-only. Synthetic temp SQLite
// stores / temp profiles only. No Keychain/SecureStore/credentials module,
// real account/device, network, deployment or full suite is used.
//
// Claims verified against the public service / adapter helpers:
//   1. Authenticated encrypted archive: correct passphrase only; wrong key,
//      tampered last byte and truncation fail closed with no target; the
//      archive carries no SQLite header / profile / DB / passphrase plaintext.
//   2. W581-F2 metadata-integrity boundary: single-field report/receipt tamper,
//      manifest content tamper, and a restored-DB change are caught; a FULLY
//      CONSISTENT rewrite of DB + runtime-manifest facts + unkeyed SHA-256
//      seals + report bytes + receipt hash chain still passes the UNKEYED
//      consistency checks but is REFUSED by the additive keyed authenticity
//      only when the backup passphrase is supplied. Without the passphrase the
//      evidence is explicitly unverified (`key-required`), never authenticated.
//   3. W581-F4 legacy/missing-account + genuine-account outcomes and scope
//      gating: account-free archive restores but restoreDrill is blocked with
//      exactly 2 account_manifest_missing blockers; a genuine product-db
//      ledger gives pass / 0 blockers; revoked and wrong-scope restores are
//      refused with no target; a restored DB still enforces cross-user /
//      cross-workspace authorization via real product helpers.
//   4. Interrupted migration rolls the whole target back and a clean retry
//      succeeds; restored outbox / durable-job rows are sealed non-dispatchable
//      and non-replayable; a second restore into the same target and a replay
//      of a consumed single-use preview digest are refused.
//
// This is evidence for the recovery-proof workstream only. It is NOT R02/C4
// qualification, acceptance or a release GO.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { migrate, openStore } from '../../../packages/shall-store/src/index.js';
import { OUTBOX_SCHEMA_SQL } from '../../../packages/shall-product/src/offlineOutbox.js';
import {
  ensureAccountSecurityState,
  grantAccountConsent,
  revokeAccount,
} from '../../../packages/shall-product/src/accountSecurity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { PrincipalAuthorizationService } from '../../../packages/shall-product/src/principalAuthorization.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_REPORT_PATH,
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
} from '../src/restoreEvidenceAdapter.js';
import {
  V7_RESTORE_ERROR_CODES as R,
  createV7RestoreCoordinator,
} from '../src/v7RestoreWiring.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w670-recovery-proof-passphrase-0001';
const WRONG_PASSPHRASE = 'synthetic-w670-wrong-recovery-passphrase-0002';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const T_REVOKE = '2026-12-23T00:20:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');

const ACCOUNT_ID = 'acc_w670';
const PROJECT_NAME = 'W670_RECOVERY_SENTINEL_PROJECT_NAME';
const BRAND_SENTINEL = 'W670_SYNTHETIC_BRAND_SENTINEL';
const PROFILE_SENTINEL = 'W670_SYNTHETIC_PROFILE_SENTINEL_ATTACHMENT';
const OUTBOX_PENDING = 'w670_pending';
const OUTBOX_INFLIGHT = 'w670_inflight';
const PROMPT_RUN = 'run_w670_queued';
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';

const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});

const PROFILE = Object.freeze([
  { path: 'brand.json', bytes: Buffer.from(`{"name":"${BRAND_SENTINEL}"}`), mode: 0o640 },
  { path: 'attachments/note.txt', bytes: Buffer.from(`${PROFILE_SENTINEL}\n`), mode: 0o600 },
]);

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

function expectedSchema() {
  return {
    version: EXPECTED_SCHEMA_VERSION,
    supportedBackupVersions: [EXPECTED_SCHEMA_VERSION],
    migrations: MIGRATIONS.slice(),
  };
}

function writeProfileFile(root, relativePath, bytes, mode) {
  const absolute = join(root, relativePath);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  writeFileSync(absolute, bytes, { mode });
  chmodSync(absolute, mode);
}

function treeFingerprint(root) {
  const out = [];
  const walk = (absolute, relative) => {
    for (const name of [...readdirSync(absolute)].sort()) {
      const childAbs = join(absolute, name);
      const childRel = relative ? `${relative}/${name}` : name;
      const stat = lstatSync(childAbs);
      if (stat.isDirectory()) {
        out.push({ path: childRel, type: 'dir' });
        walk(childAbs, childRel);
      } else {
        out.push({
          path: childRel, type: 'file', size: stat.size,
          sha256: sha256Hex(readFileSync(childAbs)), mode: stat.mode & 0o777,
        });
      }
    }
  };
  walk(root, '');
  return out;
}

function captureError(fn) {
  try { fn(); } catch (error) { return error; }
  return null;
}

function expectCode(fn, code, label) {
  const error = captureError(fn);
  assert.ok(error, `${label}: expected a thrown error`);
  assert.equal(error.code, code, `${label}: ${error.message}`);
  return error;
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8'));
}

function readReceipts(targetDir) {
  return readFileSync(join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

// A faithful local copy of the service's deterministic database summary
// (isolatedRestoreService.databaseSummary is not exported). Used ONLY to make
// a fully consistent rewrite for the W581-F2 boundary demonstration.
function databaseSummaryFromDb(db) {
  const tables = [];
  let rowCount = 0;
  let byteCount = 0;
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  for (const name of names) {
    if (name === 'schema_migrations') continue;
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all();
    const rowJson = rows.map((row) => JSON.stringify({ ...row })).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    let bytes = 0;
    const hash = createHash('sha256');
    for (const json of rowJson) {
      const buffer = Buffer.from(json, 'utf8');
      bytes += buffer.length;
      hash.update(buffer);
      hash.update('\n');
    }
    tables.push({ name, rows: rowJson.length, bytes, sha256: hash.digest('hex') });
    rowCount += rowJson.length;
    byteCount += bytes;
  }
  tables.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return {
    tableCount: tables.length,
    rowCount,
    byteCount,
    digest: sha256Hex(canonicalJson(tables.map(({ name, rows, bytes, sha256 }) => ({ name, rows, bytes, sha256 })))),
    tables,
  };
}

function resealManifest(manifest) {
  const { seal: oldSeal, ...unsigned } = manifest;
  manifest.seal = { ...oldSeal, digest: sha256Hex(canonicalJson(unsigned)) };
  return manifest;
}

// Rewrite the recovery report and re-link its receipt artifact + receipt hash,
// i.e. keep the (unkeyed) audit chain internally consistent. Used to show the
// W581-F2 boundary: the chain alone is a consistency check, not a signature.
function mutateReportAndRepack(targetDir, mutateReport) {
  const reportPath = join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsPath = join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  mutateReport(report);
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2), 'utf8');
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2, 'fixture expects the two-epoch receipt chain');
  receipts[1].artifacts.recoveryReport.sha256 = sha256Hex(reportBytes);
  receipts[1].artifacts.recoveryReport.bytes = reportBytes.length;
  const { receiptHash: oldReceiptHash, ...unsigned } = receipts[1];
  void oldReceiptHash;
  receipts[1].receiptHash = sha256Hex(canonicalJson(unsigned));
  writeFileSync(reportPath, reportBytes);
  writeFileSync(receiptsPath, `${receipts.map((row) => JSON.stringify(row)).join('\n')}\n`);
  return report;
}

function createFixture(t, { ledger = false, twoTenants = false, effects = false, label = 'base' } = {}) {
  const root = mkdtempSync(join(tmpdir(), `shall-w670-recovery-proof-${label}-`));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live-data');
  const outDir = join(root, 'archives');
  mkdirSync(live, { mode: 0o700 });
  mkdirSync(outDir, { mode: 0o700 });
  for (const file of PROFILE) writeProfileFile(live, file.path, file.bytes, file.mode);

  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const ran = migrate(db);
  assert.equal(ran.length, EXPECTED_SCHEMA_VERSION,
    `fixture migrates the current schema from zero (got ${ran.length}/${EXPECTED_SCHEMA_VERSION})`);
  if (effects) db.exec(OUTBOX_SCHEMA_SQL);

  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)')
      .run('t_w670_a', 'w670-a', 'Synthetic W670 Tenant A');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run('o_w670_a', 't_w670_a', 'Synthetic W670 Org A');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run('w_w670_a', 'o_w670_a', 'Synthetic W670 Workspace A');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u_w670_a', 't_w670_a', 'owner-a@w670.invalid', 'Synthetic W670 Owner A', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)')
      .run('o_w670_a', 'u_w670_a', 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p_w670_a', 'w_w670_a', PROJECT_NAME, 'existing', 'active');

    if (twoTenants) {
      db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)')
        .run('t_w670_b', 'w670-b', 'Synthetic W670 Tenant B');
      db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
        .run('o_w670_b', 't_w670_b', 'Synthetic W670 Org B');
      db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
        .run('w_w670_b', 'o_w670_b', 'Synthetic W670 Workspace B');
      db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
        .run('u_w670_b', 't_w670_b', 'owner-b@w670.invalid', 'Synthetic W670 Owner B', 'org_owner', 'active');
      db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)')
        .run('o_w670_b', 'u_w670_b', 'org_owner');
      db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
        .run('p_w670_b', 'w_w670_b', 'W670_TENANT_B_PROJECT', 'existing', 'active');
    }

    if (effects) {
      const insertOutbox = db.prepare(`INSERT INTO shall_offline_outbox
        (command_id,kind,scope_type,scope_id,fingerprint,payload_json,payload_sha256,state,attempts,max_attempts,
         next_attempt_at,lease_token,lease_expires_at,needs_reconcile,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      insertOutbox.run(
        OUTBOX_PENDING, 'prompt.create', 'project', 'p_w670_a', 'fp_w670_pending',
        '{"text":"synthetic pending outbox row"}', sha256Hex('synthetic pending outbox row'),
        'pending', 0, 5, AT, null, null, 0, AT, AT,
      );
      insertOutbox.run(
        OUTBOX_INFLIGHT, 'prompt.create', 'project', 'p_w670_a', 'fp_w670_inflight',
        '{"text":"synthetic inflight outbox row"}', sha256Hex('synthetic inflight outbox row'),
        'inflight', 1, 5, BACKUP_ISO, 'w670-synthetic-lease-token', BACKUP_ISO, 0, AT, AT,
      );
      db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, status, lease_owner, lease_expires_at, heartbeat_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(
        PROMPT_RUN, 'p_w670_a', 'Synthetic queued prompt run for recovery proof', 'running',
        'w670-synthetic-worker', BACKUP_ISO, AT, AT, AT,
      );
    }

    if (ledger) {
      db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(ACCOUNT_ID, 'u_w670_a', 'active', AT, AT);
      ensureAccountSecurityState(db, { accountId: ACCOUNT_ID, at: AT });
      grantAccountConsent(db, { accountId: ACCOUNT_ID, actor: 'owner:u_w670_a', at: T_GRANT });
    }
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();

  return { root, live, outDir, dbPath, label };
}

function createArchive(fixture) {
  return createFullDatabaseBackup({
    dbPath: fixture.dbPath,
    dataDir: fixture.live,
    outDir: fixture.outDir,
    passphrase: PASSPHRASE,
    security: SECURITY,
    now: new Date(BACKUP_ISO),
  });
}

function restoreArchive(fixture, archivePath, targetDir, extra = {}) {
  return restoreFullDatabaseBackup({
    archivePath,
    passphrase: PASSPHRASE,
    targetDir,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
    ...extra,
  });
}

function collectSourceManifest(fixture, verified, profileId) {
  return collectRestoreDrillManifest({
    profileId,
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
}

function collectTargetManifest(restored, verified, profileId) {
  return collectRestoreDrillManifest({
    profileId,
    profilePath: restored.targetDir,
    dbPath: join(restored.targetDir, verified.meta.db.targetName),
    rootDir: restored.targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
}

function evaluateRestoredDrill({ fixture, verified, restored, sourceBefore, planId }) {
  const { report, receipts } = { report: readReport(restored.targetDir), receipts: readReceipts(restored.targetDir) };
  const sourceAfter = collectSourceManifest(fixture, verified, 'w670-source');
  const targetAfter = collectTargetManifest(restored, verified, 'w670-target');
  const targetBefore = {
    profile: { profileId: 'w670-target', path: restored.targetDir },
    isolated: true,
    files: [],
    data: { tables: [] },
  };
  return evaluateServiceRestoreEvidence({
    report,
    receipts,
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: 'w670-source',
    targetProfileId: 'w670-target',
    planId,
    expectedSchema: expectedSchema(),
    targetDir: restored.targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
}

// ---------------------------------------------------------------------------
// 1. Authenticated encrypted restore + wrong key/tamper + no plaintext at rest
// ---------------------------------------------------------------------------

test('R02-RECOVERY-PROOF 1/4 — authenticated encrypted restore: correct passphrase only; wrong key, tampered and truncated archives refuse with no target; archive carries no plaintext', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'auth' });
  const liveBefore = treeFingerprint(fixture.live);
  const archive = createArchive(fixture);
  assert.equal(archive.ok, true);
  const archivePath = archive.archivePath;
  const archiveBytes = readFileSync(archivePath);

  // Encrypted envelope, no plaintext at rest.
  assert.equal(archiveBytes.subarray(0, 9).toString('ascii'), 'SHALLENC1');
  assert.equal(archiveBytes.includes(Buffer.from('SQLite format 3\u0000', 'latin1')), false,
    'raw SQLite database header must not be present in the archive');
  for (const sentinel of [PROJECT_NAME, BRAND_SENTINEL, PROFILE_SENTINEL, PASSPHRASE]) {
    assert.equal(archiveBytes.includes(Buffer.from(sentinel, 'utf8')), false,
      `archive bytes must not contain plaintext: ${sentinel}`);
  }
  const outFiles = readdirSync(fixture.outDir);
  assert.deepEqual(outFiles, [archivePath.split('/').pop()], 'only the encrypted archive is written to outDir');
  assert.equal(outFiles.some((name) => /\.(?:db|sqlite3?|snapshot)(?:\.|$)/i.test(name)), false,
    'no plaintext snapshot/database is left in outDir');

  // Wrong passphrase: verify and restore both refuse, no target is created.
  const wrongVerify = expectCode(
    () => verifyFullDatabaseBackup({ archivePath, passphrase: WRONG_PASSPHRASE }),
    'ERR_BACKUP_AUTH_FAILED', 'verify with wrong passphrase',
  );
  assert.equal(wrongVerify.message.includes(PASSPHRASE), false);
  assert.equal(wrongVerify.message.includes(WRONG_PASSPHRASE), false);
  const wrongTarget = join(fixture.root, 'wrong-passphrase-target');
  expectCode(() => restoreArchive(fixture, archivePath, wrongTarget, { passphrase: WRONG_PASSPHRASE }),
    'ERR_BACKUP_AUTH_FAILED', 'restore with wrong passphrase');
  assert.equal(existsSync(wrongTarget), false, 'wrong passphrase must leave no target directory');

  // Tampered last byte: AES-256-GCM authentication must fail closed.
  const tamperedPath = join(fixture.root, 'tampered.shallenc');
  const tampered = Buffer.from(archiveBytes);
  tampered[tampered.length - 1] ^= 0xff;
  writeFileSync(tamperedPath, tampered);
  expectCode(() => verifyFullDatabaseBackup({ archivePath: tamperedPath, passphrase: PASSPHRASE }),
    'ERR_BACKUP_AUTH_FAILED', 'verify tampered archive');
  const tamperedTarget = join(fixture.root, 'tampered-target');
  expectCode(() => restoreArchive(fixture, tamperedPath, tamperedTarget),
    'ERR_BACKUP_AUTH_FAILED', 'restore tampered archive');
  assert.equal(existsSync(tamperedTarget), false, 'tampered archive must leave no target directory');

  // Truncated archive: typed backup refusal, no target.
  const truncatedPath = join(fixture.root, 'truncated.shallenc');
  writeFileSync(truncatedPath, archiveBytes.subarray(0, Math.max(48, Math.floor(archiveBytes.length / 2))));
  const truncatedVerify = captureError(() => verifyFullDatabaseBackup({ archivePath: truncatedPath, passphrase: PASSPHRASE }));
  assert.ok(truncatedVerify && typeof truncatedVerify.code === 'string' && truncatedVerify.code.startsWith('ERR_BACKUP_'),
    `truncated verify must fail with an ERR_BACKUP_* code, got ${truncatedVerify?.code ?? 'no error'}`);
  const truncatedTarget = join(fixture.root, 'truncated-target');
  const truncatedRestore = captureError(() => restoreArchive(fixture, truncatedPath, truncatedTarget));
  assert.ok(truncatedRestore && typeof truncatedRestore.code === 'string' && truncatedRestore.code.startsWith('ERR_BACKUP_'),
    `truncated restore must fail with an ERR_BACKUP_* code, got ${truncatedRestore?.code ?? 'no error'}`);
  assert.equal(existsSync(truncatedTarget), false, 'truncated archive must leave no target directory');

  // Correct passphrase: full authenticated verify + restore.
  const verified = verifyFullDatabaseBackup({ archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.schema.version, EXPECTED_SCHEMA_VERSION);
  const targetDir = join(fixture.root, 'restored-target');
  const restored = restoreArchive(fixture, archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.dataLoss.unintendedRows, 0);
  assert.equal(restored.dataLoss.unintendedBytes, 0);
  assert.equal(restored.dataLoss.status, 'measured');
  assert.equal(restored.recoveryTime.status, 'measured');
  assert.ok(Number.isFinite(restored.recoveryTime.elapsedMs) && restored.recoveryTime.elapsedMs >= 0);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  expectCode(() => verifyRestoreAccountEvidence({ targetDir }), E.ACCOUNT_EVIDENCE_TAMPERED,
    'account-free archive must carry no account evidence (expected closed failure)');

  // Restored content is exact; the live source dir and archive bytes are untouched.
  const restoredDb = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    const project = restoredDb.prepare('SELECT name FROM projects WHERE id = ?').get('p_w670_a');
    assert.equal(project.name, PROJECT_NAME);
    assert.equal(restoredDb.prepare('PRAGMA integrity_check').all()[0].integrity_check, 'ok');
  } finally { restoredDb.close(); }
  assert.deepEqual(readFileSync(join(targetDir, 'brand.json')), PROFILE[0].bytes);
  assert.deepEqual(readFileSync(join(targetDir, 'attachments', 'note.txt')), PROFILE[1].bytes);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'failed attempts and the successful restore leave live data untouched');
  assert.deepEqual(readFileSync(archivePath), archiveBytes, 'the archive is not modified by verify/restore attempts');

  // Passphrase never appears in the emitted report/receipts.
  const auditText = readFileSync(join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8')
    + readFileSync(join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8');
  assert.equal(auditText.includes(PASSPHRASE), false, 'passphrase must not be written into restore evidence');
  t.diagnostic(`R02 proof 1: wrong-key/tampered/truncated refused with 0 targets; archive plaintext sentinels=0; restore ok; unintended loss=0; measured service recovery ${restored.recoveryTime.elapsedMs}ms; intentional excluded rows=${restored.dataLoss.intentionalRows} bytes=${restored.dataLoss.intentionalBytes}`);
});

// ---------------------------------------------------------------------------
// 2. W581-F2 metadata integrity boundary
// ---------------------------------------------------------------------------

test('R02-RECOVERY-PROOF 2/4 — W581-F2 boundary: unkeyed consistency tamper is caught; a fully consistent SHA-256 rewrite is refused by the keyed HMAC when the backup passphrase is supplied', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { ledger: true, label: 'f2' });
  const archive = createArchive(fixture);
  const verifiedBackup = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'restored-target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);

  let counter = 0;
  const copyTarget = () => {
    counter += 1;
    const copy = join(fixture.root, `f2-copy-${counter}`);
    cpSync(targetDir, copy, { recursive: true });
    return copy;
  };
  const reportField = ISOLATED_RESTORE_REPORT_PATH.split('/');

  // (a) Raw report claim tamper (unpacked report bytes) -> audit chain refuses.
  {
    const dir = copyTarget();
    const reportPath = join(dir, ...reportField);
    const report = JSON.parse(readFileSync(reportPath, 'utf8'));
    report.dataComparison.dataLoss.unintendedRows = 7;
    writeFileSync(reportPath, JSON.stringify(report, null, 2));
    const err = expectCode(() => verifyRestoreAuditChain({ targetDir: dir }), E.AUDIT_TAMPERED,
      'raw report tamper must break the audit chain');
    assert.equal(err.code, E.AUDIT_TAMPERED);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir }), E.AUDIT_TAMPERED,
      'runtime manifest verification must re-run the audit chain');
  }

  // (b) Receipt tamper (not re-hashed) -> audit chain refuses.
  {
    const dir = copyTarget();
    const receiptsPath = join(dir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
    const rows = readFileSync(receiptsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    rows[1].dataLoss.rows += 1;
    writeFileSync(receiptsPath, `${rows.map((row) => JSON.stringify(row)).join('\n')}\n`);
    expectCode(() => verifyRestoreAuditChain({ targetDir: dir }), E.AUDIT_TAMPERED,
      'tampered receipt without re-hash must break the audit chain');
  }

  // (c) Manifest content tamper after re-linking report+receipt (no reseal) -> manifest digest mismatch.
  {
    const dir = copyTarget();
    mutateReportAndRepack(dir, (report) => {
      report.runtimeManifest.restoredState.rowCount += 1;
    });
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true,
      'unkeyed chain is consistent again after recomputing the report/receipt hashes');
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir }), E.RUNTIME_MANIFEST_TAMPERED,
      'stale manifest seal must still be refused');
  }

  // (d) Manifest content tamper WITH a recomputed unkeyed seal but DB facts unchanged -> re-derivation refuses.
  {
    const dir = copyTarget();
    mutateReportAndRepack(dir, (report) => {
      report.runtimeManifest.restoredState.rowCount += 1;
      resealManifest(report.runtimeManifest);
      report.runtimeSnapshot.sealDigest = report.runtimeManifest.seal.digest;
    });
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir }), E.RUNTIME_MANIFEST_TAMPERED,
      'a recomputed seal over facts that disagree with the actual DB must be refused');
  }

  // (e) Restored DB changed with no report change -> re-derivation refuses.
  {
    const dir = copyTarget();
    const db = new DatabaseSync(join(dir, 'shall-control-center.db'));
    try {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run('W670_TAMPERED_DATABASE_ONLY', 'p_w670_a');
    } finally { db.close(); }
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir }), E.RUNTIME_MANIFEST_TAMPERED,
      'post-seal DB change without re-sealing must be refused');
  }

  // (f) FULLY CONSISTENT REWRITE: DB value + manifest facts + seal + report bytes +
  //     receipt hash chain are all recomputed. The UNKEYED consistency
  //     verifiers accept it; the additive keyed HMAC refuses it when the
  //     backup passphrase is supplied (and without a passphrase it is
  //     explicitly unverified: key-required).
  {
    const dir = copyTarget();
    const dbPath = join(dir, 'shall-control-center.db');
    const original = readReport(dir).runtimeManifest.restoredState.tables
      .find((table) => table.name === 'projects');
    assert.ok(original, 'projects table exists in the restored manifest');
    // Change the project name to another same-byte-length ASCII value so the
    // credential-scan character counts stay identical; the manifest is then
    // re-derived from the actual DB, not merely edited.
    const replacement = ('W670_CONSISTENT_REWRITE_SENTINEL_' + 'X'.repeat(64)).slice(0, PROJECT_NAME.length);
    assert.equal(replacement.length, PROJECT_NAME.length);
    assert.notEqual(replacement, PROJECT_NAME);
    const db = new DatabaseSync(dbPath);
    let summary;
    try {
      db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(replacement, 'p_w670_a');
      summary = databaseSummaryFromDb(db);
    } finally { db.close(); }

    const rewrittenReport = mutateReportAndRepack(dir, (report) => {
      const state = report.runtimeManifest.restoredState;
      state.tableCount = summary.tableCount;
      state.rowCount = summary.rowCount;
      state.byteCount = summary.byteCount;
      state.tablesDigest = summary.digest;
      state.tables = summary.tables;
      resealManifest(report.runtimeManifest);
      report.runtimeSnapshot.sealDigest = report.runtimeManifest.seal.digest;
    });

    // W676-F4 mirror: with the keyed authenticity claim the tip receipt's
    // runtime.manifestSealDigest is now explicitly bound to the recovery
    // report. Rewriting the report but leaving the mirror stale is rejected as
    // AUTHENTICITY_TAMPERED; update it (and re-hash the receipt) so the
    // rewrite is fully consistent including that mirror before demonstrating
    // that the HMAC still refuses it.
    assert.notEqual(readReceipts(dir)[1].runtime.manifestSealDigest, rewrittenReport.runtimeManifest.seal.digest);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir }), E.AUTHENTICITY_TAMPERED,
      'the keyed authenticity claim binds the receipt runtime.manifestSealDigest mirror to the report');
    {
      const receiptsPath = join(dir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
      const receipts = readReceipts(dir);
      receipts[1].runtime.manifestSealDigest = rewrittenReport.runtimeManifest.seal.digest;
      const { receiptHash: oldMirrorReceiptHash, ...unsignedMirror } = receipts[1];
      void oldMirrorReceiptHash;
      receipts[1].receiptHash = sha256Hex(canonicalJson(unsignedMirror));
      writeFileSync(receiptsPath, `${receipts.map((row) => JSON.stringify(row)).join('\n')}\n`);
    }
    assert.equal(readReceipts(dir)[1].runtime.manifestSealDigest, rewrittenReport.runtimeManifest.seal.digest);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true,
      'audit chain verifies after updating the receipt manifestSealDigest mirror and re-hashing');

    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true,
      'consistent unkeyed chain verifies after rewrite');
    const afterRewrite = verifyRestoreRuntimeManifest({ targetDir: dir });
    assert.equal(afterRewrite.ok, false,
      'unauthenticated metadata is never an accepting result (W686-F2-F1)');
    assert.equal(afterRewrite.consistencyOk, true,
      'the unkeyed SHA-256 consistency checks still see the fully consistent rewrite as internally consistent');
    assert.equal(afterRewrite.authenticated, false);
    assert.equal(afterRewrite.authenticity.status, 'key-required');
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED,
      'the keyed HMAC authenticity tag refuses the fully consistent rewrite when the backup passphrase is supplied');
    const afterRewriteAccount = verifyRestoreAccountEvidence({ targetDir: dir });
    assert.equal(afterRewriteAccount.ok, false,
      'unauthenticated account evidence is never an accepting result');
    assert.equal(afterRewriteAccount.consistencyOk, true,
      'the unkeyed account-evidence consistency check is unchanged without a passphrase');
    expectCode(() => verifyRestoreAccountEvidence({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED,
      'the keyed HMAC also refuses account evidence alongside the rewritten report');

    const evidence = JSON.parse(readFileSync(
      join(dir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8',
    )).runtimeManifest.restoredState.tables.find((table) => table.name === 'projects');
    const rewrittenDb = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(rewrittenDb.prepare('SELECT name FROM projects WHERE id = ?').get('p_w670_a').name, replacement);
      assert.equal(evidence.sha256, summary.tables.find((table) => table.name === 'projects').sha256);
    } finally { rewrittenDb.close(); }
  }

  // Sanity: the clean original still verifies and the untouched fixture's
  // restoreDrill evidence is still internally consistent for the genuine ledger.
  const sourceBefore = collectSourceManifest(fixture, verifiedBackup, 'w670-source');
  const evaluation = evaluateRestoredDrill({
    fixture, verified: verifiedBackup, restored, sourceBefore, planId: 'w670-f2-boundary',
  });
  assert.equal(evaluation.report.verdict, 'pass');
  assert.equal(evaluation.report.blockers.length, 0);

  // (g) REPORT-ONLY claim rewrite (W676-F2): dataComparison.dataLoss lives
  //     outside the sealed runtime manifest and is not re-derived from the DB.
  //     Re-link the report hash + receipt hash and the evaluator accepts the
  //     false loss claim with NO DB change. This mutates the original target
  //     path in place (after all copy-based cases) so the evaluator's sealed
  //     target profile path still matches the directory being evaluated.
  {
    const dir = targetDir;
    const reportAfter = mutateReportAndRepack(dir, (report) => {
      const loss = report.dataComparison.dataLoss;
      loss.rows = loss.intentionalRows + 7;
      loss.unintendedRows = 7;
    });
    const tamperedLoss = reportAfter.dataComparison.dataLoss;
    assert.equal(tamperedLoss.unintendedRows, 7);
    assert.equal(tamperedLoss.rows, tamperedLoss.intentionalRows + 7);
    assert.equal(tamperedLoss.intentionalRows + tamperedLoss.unintendedRows, tamperedLoss.rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    const consistencyAfterLie = verifyRestoreRuntimeManifest({ targetDir: dir });
    assert.equal(consistencyAfterLie.ok, false,
      'unauthenticated metadata is never an accepting result (W686-F2-F1)');
    assert.equal(consistencyAfterLie.consistencyOk, true,
      'the unkeyed runtime-manifest consistency verifier still does not re-derive report-only dataLoss fields');
    assert.equal(consistencyAfterLie.authenticated, false);
    assert.equal(consistencyAfterLie.authenticity.status, 'key-required');
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED,
      'the keyed HMAC rejects a re-linked report-only dataLoss rewrite with no DB change');
    const reportOnlyEvaluation = evaluateRestoredDrill({
      fixture,
      verified: verifiedBackup,
      restored,
      sourceBefore,
      planId: 'w670-f2-report-only-loss-tamper',
    });
    assert.equal(reportOnlyEvaluation.report.verdict, 'blocked');
    assert.ok(reportOnlyEvaluation.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'),
      'the evaluator blocks the keyed report-only rewrite instead of passing it');

    // The DB is untouched: the report-only loss claim is not backed by any
    // actual source-vs-target difference in the restored DB.
    const untouchedDb = new DatabaseSync(join(dir, 'shall-control-center.db'), { readOnly: true });
    try {
      assert.equal(untouchedDb.prepare('SELECT name FROM projects WHERE id = ?').get('p_w670_a').name, PROJECT_NAME);
    } finally { untouchedDb.close(); }
  }

  t.diagnostic('R02 proof 2: unlinked report/receipt tamper=AUDIT_TAMPERED; stale seal/facts/DB tamper=RUNTIME_MANIFEST_TAMPERED; fully consistent DB+seal+chain rewrite passes UNKEYED consistency but is refused by keyed HMAC (ERR_RESTORE_AUTHENTICITY_FAILED) and blocks without a passphrase; report-only dataLoss rewrite is rejected/blocked (W581-F2 keyed advance; independent audit still required)');
});

// ---------------------------------------------------------------------------
// 3. Legacy/missing account rejection, genuine ledger pass, revocation/scope
//    denial and cross-user / cross-workspace denial on the restored DB
// ---------------------------------------------------------------------------

test('R02-RECOVERY-PROOF 3/4 — legacy account-free archive stays blocked exactly 2 account_manifest_missing; genuine ledger passes 0 blockers; revoked/wrong-scope refused; restored DB denies cross-user/workspace access', {
  timeout: 300_000,
}, async (t) => {
  // (a) Account-free current-schema archive: restore succeeds, evaluation is
  //     blocked with exactly 2 account_manifest_missing blockers (no inference).
  {
    const fixture = createFixture(t, { label: 'legacy' });
    const archive = createArchive(fixture);
    const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
    const sourceBefore = collectSourceManifest(fixture, verified, 'w670-source');
    const targetDir = join(fixture.root, 'legacy-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);
    assert.equal(restored.complete, true);
    assert.equal(restored.accountEvidence, null, 'no account evidence may be fabricated for an account-free archive');
    assert.equal(readReport(targetDir).accountEvidence, null);
    const targetDb = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
    try {
      assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM shall_account_security_state').get().n, 0);
    } finally { targetDb.close(); }
    const evaluation = evaluateRestoredDrill({
      fixture, verified, restored, sourceBefore, planId: 'w670-legacy-account-free',
    });
    const drill = evaluation.report;
    assert.equal(drill.verdict, 'blocked');
    assert.equal(drill.ok, false);
    assert.equal(drill.blockers.length, 2, `expected exactly two blockers, got ${JSON.stringify(drill.blockers)}`);
    assert.deepEqual(countBlockers(drill), { account_manifest_missing: 2 });
    assert.deepEqual(
      drill.blockers.map((blocker) => String(blocker.code).replace(/^restoreDrill\//, ''))
        .sort(),
      ['account_manifest_missing', 'account_manifest_missing'],
    );
    assert.equal(drill.checks.security.ok, false);
    assert.equal(drill.checks.runtime.ok, true);
    assert.equal(drill.checks.data.ok, true);
    t.diagnostic(`R02 proof 3a: account-free archive -> verdict=${drill.verdict}, blockers=${JSON.stringify(countBlockers(drill))}`);
  }

  // (b) Genuine product-db account ledger: restore + evaluation pass 0 blockers.
  {
    const fixture = createFixture(t, { ledger: true, label: 'genuine' });
    const archive = createArchive(fixture);
    const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
    const sourceBefore = collectSourceManifest(fixture, verified, 'w670-source');
    const targetDir = join(fixture.root, 'genuine-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);
    assert.equal(restored.complete, true);
    assert.equal(restored.accountEvidence.accountId, ACCOUNT_ID);
    assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);
    const evaluation = evaluateRestoredDrill({
      fixture, verified, restored, sourceBefore, planId: 'w670-genuine-account-ledger',
    });
    const drill = evaluation.report;
    assert.equal(drill.verdict, 'pass');
    assert.equal(drill.ok, true);
    assert.equal(drill.blockers.length, 0);
    assert.deepEqual(countBlockers(drill), {});
    assert.equal(drill.checks.security.ok, true);
    assert.equal(drill.checks.security.accountId, ACCOUNT_ID);
    t.diagnostic(`R02 proof 3b: genuine ledger -> verdict=${drill.verdict}, blockers=${drill.blockers.length}, accountId=${drill.checks.security.accountId}`);
  }

  // (c) Post-backup revocation: the live source is revoked before restore -> refuse, no target.
  {
    const fixture = createFixture(t, { ledger: true, label: 'revoked' });
    const archive = createArchive(fixture);
    const db = new DatabaseSync(fixture.dbPath);
    try {
      revokeAccount(db, { accountId: ACCOUNT_ID, actor: 'owner:u_w670_a', at: T_REVOKE });
    } finally { db.close(); }
    const targetDir = join(fixture.root, 'revoked-target');
    expectCode(() => restoreArchive(fixture, archive.archivePath, targetDir),
      E.ACCOUNT_SECURITY_REVOKED, 'revoked account restore');
    assert.equal(existsSync(targetDir), false, 'revoked account restore must leave no target');
    t.diagnostic('R02 proof 3c: post-backup revoked account refused ERR_RESTORE_ACCOUNT_SECURITY_REVOKED, target absent');
  }

  // (d) Wrong account scope: an archive with one account scope cannot be restored
  //     under a different requested accountId.
  {
    const fixture = createFixture(t, { ledger: true, label: 'scope' });
    const archive = createArchive(fixture);
    const targetDir = join(fixture.root, 'wrong-scope-target');
    expectCode(() => restoreArchive(fixture, archive.archivePath, targetDir, { accountId: 'acc_w670_other' }),
      E.ACCOUNT_SECURITY_SCOPE_MISMATCH, 'wrong account scope restore');
    assert.equal(existsSync(targetDir), false, 'wrong-scope restore must leave no target');
    t.diagnostic('R02 proof 3d: wrong account scope refused ERR_RESTORE_ACCOUNT_SECURITY_SCOPE_MISMATCH, target absent');
  }

  // (e) On the RESTORED DB: real product authorization still denies cross-user
  //     and cross-workspace access. After restore the excluded account/session
  //     tables are empty, so fresh local accounts/sessions are created in the
  //     restored copy through the real AccountMigrationService, then real
  //     PrincipalAuthorizationService checks run on the restored store.
  {
    const fixture = createFixture(t, { twoTenants: true, label: 'authz' });
    const archive = createArchive(fixture);
    const targetDir = join(fixture.root, 'authz-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);
    assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
    assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

    const targetDbPath = join(targetDir, 'shall-control-center.db');
    const db = new DatabaseSync(targetDbPath);
    try {
      const clock = () => new Date(EVAL_NOW);
      const accounts = new AccountMigrationService(db, { now: clock });
      const accountA = accounts.ensureAccountForUser('u_w670_a');
      const accountB = accounts.ensureAccountForUser('u_w670_b');
      assert.ok(accountA?.id && accountB?.id && accountA.id !== accountB.id);
      const authz = new PrincipalAuthorizationService(db, { accountMigration: accounts, now: clock });
      const contextFor = (account) => {
        const created = accounts.createSession({ accountId: account.id });
        return authz.authenticateRequest({ headers: { authorization: `Bearer ${created.token}` } });
      };
      const ctxA = contextFor(accountA);
      const ctxB = contextFor(accountB);

      // Own scope allowed.
      assert.equal(authz.check(ctxA, { type: 'workspace', id: 'w_w670_a', action: 'read' }).allowed, true);
      assert.equal(authz.check(ctxA, { type: 'project', id: 'p_w670_a', action: 'read' }).allowed, true);
      assert.equal(authz.check(ctxB, { type: 'workspace', id: 'w_w670_b', action: 'read' }).allowed, true);
      assert.equal(authz.check(ctxB, { type: 'project', id: 'p_w670_b', action: 'read' }).allowed, true);

      // Cross-user / cross-workspace guesses are masked as not found.
      for (const [ctx, type, id, label] of [
        [ctxA, 'workspace', 'w_w670_b', 'user A -> workspace B'],
        [ctxA, 'project', 'p_w670_b', 'user A -> project B'],
        [ctxB, 'workspace', 'w_w670_a', 'user B -> workspace A'],
        [ctxB, 'project', 'p_w670_a', 'user B -> project A'],
      ]) {
        const result = authz.check(ctx, { type, id, action: 'read' });
        assert.equal(result.allowed, false, `${label} must be denied`);
        assert.equal(result.code, 'authz/not-found', label);
        assert.equal(result.status, 404, label);
      }
      const execution = captureError(() => authz.assertExecutionTarget(ctxA, {
        workspaceId: 'w_w670_b', projectId: 'p_w670_b',
      }));
      assert.equal(execution?.code, 'authz/not-found', 'user A cannot execute against workspace/project B');
      t.diagnostic('R02 proof 3e: restored DB cross-user/workspace reads and execution target denied authz/not-found (404)');
    } finally { db.close(); }
  }
});

// ---------------------------------------------------------------------------
// 4. Interrupted migration rollback + duplicate/uncertain effects prevention
// ---------------------------------------------------------------------------

test('R02-RECOVERY-PROOF 4/4 — interrupted migration rolls back and retry succeeds; outbox and queued durable work are sealed non-dispatchable/non-replayable; duplicate restore and preview-digest replay are refused', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { ledger: true, effects: true, label: 'effects' });
  const liveBefore = treeFingerprint(fixture.live);
  const archive = createArchive(fixture);
  const archiveBytes = readFileSync(archive.archivePath);
  const failedTarget = join(fixture.root, 'interrupted-migration-target');

  // (a) Migration callback partially writes schema then throws -> whole target removed.
  const migrationError = expectCode(() => restoreArchive(fixture, archive.archivePath, failedTarget, {
    migrations: (db) => {
      db.exec('CREATE TABLE w670_interrupted_probe (id TEXT PRIMARY KEY)');
      db.prepare('INSERT INTO w670_interrupted_probe(id) VALUES (?)').run('partial');
      db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run('9999_w670_interrupted');
      throw new Error('synthetic w670 interrupted migration after partial write');
    },
  }), E.MIGRATION_FAILED, 'interrupted migration restore');
  assert.match(migrationError.message, /synthetic w670 interrupted migration/);
  assert.equal(existsSync(failedTarget), false, 'partial-migration target directory must be removed');
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'failed migration must not change live data');
  assert.deepEqual(readFileSync(archive.archivePath), archiveBytes, 'failed migration must not change the archive');

  // (a2) W676-F1: a migration callback that adds a table but records no
  // schema_migrations row is REFUSED at the current candidate, not accepted.
  const silentAddTarget = join(fixture.root, 'silent-add-migration-target');
  const silentAddError = expectCode(() => restoreArchive(fixture, archive.archivePath, silentAddTarget, {
    migrations: (db) => {
      db.exec('CREATE TABLE w670_silent_add_probe (id TEXT PRIMARY KEY)');
      return [];
    },
  }), E.SCHEMA_MISMATCH, 'silent-add migration callback');
  assert.match(silentAddError.message, /added tables without recording any schema_migrations row/);
  assert.deepEqual(silentAddError.details?.addedTables, ['w670_silent_add_probe']);
  assert.equal(existsSync(silentAddTarget), false, 'silent-add target directory must be removed');
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'refused silent-add must not change live data');
  assert.deepEqual(readFileSync(archive.archivePath), archiveBytes, 'refused silent-add must not change the archive');

  // Clean retry into the same path: succeeds, no partial probe, current schema.
  const retry = restoreArchive(fixture, archive.archivePath, failedTarget);
  assert.equal(retry.ok, true);
  assert.equal(retry.complete, true);
  assert.equal(retry.schema.status, 'up_to_date');
  assert.deepEqual(retry.schema.applied, []);
  assert.equal(verifyRestoreAuditChain({ targetDir: failedTarget }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: failedTarget, passphrase: PASSPHRASE }).ok, true);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'clean retry leaves live data untouched');

  const targetDbPath = join(failedTarget, 'shall-control-center.db');
  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.equal(targetDb.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'w670_interrupted_probe'",
    ).get().n, 0, 'a clean retry must not contain the rolled-back partial migration table');
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, EXPECTED_SCHEMA_VERSION);

    // (b) Uncertain/duplicate effects: restored outbox rows cannot dispatch and
    //     queued durable work is cancelled/fenced pending owner reconciliation.
    const outboxRows = targetDb.prepare(`SELECT command_id, state, needs_reconcile, next_attempt_at,
      lease_token, lease_expires_at FROM shall_offline_outbox ORDER BY command_id`).all();
    assert.deepEqual(outboxRows.map((row) => ({ ...row })), [
      {
        command_id: OUTBOX_INFLIGHT, state: 'pending', needs_reconcile: 1,
        next_attempt_at: null, lease_token: null, lease_expires_at: null,
      },
      {
        command_id: OUTBOX_PENDING, state: 'pending', needs_reconcile: 1,
        next_attempt_at: null, lease_token: null, lease_expires_at: null,
      },
    ]);
    assert.equal(targetDb.prepare(
      "SELECT COUNT(*) AS n FROM shall_offline_outbox WHERE state = 'inflight' OR lease_token IS NOT NULL OR lease_expires_at IS NOT NULL OR (state = 'pending' AND (needs_reconcile <> 1 OR next_attempt_at IS NOT NULL))",
    ).get().n, 0, 'no restored outbox row may be inflight, leased or dispatchable');

    const run = targetDb.prepare(`SELECT status, cancel_requested, cancel_reason, completed_at,
      lease_owner, lease_expires_at, heartbeat_at FROM prompt_runs WHERE id = ?`).get(PROMPT_RUN);
    assert.equal(run.status, 'cancelled');
    assert.equal(run.cancel_requested, 1);
    assert.equal(run.cancel_reason, HARDENING_REASON);
    assert.ok(run.completed_at, 'cancelled restored run has completed_at');
    assert.equal(run.lease_owner, null);
    assert.equal(run.lease_expires_at, null);
    assert.equal(run.heartbeat_at, null);
  } finally { targetDb.close(); }

  const outboxCounts = retry.runtimeManifest.runtime.outbox.counts;
  assert.equal(outboxCounts.entries, 2);
  assert.equal(outboxCounts.pending, 2);
  assert.equal(outboxCounts.inflight, 0);
  assert.equal(outboxCounts.leased, 0);
  assert.equal(outboxCounts.dispatchable, 0);
  const durable = retry.runtimeManifest.runtime.durableJobs;
  assert.equal(Object.keys(durable.collections).length, 12, 'all 12 durable job collections are sealed');
  assert.equal(durable.counts.prompt_runs, 1);
  const runRecord = durable.collections.prompt_runs.find((item) => item.id === PROMPT_RUN);
  assert.ok(runRecord, 'restored prompt run is represented in the sealed durable-job manifest');
  assert.equal(runRecord.status, 'cancelled');
  assert.equal(runRecord.cancelRequested, true);
  assert.equal(runRecord.active, false);
  assert.equal(runRecord.pendingReconciliation, true);
  assert.equal(runRecord.inFlight, false);
  assert.equal(runRecord.replayable, false);
  assert.equal(runRecord.hasLease, false);

  // (c) Duplicate restore into the already-restored target is refused and the
  //     target stays byte-identical (no second effect).
  const targetBeforeDuplicate = treeFingerprint(failedTarget);
  expectCode(() => restoreArchive(fixture, archive.archivePath, failedTarget),
    E.TARGET_EXISTS, 'duplicate restore into existing target');
  assert.deepEqual(treeFingerprint(failedTarget), targetBeforeDuplicate,
    'refused duplicate restore must not change the existing target');

  // (d) Single-use preview digest: a second apply with the consumed digest is
  //     refused (409 restore/preview-required) and does not touch the target.
  const coordinatorTarget = join(fixture.root, 'coordinator-target');
  const coordinator = createV7RestoreCoordinator({
    liveDataDir: fixture.live,
    databasePath: fixture.dbPath,
    now: () => Date.parse(RESTORE_ISO),
  });
  const previewBody = { archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir: coordinatorTarget };
  const preview = coordinator.preview(previewBody);
  assert.equal(preview.ok, true);
  assert.match(preview.previewDigest, /^[0-9a-f]{64}$/);
  assert.equal(existsSync(coordinatorTarget), false, 'preview must not create the target');
  const applyBody = { ...previewBody, confirm: true, previewDigest: preview.previewDigest };
  const applied = coordinator.apply(applyBody);
  assert.equal(applied.restored, true);
  assert.equal(applied.verdict, 'pass');
  assert.equal(applied.blockers.length, 0);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: coordinatorTarget, passphrase: PASSPHRASE }).ok, true);
  const coordinatorBeforeReplay = treeFingerprint(coordinatorTarget);
  const replay = captureError(() => coordinator.apply(applyBody));
  assert.ok(replay, 'replaying a consumed preview digest must throw');
  assert.equal(replay.code, R.previewRequired);
  assert.equal(replay.status, 409);
  assert.deepEqual(treeFingerprint(coordinatorTarget), coordinatorBeforeReplay,
    'preview-digest replay must not change the already-restored target');

  t.diagnostic('R02 proof 4: interrupted migration -> ERR_RESTORE_MIGRATION_FAILED + target removed; silent-add callback -> ERR_RESTORE_SCHEMA_MISMATCH + target removed; retry ok; outbox dispatchable=0/inflight=0/leased=0; prompt run replayable=false; duplicate restore TARGET_EXISTS; preview replay 409');
});

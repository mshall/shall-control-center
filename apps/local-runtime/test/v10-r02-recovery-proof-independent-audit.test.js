// V10 R02 — independent audit of w670's recovery-proof commit 7374f4d1.
//
// Subject (read-only): 7374f4d190676a854851fe93ab2286624d21003c (w670), on base
// 11f90ecbcee6b10e9b398b0608d044b86f965766. This file does not import, extend
// or copy assertions from w670's v10-r02-recovery-proof-current.test.js; it
// builds its own synthetic temp SQLite fixtures and probes the same recovery
// claims plus adversarial edge cases the worker did not cover.
//
// Independent, targeted, keychain-free, local-only. Synthetic temp SQLite
// stores / temp profiles only. No Keychain/SecureStore/credential module,
// real account/device, network, deployment or full suite is used.
//
// Covered independently:
//   1. Archive envelope: a tamper matrix over magic, header length, header IV
//      (AAD-bound), header payload length, ciphertext start/middle, tag,
//      trailing byte, truncations and empty input. Every mutation must fail
//      closed with a typed ERR_BACKUP_* and leave no target. A wrong passphrase
//      must also not delete/alter a pre-existing target. Correct pass restores.
//   2. W581-F2 boundary: a TRULY consistent unkeyed rewrite (DB fact + summary
//      + manifest seal + report bytes + receipt artifact + receipt hash AND
//      receipt.runtime.manifestSealDigest) is accepted by the three service
//      verifiers. The restoreDrill evaluator (with the original sourceBefore
//      baseline) still blocks with data_row_hash_mismatch. A report-only claim
//      rewrite that needs NO DB change (dataLoss unintendedRows 0→7 with a
//      balanced breakdown) is accepted by the unkeyed SHA-256 consistency
//      verifiers AND the full evaluator only when no key is supplied. After
//      the W581-F2 keyed-authenticity advance an additive HMAC-SHA256/HKDF
//      layer (same backup passphrase) is present: with the correct passphrase
//      both rewrites are refused (ERR_RESTORE_AUTHENTICITY_FAILED) and the
//      evaluator blocks the report-only rewrite instead of passing it. Without
//      a key the result is explicitly `key-required`, never authenticated.
//   3. Account gates: account-free -> blocked exactly 2 account_manifest_missing;
//      genuine ledger -> pass 0 blockers; post-backup revocation and wrong scope
//      refused with no target; two-account archive needs explicit accountId;
//      live source ledger newer than archive -> LEDGER_MISSING; stale
//      currentSecurity -> SECURITY_EPOCH_STALE; a pre-backup first-party session
//      token no longer authenticates against the restored DB; real
//      PrincipalAuthorizationService denies A<->B workspace/project reads and
//      execution targets on the restored DB.
//   4. Effects/rollback: the interrupted-migration callback rolls back and a
//      clean retry succeeds. The legacy "adds a table, returns []" seam is
//      re-probed: at this candidate it is REFUSED (ERR_RESTORE_SCHEMA_MISMATCH,
//      target removed), contradicting w670 §5.4's stale gap note. Outbox
//      pending/inflight/acked and prompt_runs running/waiting/completed rows are
//      checked; all 12 durable-job collections are sealed; an existing target is
//      refused untouched; the single-use preview digest is apply-once.
//
// This is an independent audit artifact only. It is NOT R02/C4 qualification,
// acceptance or a release GO.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync,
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
  ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS,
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

const PASSPHRASE = 'synthetic-w676-independent-audit-passphrase-0001';
const WRONG_PASSPHRASE = 'synthetic-w676-independent-wrong-passphrase-0002';
const AT = '2026-12-23T00:00:00.000Z';
const T_GRANT = '2026-12-23T00:10:00.000Z';
const T_REVOKE = '2026-12-23T00:20:00.000Z';
const BACKUP_ISO = '2026-12-23T09:00:00.000Z';
const RESTORE_ISO = '2026-12-23T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-23T12:00:00.000Z');

const ACCOUNT_A = 'acc_w676_a';
const ACCOUNT_B = 'acc_w676_b';
const PROJECT_NAME_A = 'W676_RECOVERY_AUDIT_PROJECT_ALPHA';
const PROJECT_NAME_B = 'W676_RECOVERY_AUDIT_PROJECT_BRAVO';
const BRAND_SENTINEL = 'W676_SYNTHETIC_BRAND_SENTINEL';
const PROFILE_SENTINEL = 'W676_SYNTHETIC_PROFILE_SENTINEL_ATTACHMENT';
const OUTBOX_PENDING = 'w676_pending';
const OUTBOX_INFLIGHT = 'w676_inflight';
const OUTBOX_ACKED = 'w676_acked';
const PROMPT_RUNNING = 'run_w676_running';
const PROMPT_WAITING = 'run_w676_waiting';
const PROMPT_COMPLETED = 'run_w676_completed';
const HARDENING_REASON = 'isolated restore: pending owner reconciliation';
const SOURCE_PROFILE_ID = 'w676-source';
const TARGET_PROFILE_ID = 'w676-target';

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
          path: childRel,
          type: 'file',
          size: stat.size,
          sha256: sha256Hex(readFileSync(childAbs)),
          mode: stat.mode & 0o777,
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

// Independent row/table summary in the same deterministic shape the service
// seals (schema_migrations is schema metadata, every other real table is one
// sorted row-JSON list). Written here from the documented contract so the
// consistent rewrite in test 2 is re-derived from the actual DB, not edited.
function databaseSummaryFromDb(db) {
  const tableNames = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name);
  const tables = [];
  let rowCount = 0;
  let byteCount = 0;
  for (const name of tableNames) {
    if (name === 'schema_migrations') continue;
    const rows = db.prepare(`SELECT * FROM ${quoteIdent(name)}`).all();
    const rowJson = rows.map((row) => JSON.stringify({ ...row }))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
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

// Re-link report bytes and the receipt artifact/hash without touching the
// manifest. Used to show how far the unkeyed consistency chain reaches.
function repackReport(targetDir, mutateReport, { mutateReceipt } = {}) {
  const reportPath = join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const receiptsPath = join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  mutateReport(report);
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2), 'utf8');
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2, 'fixture expects the two-epoch receipt chain');
  receipts[1].artifacts.recoveryReport.sha256 = sha256Hex(reportBytes);
  receipts[1].artifacts.recoveryReport.bytes = reportBytes.length;
  if (mutateReceipt) mutateReceipt(receipts[1]);
  const { receiptHash: oldHash, ...unsigned } = receipts[1];
  void oldHash;
  receipts[1].receiptHash = sha256Hex(canonicalJson(unsigned));
  writeFileSync(reportPath, reportBytes);
  writeFileSync(receiptsPath, `${receipts.map((row) => JSON.stringify(row)).join('\n')}\n`);
  return report;
}

function createFixture(t, {
  ledger = false,
  twoTenants = false,
  twoAccounts = false,
  effects = false,
  label = 'base',
} = {}) {
  const root = mkdtempSync(join(tmpdir(), `shall-w676-independent-audit-${label}-`));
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

  const addTenant = (suffix, projectName) => {
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)')
      .run(`t_w676_${suffix}`, `w676-${suffix}`, `Synthetic W676 Tenant ${suffix.toUpperCase()}`);
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run(`o_w676_${suffix}`, `t_w676_${suffix}`, `Synthetic W676 Org ${suffix.toUpperCase()}`);
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run(`w_w676_${suffix}`, `o_w676_${suffix}`, `Synthetic W676 Workspace ${suffix.toUpperCase()}`);
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run(`u_w676_${suffix}`, `t_w676_${suffix}`, `owner-${suffix}@w676.invalid`,
        `Synthetic W676 Owner ${suffix.toUpperCase()}`, 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)')
      .run(`o_w676_${suffix}`, `u_w676_${suffix}`, 'org_owner');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run(`p_w676_${suffix}`, `w_w676_${suffix}`, projectName, 'existing', 'active');
  };

  db.exec('BEGIN');
  try {
    addTenant('a', PROJECT_NAME_A);
    if (twoTenants) addTenant('b', PROJECT_NAME_B);

    if (effects) {
      const insertOutbox = db.prepare(`INSERT INTO shall_offline_outbox
        (command_id,kind,scope_type,scope_id,fingerprint,payload_json,payload_sha256,state,attempts,max_attempts,
         next_attempt_at,lease_token,lease_expires_at,needs_reconcile,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      insertOutbox.run(
        OUTBOX_PENDING, 'prompt.create', 'project', 'p_w676_a', 'fp_w676_pending',
        '{"text":"synthetic w676 pending outbox row"}', sha256Hex('synthetic w676 pending outbox row'),
        'pending', 0, 5, AT, null, null, 0, AT, AT,
      );
      insertOutbox.run(
        OUTBOX_INFLIGHT, 'prompt.create', 'project', 'p_w676_a', 'fp_w676_inflight',
        '{"text":"synthetic w676 inflight outbox row"}', sha256Hex('synthetic w676 inflight outbox row'),
        'inflight', 1, 5, BACKUP_ISO, 'w676-synthetic-lease-token', BACKUP_ISO, 0, AT, AT,
      );
      insertOutbox.run(
        OUTBOX_ACKED, 'prompt.create', 'project', 'p_w676_a', 'fp_w676_acked',
        '{"text":"synthetic w676 acked outbox row"}', sha256Hex('synthetic w676 acked outbox row'),
        'acked', 2, 5, AT, null, null, 0, AT, AT,
      );

      const insertPrompt = db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, status, lease_owner, lease_expires_at, heartbeat_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      insertPrompt.run(
        PROMPT_RUNNING, 'p_w676_a', 'Synthetic running prompt run for audit', 'running',
        'w676-synthetic-worker', BACKUP_ISO, AT, AT, AT,
      );
      insertPrompt.run(
        PROMPT_WAITING, 'p_w676_a', 'Synthetic waiting prompt run for audit', 'waiting',
        null, null, null, AT, AT,
      );
      db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, status, completed_at, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`).run(
        PROMPT_COMPLETED, 'p_w676_a', 'Synthetic completed prompt run history', 'completed',
        AT, AT, AT,
      );
    }

    if (ledger) {
      db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(ACCOUNT_A, 'u_w676_a', 'active', AT, AT);
      ensureAccountSecurityState(db, { accountId: ACCOUNT_A, at: AT });
      grantAccountConsent(db, { accountId: ACCOUNT_A, actor: 'owner:u_w676_a', at: T_GRANT });
      if (twoAccounts) {
        db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
          .run(ACCOUNT_B, 'u_w676_b', 'active', AT, AT);
        ensureAccountSecurityState(db, { accountId: ACCOUNT_B, at: AT });
        grantAccountConsent(db, { accountId: ACCOUNT_B, actor: 'owner:u_w676_b', at: T_GRANT });
      }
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

function collectSourceManifest(fixture, verified) {
  return collectRestoreDrillManifest({
    profileId: SOURCE_PROFILE_ID,
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
}

function collectTargetManifest(targetDir, verified) {
  return collectRestoreDrillManifest({
    profileId: TARGET_PROFILE_ID,
    profilePath: targetDir,
    dbPath: join(targetDir, verified.meta.db.targetName),
    rootDir: targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
}

// Evaluate the ACTUAL on-disk target (report/receipts re-read from disk) with
// the pre-restore source baseline still available.
function evaluateRestoredDrill({
  fixture, verified, restored, sourceBefore, planId, targetDir = restored.targetDir,
}) {
  const report = readReport(targetDir);
  const receipts = readReceipts(targetDir);
  const sourceAfter = collectSourceManifest(fixture, verified);
  const targetAfter = collectTargetManifest(targetDir, verified);
  const targetBefore = {
    profile: { profileId: TARGET_PROFILE_ID, path: targetDir },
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
    sourceProfileId: SOURCE_PROFILE_ID,
    targetProfileId: TARGET_PROFILE_ID,
    planId,
    expectedSchema: expectedSchema(),
    targetDir,
    passphrase: PASSPHRASE,
  }, { now: EVAL_NOW });
}

// ---------------------------------------------------------------------------
// 1. Archive envelope tamper matrix + wrong key + existing-target safety
// ---------------------------------------------------------------------------

test('W676 independent audit 1/4 — archive envelope tamper matrix fails closed with typed ERR_BACKUP_* and no target; wrong key never disturbs a pre-existing target; correct pass restores', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'tamper' });
  const liveBefore = treeFingerprint(fixture.live);
  const archive = createArchive(fixture);
  assert.equal(archive.ok, true);
  const archivePath = archive.archivePath;
  const original = readFileSync(archivePath);
  const headerLen = original.readUInt32BE(9);
  const headerStart = 13;
  const header = JSON.parse(original.subarray(headerStart, headerStart + headerLen).toString('utf8'));
  const payloadStart = headerStart + headerLen;

  // Envelope / at-rest plaintext check (independent of the worker test).
  assert.equal(original.subarray(0, 9).toString('ascii'), 'SHALLENC1');
  assert.equal(original.includes(Buffer.from('SQLite format 3\u0000', 'latin1')), false);
  for (const sentinel of [PROJECT_NAME_A, BRAND_SENTINEL, PROFILE_SENTINEL, PASSPHRASE]) {
    assert.equal(original.includes(Buffer.from(sentinel, 'utf8')), false,
      `archive bytes must not contain plaintext: ${sentinel}`);
  }
  assert.deepEqual(readdirSync(fixture.outDir), [archivePath.split('/').pop()]);

  const rebuildWithHeader = (bytes, mutate) => {
    const len = bytes.readUInt32BE(9);
    const parsed = JSON.parse(bytes.subarray(13, 13 + len).toString('utf8'));
    mutate(parsed);
    const newHeader = Buffer.from(canonicalJson(parsed), 'utf8');
    const out = Buffer.alloc(13 + newHeader.length + bytes.length - (13 + len));
    bytes.copy(out, 0, 0, 9);
    out.writeUInt32BE(newHeader.length, 9);
    newHeader.copy(out, 13);
    bytes.copy(out, 13 + newHeader.length, 13 + len);
    return out;
  };

  const variants = [
    ['magic byte flipped', (b) => { const c = Buffer.from(b); c[0] ^= 0xff; return c; }],
    ['header length field huge', (b) => { const c = Buffer.from(b); c.writeUInt32BE(0xffffffff, 9); return c; }],
    ['header IV byte flipped (AAD-bound)', (b) => rebuildWithHeader(b, (h) => {
      const iv = Buffer.from(h.iv, 'base64');
      iv[0] ^= 0xff;
      h.iv = iv.toString('base64');
    })],
    ['header payloadBytes reduced by one', (b) => rebuildWithHeader(b, (h) => { h.payloadBytes -= 1; })],
    ['first ciphertext byte flipped', (b) => { const c = Buffer.from(b); c[payloadStart] ^= 0xff; return c; }],
    ['middle ciphertext byte flipped', (b) => {
      const c = Buffer.from(b);
      c[payloadStart + Math.floor(header.payloadBytes / 2)] ^= 0xff;
      return c;
    }],
    ['GCM tag last byte flipped', (b) => { const c = Buffer.from(b); c[c.length - 1] ^= 0xff; return c; }],
    ['one trailing byte appended', (b) => Buffer.concat([b, Buffer.from([0])])],
    ['one byte truncated', (b) => Buffer.from(b.subarray(0, b.length - 1))],
    ['truncated to half', (b) => Buffer.from(b.subarray(0, Math.floor(b.length / 2)))],
    ['truncated inside header length', (b) => Buffer.from(b.subarray(0, 12))],
    ['empty file', () => Buffer.alloc(0)],
  ];

  for (let index = 0; index < variants.length; index += 1) {
    const [label, mutate] = variants[index];
    const tamperedPath = join(fixture.root, `tamper-${index}.shallenc`);
    writeFileSync(tamperedPath, mutate(original));
    const verifyError = captureError(() => verifyFullDatabaseBackup({ archivePath: tamperedPath, passphrase: PASSPHRASE }));
    assert.ok(verifyError && /^ERR_BACKUP_/.test(String(verifyError.code)),
      `${label}: verify must throw a typed ERR_BACKUP_* (got ${verifyError?.code ?? 'no error'})`);
    assert.equal(String(verifyError.message).includes(PASSPHRASE), false, `${label}: message leaks passphrase`);
    const tamperedTarget = join(fixture.root, `tamper-target-${index}`);
    const restoreError = captureError(() => restoreArchive(fixture, tamperedPath, tamperedTarget));
    assert.ok(restoreError && /^ERR_BACKUP_/.test(String(restoreError.code)),
      `${label}: restore must throw a typed ERR_BACKUP_* (got ${restoreError?.code ?? 'no error'})`);
    assert.equal(existsSync(tamperedTarget), false, `${label}: no target may be created`);
  }

  // Wrong passphrase: typed refusal, message does not leak either value, no target.
  const wrongVerify = expectCode(
    () => verifyFullDatabaseBackup({ archivePath, passphrase: WRONG_PASSPHRASE }),
    'ERR_BACKUP_AUTH_FAILED', 'verify with wrong passphrase',
  );
  assert.equal(wrongVerify.message.includes(PASSPHRASE), false);
  const wrongTarget = join(fixture.root, 'wrong-pass-target');
  expectCode(() => restoreArchive(fixture, archivePath, wrongTarget, { passphrase: WRONG_PASSPHRASE }),
    'ERR_BACKUP_AUTH_FAILED', 'restore with wrong passphrase');
  assert.equal(existsSync(wrongTarget), false);

  // A pre-existing target must not be deleted or altered by a wrong-key attempt.
  const existingTarget = join(fixture.root, 'existing-target');
  mkdirSync(existingTarget, { mode: 0o700 });
  writeFileSync(join(existingTarget, 'sentinel.txt'), 'pre-existing target must survive\n');
  const existingBefore = treeFingerprint(existingTarget);
  expectCode(() => restoreArchive(fixture, archivePath, existingTarget, { passphrase: WRONG_PASSPHRASE }),
    'ERR_BACKUP_AUTH_FAILED', 'wrong passphrase with pre-existing target');
  assert.deepEqual(treeFingerprint(existingTarget), existingBefore,
    'a wrong-key refusal must never remove or alter a pre-existing target');
  // A valid archive into an existing target is a clean TARGET_EXISTS refusal.
  expectCode(() => restoreArchive(fixture, archivePath, existingTarget),
    E.TARGET_EXISTS, 'correct archive into an existing target');
  assert.deepEqual(treeFingerprint(existingTarget), existingBefore,
    'TARGET_EXISTS must leave the pre-existing target byte-identical');

  // Correct passphrase: full authenticated verify + restore.
  const verified = verifyFullDatabaseBackup({ archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.schema.version, EXPECTED_SCHEMA_VERSION);
  const targetDir = join(fixture.root, 'restored-target');
  const restored = restoreArchive(fixture, archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  assert.equal(restored.dataLoss.status, 'measured');
  assert.equal(restored.dataLoss.unintendedRows, 0);
  assert.equal(restored.dataLoss.unintendedBytes, 0);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

  const targetDb = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT name FROM projects WHERE id = ?').get('p_w676_a').name, PROJECT_NAME_A);
    assert.equal(targetDb.prepare('PRAGMA integrity_check').all()[0].integrity_check, 'ok');
  } finally { targetDb.close(); }
  assert.deepEqual(readFileSync(join(targetDir, 'brand.json')), PROFILE[0].bytes);
  assert.deepEqual(readFileSync(join(targetDir, 'attachments', 'note.txt')), PROFILE[1].bytes);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore, 'the live source is untouched by all attempts and the restore');
  assert.deepEqual(readFileSync(archivePath), original, 'the archive is untouched by all attempts and the restore');

  t.diagnostic(`W676 audit 1: ${variants.length} archive tamper variants all typed ERR_BACKUP_* with 0 targets; wrong key left pre-existing target intact; restore ok/unintended loss 0`);
});

// ---------------------------------------------------------------------------
// 2. W581-F2 fully consistent unkeyed rewrite + report-only claim rewrite
// ---------------------------------------------------------------------------

test('W676 independent audit 2/4 — W581-F2 keyed advance: unkeyed consistency still accepts a truly consistent rewrite, but the keyed HMAC refuses it and the evaluator blocks a report-only dataLoss lie with the backup passphrase', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { ledger: true, label: 'f2' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const sourceBefore = collectSourceManifest(fixture, verified);
  const targetDir = join(fixture.root, 'restored-target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);

  const cleanEvaluation = evaluateRestoredDrill({
    fixture, verified, restored, sourceBefore, planId: 'w676-f2-clean',
  });
  assert.equal(cleanEvaluation.report.verdict, 'pass');
  assert.equal(cleanEvaluation.report.blockers.length, 0);

  // All seals are unkeyed SHA-256 canonical-JSON consistency checks.
  const cleanReport = readReport(targetDir);
  assert.equal(cleanReport.runtimeManifest.seal.algorithm, 'sha256');
  assert.equal(cleanReport.runtimeManifest.seal.canonicalization, 'canonicalJson');
  assert.equal(cleanReport.accountEvidence.source.seal.algorithm, 'sha256');
  assert.equal(cleanReport.accountEvidence.target.seal.algorithm, 'sha256');

  // The additive keyed-authenticity claim is on the tip receipt; the original
  // unkeyed SHA-256 seals remain for consistency and legacy compatibility.
  const cleanReceipts = readReceipts(targetDir);
  assert.equal(cleanReceipts.length, 2);
  assert.equal(cleanReceipts[1].authenticity.schema, 'shall.isolated-full-restore.authenticity.v1');
  assert.equal(cleanReceipts[1].authenticity.algorithm, 'hmac-sha256');
  assert.equal(cleanReceipts[1].authenticity.kdf, 'hkdf-sha256');
  assert.match(cleanReceipts[1].authenticity.tag, /^[0-9a-f]{64}$/);
  assert.match(cleanReceipts[1].authenticity.salt, /^[0-9a-f]{64}$/);

  // (a) TRULY consistent rewrite: restored DB fact + manifest facts + seal +
  //     report bytes + receipt artifact/hash + receipt.runtime.manifestSealDigest.
  const originalName = PROJECT_NAME_A;
  const replacement = ('W676_CONSISTENT_REWRITE_SENTINEL_' + 'X'.repeat(80)).slice(0, originalName.length);
  assert.equal(replacement.length, originalName.length);
  assert.notEqual(replacement, originalName);
  const db = new DatabaseSync(join(targetDir, 'shall-control-center.db'));
  let summary;
  try {
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(replacement, 'p_w676_a');
    summary = databaseSummaryFromDb(db);
  } finally { db.close(); }

  let rewrittenSealDigest = null;
  const rewrittenReport = repackReport(targetDir, (report) => {
    const state = report.runtimeManifest.restoredState;
    state.tableCount = summary.tableCount;
    state.rowCount = summary.rowCount;
    state.byteCount = summary.byteCount;
    state.tablesDigest = summary.digest;
    state.tables = summary.tables;
    resealManifest(report.runtimeManifest);
    report.runtimeSnapshot.sealDigest = report.runtimeManifest.seal.digest;
    rewrittenSealDigest = report.runtimeManifest.seal.digest;
  }, {
    mutateReceipt: (receipt) => { receipt.runtime.manifestSealDigest = rewrittenSealDigest; },
  });

  // The receipt seal digest now really equals the report's resealed digest.
  assert.equal(readReceipts(targetDir)[1].runtime.manifestSealDigest,
    rewrittenReport.runtimeManifest.seal.digest,
    'the fully consistent rewrite must update receipt.runtime.manifestSealDigest too');

  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true, 'unkeyed chain verifies after rewrite');
  const rewrittenManifestVerify = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(rewrittenManifestVerify.ok, false,
    'unauthenticated metadata is never an accepting result (W686-F2-F1)');
  assert.equal(rewrittenManifestVerify.consistencyOk, true,
    'the consistent DB+manifest+seal+report+receipt rewrite is internally consistent for the unkeyed checker');
  assert.equal(rewrittenManifestVerify.authenticated, false);
  assert.equal(rewrittenManifestVerify.authenticity.status, 'key-required');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED,
    'the keyed HMAC refuses the consistent rewrite when the correct backup passphrase is supplied');
  const rewrittenAccountVerify = verifyRestoreAccountEvidence({ targetDir });
  assert.equal(rewrittenAccountVerify.ok, false,
    'unauthenticated account evidence is never an accepting result');
  assert.equal(rewrittenAccountVerify.consistencyOk, true,
    'unkeyed account-evidence consistency also sees the consistent rewrite');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED,
    'the keyed account-evidence check refuses it too');

  const rewritten = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(rewritten.prepare('SELECT name FROM projects WHERE id = ?').get('p_w676_a').name, replacement);
    assert.equal(rewritten.prepare('PRAGMA integrity_check').all()[0].integrity_check, 'ok');
  } finally { rewritten.close(); }
  // With the untampered sourceBefore baseline the full evaluator still catches
  // the rewritten row (data_row_hash_mismatch): the evaluator is the stronger
  // check when the original source snapshot is retained.
  const rewrittenEvaluation = evaluateRestoredDrill({
    fixture, verified, restored, sourceBefore, planId: 'w676-f2-consistent-rewrite',
  });
  assert.equal(rewrittenEvaluation.report.verdict, 'blocked',
    'the full evaluator retains a source baseline and must block the rewritten row');
  assert.ok(rewrittenEvaluation.report.blockers.some((blocker) => blocker.code === 'restoreDrill/data_row_hash_mismatch'),
    `expected data_row_hash_mismatch, got ${JSON.stringify(countBlockers(rewrittenEvaluation.report))}`);
  assert.ok(rewrittenEvaluation.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'),
    'the evaluator also records the keyed authenticity refusal');

  // (b) Report-ONLY claim rewrite needing NO DB change: dataLoss unintendedRows
  //     0 -> 7 with a balanced breakdown (rows +7, intentional unchanged).
  //     Re-link report bytes + receipt artifact/hash only; leave manifest intact.
  const liedTarget = join(fixture.root, 'report-lie-target');
  const liedRestored = restoreArchive(fixture, archive.archivePath, liedTarget);
  assert.equal(liedRestored.ok, true);
  const cleanLiedReport = readReport(liedTarget);
  const loss = cleanLiedReport.dataComparison.dataLoss;
  assert.equal(loss.unintendedRows, 0);
  const liedReport = repackReport(liedTarget, (report) => {
    report.dataComparison.dataLoss.rows += 7;
    report.dataComparison.dataLoss.unintendedRows += 7;
  });
  assert.equal(liedReport.dataComparison.dataLoss.rows,
    liedReport.dataComparison.dataLoss.intentionalRows + liedReport.dataComparison.dataLoss.unintendedRows);
  assert.equal(liedReport.dataComparison.dataLoss.bytes,
    liedReport.dataComparison.dataLoss.intentionalBytes + liedReport.dataComparison.dataLoss.unintendedBytes);

  assert.equal(verifyRestoreAuditChain({ targetDir: liedTarget }).ok, true);
  const liedConsistency = verifyRestoreRuntimeManifest({ targetDir: liedTarget });
  assert.equal(liedConsistency.ok, false,
    'unauthenticated metadata is never an accepting result (W686-F2-F1)');
  assert.equal(liedConsistency.consistencyOk, true,
    'the unkeyed verifyRestoreRuntimeManifest still does not re-derive self-reported dataLoss claims');
  assert.equal(liedConsistency.authenticated, false);
  assert.equal(liedConsistency.authenticity.status, 'key-required');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir: liedTarget, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED,
    'the keyed HMAC rejects a re-linked report-only dataLoss lie');
  const liedAccountVerify = verifyRestoreAccountEvidence({ targetDir: liedTarget });
  assert.equal(liedAccountVerify.ok, false,
    'unauthenticated account evidence is never an accepting result');
  assert.equal(liedAccountVerify.consistencyOk, true,
    'the unkeyed account-evidence consistency check still does not re-derive self-reported dataLoss claims');

  const liedEvaluation = evaluateRestoredDrill({
    fixture, verified, restored: liedRestored, sourceBefore, planId: 'w676-f2-report-lie',
  });
  assert.equal(liedEvaluation.report.verdict, 'blocked',
    'the keyed evaluator blocks a rehashed report-only false loss claim');
  assert.ok(liedEvaluation.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'),
    'the evaluator records restore_authenticity_unverified for the report-only lie');
  const measured = liedEvaluation.report.measurements?.dataLoss ?? liedEvaluation.report.dataLoss;
  assert.equal(measured.unintendedRows, 7, 'the evaluator reports the forged unintended-loss number as measured');

  t.diagnostic(`W676 audit 2: unkeyed consistency still accepts the consistent rewrite; keyed HMAC refuses it (ERR_RESTORE_AUTHENTICITY_FAILED); evaluator blocked=${JSON.stringify(countBlockers(rewrittenEvaluation.report))}; report-only forged unintendedRows=7 BLOCKED by evaluator and refused by keyed verifier (W581-F2 keyed advance)`);
});

// ---------------------------------------------------------------------------
// 3. Account gates + restored-DB authorization / session invalidation
// ---------------------------------------------------------------------------

test('W676 independent audit 3/4 — account-free archive blocked exactly 2; genuine ledger pass; revocation/scope/ledger-missing/stale-epoch gates refuse pre-target; pre-backup session token invalid; restored DB denies cross-user/workspace', {
  timeout: 300_000,
}, (t) => {
  // (a) Account-free (current schema, no ledger rows): restore ok, no fabricated
  //     evidence, restoreDrill blocked with exactly 2 account_manifest_missing.
  {
    const fixture = createFixture(t, { label: 'legacy' });
    const archive = createArchive(fixture);
    const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
    const sourceBefore = collectSourceManifest(fixture, verified);
    const targetDir = join(fixture.root, 'legacy-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);
    assert.equal(restored.complete, true);
    assert.equal(restored.accountEvidence, null);
    assert.equal(readReport(targetDir).accountEvidence, null);
    expectCode(() => verifyRestoreAccountEvidence({ targetDir }), E.ACCOUNT_EVIDENCE_TAMPERED,
      'account-free archive must carry no account evidence');
    const evaluation = evaluateRestoredDrill({
      fixture, verified, restored, sourceBefore, planId: 'w676-legacy',
    });
    const drill = evaluation.report;
    assert.equal(drill.verdict, 'blocked');
    assert.equal(drill.ok, false);
    assert.equal(drill.blockers.length, 2, `expected exactly 2 blockers, got ${JSON.stringify(drill.blockers)}`);
    assert.deepEqual(countBlockers(drill), { account_manifest_missing: 2 });
    assert.equal(drill.checks.security.ok, false);
    assert.equal(drill.checks.runtime.ok, true);
    assert.equal(drill.checks.data.ok, true);
  }

  // (b) Genuine product-db ledger: pass / 0 blockers with the scoped accountId.
  {
    const fixture = createFixture(t, { ledger: true, label: 'genuine' });
    const archive = createArchive(fixture);
    const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
    const sourceBefore = collectSourceManifest(fixture, verified);
    const targetDir = join(fixture.root, 'genuine-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);
    assert.equal(restored.accountEvidence.accountId, ACCOUNT_A);
    assert.equal(verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }).ok, true);
    const evaluation = evaluateRestoredDrill({
      fixture, verified, restored, sourceBefore, planId: 'w676-genuine',
    });
    assert.equal(evaluation.report.verdict, 'pass');
    assert.equal(evaluation.report.ok, true);
    assert.equal(evaluation.report.blockers.length, 0);
    assert.equal(evaluation.report.checks.security.ok, true);
    assert.equal(evaluation.report.checks.security.accountId, ACCOUNT_A);
  }

  // (c) Post-backup revocation of the LIVE source account: refused pre-target.
  {
    const fixture = createFixture(t, { ledger: true, label: 'revoked' });
    const archive = createArchive(fixture);
    const db = new DatabaseSync(fixture.dbPath);
    try {
      revokeAccount(db, { accountId: ACCOUNT_A, actor: 'owner:u_w676_a', at: T_REVOKE });
    } finally { db.close(); }
    const targetDir = join(fixture.root, 'revoked-target');
    expectCode(() => restoreArchive(fixture, archive.archivePath, targetDir),
      E.ACCOUNT_SECURITY_REVOKED, 'revoked account restore');
    assert.equal(existsSync(targetDir), false);
  }

  // (d) Wrong account scope for a single-account ledger: refused pre-target.
  {
    const fixture = createFixture(t, { ledger: true, label: 'scope' });
    const archive = createArchive(fixture);
    const targetDir = join(fixture.root, 'wrong-scope-target');
    expectCode(() => restoreArchive(fixture, archive.archivePath, targetDir, { accountId: 'acc_w676_other' }),
      E.ACCOUNT_SECURITY_SCOPE_MISMATCH, 'wrong account scope restore');
    assert.equal(existsSync(targetDir), false);
  }

  // (e) Two-account ledger requires an explicit accountId; the scoped restore
  //     carries only the requested account's evidence.
  {
    const fixture = createFixture(t, { ledger: true, twoTenants: true, twoAccounts: true, label: 'two-account' });
    const archive = createArchive(fixture);
    const noScopeTarget = join(fixture.root, 'two-account-no-scope');
    expectCode(() => restoreArchive(fixture, archive.archivePath, noScopeTarget),
      E.ACCOUNT_SECURITY_SCOPE_REQUIRED, 'multi-account restore without explicit accountId');
    assert.equal(existsSync(noScopeTarget), false);
    const scopedTarget = join(fixture.root, 'two-account-scope-b');
    const restored = restoreArchive(fixture, archive.archivePath, scopedTarget, { accountId: ACCOUNT_B });
    assert.equal(restored.ok, true);
    assert.equal(restored.accountEvidence.accountId, ACCOUNT_B);
    assert.equal(verifyRestoreAccountEvidence({ targetDir: scopedTarget, passphrase: PASSPHRASE }).ok, true);
    assert.equal(readReport(scopedTarget).accountEvidence.accountId, ACCOUNT_B);
  }

  // (f) The LIVE source gained an account ledger after the account-free archive
  //     was taken: a stale/legacy archive must be refused, not silently blocked.
  {
    const fixture = createFixture(t, { label: 'gained-ledger' });
    const archive = createArchive(fixture);
    const db = new DatabaseSync(fixture.dbPath);
    try {
      db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(ACCOUNT_A, 'u_w676_a', 'active', AT, AT);
      ensureAccountSecurityState(db, { accountId: ACCOUNT_A, at: AT });
      grantAccountConsent(db, { accountId: ACCOUNT_A, actor: 'owner:u_w676_a', at: T_GRANT });
    } finally { db.close(); }
    const targetDir = join(fixture.root, 'gained-ledger-target');
    expectCode(() => restoreArchive(fixture, archive.archivePath, targetDir),
      E.ACCOUNT_SECURITY_LEDGER_MISSING, 'archive without ledger while live source has one');
    assert.equal(existsSync(targetDir), false);
  }

  // (g) Stale currentSecurity epoch is refused before any target is created.
  {
    const fixture = createFixture(t, { ledger: true, label: 'stale-epoch' });
    const archive = createArchive(fixture);
    const staleSecurity = {
      epochs: { access: 1, device: 0, publication: 0 },
      revoked: [],
      published: [],
    };
    const targetDir = join(fixture.root, 'stale-epoch-target');
    expectCode(() => restoreArchive(fixture, archive.archivePath, targetDir, { currentSecurity: staleSecurity }),
      E.SECURITY_EPOCH_STALE, 'stale currentSecurity epoch');
    assert.equal(existsSync(targetDir), false);
  }

  // (h) A first-party session token minted on the source before backup is not
  //     valid on the restored DB: identity/session rows are excluded.
  {
    const fixture = createFixture(t, { ledger: true, label: 'session-token' });
    const sourceDb = new DatabaseSync(fixture.dbPath);
    let token;
    try {
      const accounts = new AccountMigrationService(sourceDb, { now: () => new Date(EVAL_NOW) });
      const created = accounts.createSession({ accountId: ACCOUNT_A });
      token = created.token;
      assert.ok(typeof token === 'string' && token.length > 20);
    } finally { sourceDb.close(); }

    const archive = createArchive(fixture);
    const targetDir = join(fixture.root, 'session-token-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);

    const restoredDb = new DatabaseSync(join(targetDir, 'shall-control-center.db'));
    try {
      assert.equal(restoredDb.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0,
        'restored DB must carry no shall_account_sessions rows');
      assert.equal(restoredDb.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n, 0,
        'restored DB must carry no shall_accounts rows');
      const accounts = new AccountMigrationService(restoredDb, { now: () => new Date(EVAL_NOW) });
      const authz = new PrincipalAuthorizationService(restoredDb, {
        accountMigration: accounts, now: () => new Date(EVAL_NOW),
      });
      const error = captureError(() => authz.authenticateRequest({
        headers: { authorization: `Bearer ${token}` },
      }));
      assert.ok(error, 'a pre-backup session token must not authenticate against the restored DB');
      assert.equal(error.code, 'session/invalid', error.message);
      assert.equal(error.status, 401);
    } finally { restoredDb.close(); }
  }

  // (i) Restored DB cross-user / cross-workspace denial through the real
  //     product services (fresh local accounts/sessions created in the copy).
  {
    const fixture = createFixture(t, { twoTenants: true, label: 'authz' });
    const archive = createArchive(fixture);
    const targetDir = join(fixture.root, 'authz-target');
    const restored = restoreArchive(fixture, archive.archivePath, targetDir);
    assert.equal(restored.ok, true);
    assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
    assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).ok, true);

    const db = new DatabaseSync(join(targetDir, 'shall-control-center.db'));
    try {
      const clock = () => new Date(EVAL_NOW);
      const accounts = new AccountMigrationService(db, { now: clock });
      const accountA = accounts.ensureAccountForUser('u_w676_a');
      const accountB = accounts.ensureAccountForUser('u_w676_b');
      assert.ok(accountA?.id && accountB?.id && accountA.id !== accountB.id);
      const authz = new PrincipalAuthorizationService(db, { accountMigration: accounts, now: clock });
      const contextFor = (account) => {
        const created = accounts.createSession({ accountId: account.id });
        return authz.authenticateRequest({ headers: { authorization: `Bearer ${created.token}` } });
      };
      const ctxA = contextFor(accountA);
      const ctxB = contextFor(accountB);

      assert.equal(authz.check(ctxA, { type: 'workspace', id: 'w_w676_a', action: 'read' }).allowed, true);
      assert.equal(authz.check(ctxA, { type: 'project', id: 'p_w676_a', action: 'read' }).allowed, true);
      assert.equal(authz.check(ctxB, { type: 'workspace', id: 'w_w676_b', action: 'read' }).allowed, true);
      assert.equal(authz.check(ctxB, { type: 'project', id: 'p_w676_b', action: 'read' }).allowed, true);

      for (const [ctx, type, id, label] of [
        [ctxA, 'workspace', 'w_w676_b', 'A -> workspace B'],
        [ctxA, 'project', 'p_w676_b', 'A -> project B'],
        [ctxB, 'workspace', 'w_w676_a', 'B -> workspace A'],
        [ctxB, 'project', 'p_w676_a', 'B -> project A'],
      ]) {
        const result = authz.check(ctx, { type, id, action: 'read' });
        assert.equal(result.allowed, false, `${label} must be denied`);
        assert.equal(result.code, 'authz/not-found', label);
        assert.equal(result.status, 404, label);
      }
      const execution = captureError(() => authz.assertExecutionTarget(ctxA, {
        workspaceId: 'w_w676_b', projectId: 'p_w676_b',
      }));
      assert.equal(execution?.code, 'authz/not-found');
    } finally { db.close(); }
  }

  t.diagnostic('W676 audit 3: account-free blocked exactly 2; ledger pass 0; revocation/scope/ledger-missing/stale-epoch refused pre-target; pre-backup session token 401; restored DB cross-user/workspace 404');
});

// ---------------------------------------------------------------------------
// 4. Interrupted migration, stale-seam re-probe, effects, preview digest
// ---------------------------------------------------------------------------

test('W676 independent audit 4/4 — interrupted migration rollback/retry works; the add-table-return-[] seam is REFUSED at this candidate (w670 §5.4 stale); outbox/prompt terminal states honoured; 12 collections sealed; existing target untouched; preview digest apply-once', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { ledger: true, effects: true, label: 'effects' });
  const liveBefore = treeFingerprint(fixture.live);
  const archive = createArchive(fixture);
  const archiveBytes = readFileSync(archive.archivePath);
  const failedTarget = join(fixture.root, 'interrupted-migration-target');

  // (a) Migration callback partially writes schema then throws: whole target removed.
  const migrationError = expectCode(() => restoreArchive(fixture, archive.archivePath, failedTarget, {
    migrations: (db) => {
      db.exec('CREATE TABLE w676_interrupted_probe (id TEXT PRIMARY KEY)');
      db.prepare('INSERT INTO w676_interrupted_probe(id) VALUES (?)').run('partial');
      db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run('9999_w676_interrupted');
      throw new Error('synthetic w676 interrupted migration after partial write');
    },
  }), E.MIGRATION_FAILED, 'interrupted migration restore');
  assert.match(migrationError.message, /synthetic w676 interrupted migration/);
  assert.equal(existsSync(failedTarget), false, 'partial-migration target must be removed');
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.deepEqual(readFileSync(archive.archivePath), archiveBytes);

  // (b) Re-probe w670 §5.4's claimed open seam: a custom migration callback
  //     that adds a table and returns [] (records no schema_migrations row).
  //     At this candidate the service refuses it pre-publication with
  //     ERR_RESTORE_SCHEMA_MISMATCH and removes the target.
  const seamTarget = join(fixture.root, 'seam-target');
  const seamError = expectCode(() => restoreArchive(fixture, archive.archivePath, seamTarget, {
    migrations: (db) => {
      db.exec('CREATE TABLE w676_silent_seam_probe (id TEXT PRIMARY KEY)');
      return [];
    },
  }), E.SCHEMA_MISMATCH, 'add-table-return-[] custom migration seam');
  assert.match(seamError.message, /without recording any schema_migrations row/);
  assert.equal(existsSync(seamTarget), false, 'seam refusal must remove the target');
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);
  assert.deepEqual(readFileSync(archive.archivePath), archiveBytes);

  // Clean retry into the same path after both refusals: succeeds, probe absent.
  const retry = restoreArchive(fixture, archive.archivePath, failedTarget);
  assert.equal(retry.ok, true);
  assert.equal(retry.complete, true);
  assert.equal(retry.schema.status, 'up_to_date');
  assert.deepEqual(retry.schema.applied, []);
  assert.equal(verifyRestoreAuditChain({ targetDir: failedTarget }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: failedTarget, passphrase: PASSPHRASE }).ok, true);
  assert.deepEqual(treeFingerprint(fixture.live), liveBefore);

  const targetDbPath = join(failedTarget, 'shall-control-center.db');
  const targetDb = new DatabaseSync(targetDbPath, { readOnly: true });
  try {
    assert.equal(targetDb.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('w676_interrupted_probe','w676_silent_seam_probe')",
    ).get().n, 0, 'neither rollback target may keep a probe table');
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, EXPECTED_SCHEMA_VERSION);

    // Outbox: pending + inflight become pending/needs_reconcile=1/unleased and
    // non-dispatchable; the terminal acked row is preserved.
    const outboxRows = targetDb.prepare(`SELECT command_id, state, needs_reconcile, next_attempt_at,
      lease_token, lease_expires_at FROM shall_offline_outbox ORDER BY command_id`).all()
      .map((row) => ({ ...row }));
    assert.deepEqual(outboxRows, [
      {
        command_id: OUTBOX_ACKED, state: 'acked', needs_reconcile: 0,
        next_attempt_at: AT, lease_token: null, lease_expires_at: null,
      },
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
    ).get().n, 0);

    // prompt_runs: running and waiting become cancelled + fenced; completed
    // terminal history keeps its status and completed_at.
    const run = (id) => ({ ...targetDb.prepare(`SELECT status, cancel_requested, cancel_reason, completed_at,
      lease_owner, lease_expires_at, heartbeat_at FROM prompt_runs WHERE id = ?`).get(id) });
    for (const id of [PROMPT_RUNNING, PROMPT_WAITING]) {
      const row = run(id);
      assert.equal(row.status, 'cancelled', id);
      assert.equal(row.cancel_requested, 1, id);
      assert.equal(row.cancel_reason, HARDENING_REASON, id);
      assert.ok(row.completed_at, id);
      assert.equal(row.lease_owner, null, id);
      assert.equal(row.lease_expires_at, null, id);
      assert.equal(row.heartbeat_at, null, id);
    }
    const completed = run(PROMPT_COMPLETED);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.cancel_requested, 0);
    assert.equal(completed.completed_at, AT);
    assert.equal(completed.lease_owner, null);
    assert.equal(targetDb.prepare(
      "SELECT COUNT(*) AS n FROM prompt_runs WHERE status IN ('queued', 'running', 'waiting') OR lease_owner IS NOT NULL OR lease_expires_at IS NOT NULL OR heartbeat_at IS NOT NULL",
    ).get().n, 0);
  } finally { targetDb.close(); }

  const outboxCounts = retry.runtimeManifest.runtime.outbox.counts;
  assert.equal(outboxCounts.entries, 3);
  assert.equal(outboxCounts.pending, 2);
  assert.equal(outboxCounts.acked, 1);
  assert.equal(outboxCounts.inflight, 0);
  assert.equal(outboxCounts.leased, 0);
  assert.equal(outboxCounts.dispatchable, 0);

  const durable = retry.runtimeManifest.runtime.durableJobs;
  assert.equal(durable.sealed, true);
  assert.equal(durable.pendingReconciliation, true);
  assert.deepEqual(
    Object.keys(durable.collections).sort(),
    [...ISOLATED_RESTORE_DURABLE_JOB_COLLECTIONS].sort(),
    'all sealed durable-job collections must equal the exported 12-collection registry',
  );
  assert.equal(Object.keys(durable.collections).length, 12);
  assert.equal(durable.counts.prompt_runs, 3);
  const promptRecords = durable.collections.prompt_runs;
  const record = (id) => promptRecords.find((item) => item.id === id);
  const runningRecord = record(PROMPT_RUNNING);
  assert.ok(runningRecord);
  assert.equal(runningRecord.status, 'cancelled');
  assert.equal(runningRecord.cancelRequested, true);
  assert.equal(runningRecord.state, 'pending_reconciliation');
  assert.equal(runningRecord.active, false);
  assert.equal(runningRecord.pendingReconciliation, true);
  assert.equal(runningRecord.inFlight, false);
  assert.equal(runningRecord.replayable, false);
  assert.equal(runningRecord.hasLease, false);
  const completedRecord = record(PROMPT_COMPLETED);
  assert.equal(completedRecord.status, 'completed');
  assert.equal(completedRecord.state, 'pending_reconciliation');
  assert.equal(completedRecord.active, false);
  assert.equal(completedRecord.replayable, false);

  // (c) An unrelated EXISTING target directory is refused and left untouched.
  const existingTarget = join(fixture.root, 'existing-target');
  mkdirSync(existingTarget, { mode: 0o700 });
  writeFileSync(join(existingTarget, 'keep.txt'), 'untouched existing target\n');
  const existingBefore = treeFingerprint(existingTarget);
  expectCode(() => restoreArchive(fixture, archive.archivePath, existingTarget),
    E.TARGET_EXISTS, 'restore into an existing unrelated target');
  assert.deepEqual(treeFingerprint(existingTarget), existingBefore);

  // (d) Single-use preview digest: preview creates nothing; apply restores and
  //     passes the drill; replay of the consumed digest is refused with 409 and
  //     must not mutate the restored target.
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
    'preview-digest replay must not mutate the target');

  t.diagnostic('W676 audit 4: interrupted callback rollback+retry ok; add-table/return-[] seam REFUSED SCHEMA_MISMATCH (w670 gap note stale); 3 outbox rows + 3 prompt rows sealed; 12 collections; existing target untouched; preview replay 409');
});

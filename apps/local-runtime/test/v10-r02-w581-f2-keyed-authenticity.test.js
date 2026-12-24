// V10 R02 — W581-F2 keyed restore-evidence authenticity (additive HMAC layer).
//
// Task R02-W581-F2-KEYED-AUTH. Local-only, keychain-free, synthetic temp
// fixtures only. The SAME owner-supplied backup passphrase is used to derive
// an HKDF-SHA256 subkey (domain-separated label + fresh public salt) that keys
// an HMAC-SHA256 tag on the final receipt. The tag binds the unsigned tip
// receipt, previous receipt hash, archive sha256/backupId, the exact recovery
// report bytes (dataLoss, runtime manifest, account evidence) and the
// runtime-manifest/account-evidence digests. No new credential/keychain/state.
//
// Covered here:
//   1. Correct passphrase verifies; wrong passphrase is refused with
//      ERR_RESTORE_AUTHENTICITY_FAILED; no passphrase => explicit key-required,
//      never authenticated; no passphrase/key material is written to evidence.
//   2. Tampered report-only dataLoss (report+receipt hash chain re-linked) is
//      refused by the keyed HMAC even though the unkeyed SHA-256 chain still
//      verifies; the evaluator blocks it. A stripped keyed claim is explicitly
//      legacy-unkeyed (unverified) and a passphrase-supplied check fails.
//   3. A fully consistent rewrite (DB value + manifest facts + seal + report +
//      receipt hash + mirror) still fails the keyed HMAC and blocks evaluation.
//   4. Tip-receipt field/tag/mirror tamper and cross-target authenticity replay
//      are refused; fresh salts per restore; duplicate-restore/TARGET_EXISTS
//      behaviour and digest/verification side-effect freedom are unchanged.
//
// This advances W581-F2; it does not close it without independent audit.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { migrate, openStore } from '../../../packages/shall-store/src/index.js';
import {
  ensureAccountSecurityState,
  grantAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ISOLATED_RESTORE_AUTHENTICITY_INFO,
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_RECEIPTS_PATH,
  ISOLATED_RESTORE_REPORT_PATH,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  verifyFullDatabaseBackup,
  verifyRestoreAccountEvidence,
  verifyRestoreAuditChain,
  verifyRestoreEvidenceAuthenticity,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql')).sort().map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w684-keyed-authenticity-passphrase-0001';
const WRONG_PASSPHRASE = 'synthetic-w684-wrong-authenticity-passphrase-0002';
const AT = '2026-12-24T00:00:00.000Z';
const T_GRANT = '2026-12-24T00:10:00.000Z';
const BACKUP_ISO = '2026-12-24T09:00:00.000Z';
const RESTORE_ISO = '2026-12-24T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-24T12:00:00.000Z');
const ACCOUNT_ID = 'acc_w684';
const PROJECT_NAME = 'W684_KEYED_AUTH_SENTINEL_PROJECT_NAME';
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]), published: Object.freeze([]),
});
const PROFILE = Object.freeze([
  { path: 'brand.json', bytes: Buffer.from('{"name":"W684_SYNTHETIC_BRAND_SENTINEL"}'), mode: 0o640 },
  { path: 'attachments/note.txt', bytes: Buffer.from('W684_SYNTHETIC_PROFILE_SENTINEL\n'), mode: 0o600 },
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

function writeReceipts(targetDir, receipts) {
  writeFileSync(join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')),
    `${receipts.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

function receiptHash(receipt) {
  const { receiptHash: ignored, ...unsigned } = receipt;
  void ignored;
  return sha256Hex(canonicalJson(unsigned));
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

// Faithful copy of the service's deterministic DB summary (internal helper).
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
    tableCount: tables.length, rowCount, byteCount, tables,
    digest: sha256Hex(canonicalJson(tables.map(({ name, rows, bytes, sha256 }) => ({ name, rows, bytes, sha256 })))),
  };
}

function resealManifest(manifest) {
  const { seal: oldSeal, ...unsigned } = manifest;
  manifest.seal = { ...oldSeal, digest: sha256Hex(canonicalJson(unsigned)) };
  return manifest;
}

// Re-hash the report and re-link the receipt artifact + receipt hash (without
// touching the authenticity tag). Used to show the keyed HMAC refuses an
// otherwise unkeyed-consistent rewrite.
function mutateReportAndRepack(targetDir, mutateReport) {
  const reportPath = join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  mutateReport(report);
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2), 'utf8');
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  receipts[1].artifacts.recoveryReport.sha256 = sha256Hex(reportBytes);
  receipts[1].artifacts.recoveryReport.bytes = reportBytes.length;
  receipts[1].receiptHash = receiptHash(receipts[1]);
  writeFileSync(reportPath, reportBytes);
  writeReceipts(targetDir, receipts);
  return report;
}

function createFixture(t, { ledger = true, label = 'base' } = {}) {
  const root = mkdtempSync(join(tmpdir(), `shall-w684-keyed-${label}-`));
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
  db.exec('BEGIN');
  try {
    db.prepare('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)')
      .run('t_w684', 'w684', 'Synthetic W684 Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run('o_w684', 't_w684', 'Synthetic W684 Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run('w_w684', 'o_w684', 'Synthetic W684 Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u_w684', 't_w684', 'owner@w684.invalid', 'Synthetic W684 Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p_w684_a', 'w_w684', PROJECT_NAME, 'existing', 'active');
    if (ledger) {
      db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
        .run(ACCOUNT_ID, 'u_w684', 'active', AT, AT);
      ensureAccountSecurityState(db, { accountId: ACCOUNT_ID, at: AT });
      grantAccountConsent(db, { accountId: ACCOUNT_ID, actor: 'owner:u_w684', at: T_GRANT });
    }
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  db.exec('COMMIT');
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  return { root, live, outDir, dbPath };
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

function restoreArchive(fixture, archivePath, targetDir) {
  return restoreFullDatabaseBackup({
    archivePath,
    passphrase: PASSPHRASE,
    targetDir,
    liveDataDir: fixture.live,
    confirm: true,
    currentSecurity: SECURITY,
    now: new Date(RESTORE_ISO),
  });
}

function evaluateRestoredEvidence({
  fixture, verified, restored, sourceBefore, planId = 'w684-keyed', passphrase,
}) {
  const targetDir = restored.targetDir;
  const sourceAfter = collectRestoreDrillManifest({
    profileId: 'w684-source',
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
  const targetAfter = collectRestoreDrillManifest({
    profileId: 'w684-target',
    profilePath: targetDir,
    dbPath: join(targetDir, verified.meta.db.targetName),
    rootDir: targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
  const targetBefore = {
    profile: { profileId: 'w684-target', path: targetDir },
    isolated: true, files: [], data: { tables: [] },
  };
  const args = {
    report: readReport(targetDir),
    receipts: readReceipts(targetDir),
    verifiedBackup: verified,
    sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w684-source', targetProfileId: 'w684-target',
    planId, expectedSchema: expectedSchema(), targetDir,
  };
  if (passphrase !== undefined) args.passphrase = passphrase;
  return evaluateServiceRestoreEvidence(args, { now: EVAL_NOW });
}

// ---------------------------------------------------------------------------
// 1. Correct key passes, wrong key fails, no key = explicit unverified
// ---------------------------------------------------------------------------
test('W684-F2-KEYED 1/4 — correct backup passphrase verifies the HMAC over report/manifest/receipt tip/account evidence; wrong key fails; no key is explicitly key-required; no passphrase or derived-key material is stored', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'verify' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'restored-target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);

  // Keyed claim is on the tip (receipt 2) only; historical receipt 1 is
  // unchanged apart from its chain link.
  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(receipts[0], 'authenticity'), false);
  const auth = receipts[1].authenticity;
  assert.deepEqual(Object.keys(auth).sort(), [
    'algorithm', 'canonicalization', 'info', 'kdf', 'salt', 'schema', 'tag', 'version',
  ]);
  assert.equal(auth.schema, 'shall.isolated-full-restore.authenticity.v1');
  assert.equal(auth.version, 1);
  assert.equal(auth.algorithm, 'hmac-sha256');
  assert.equal(auth.kdf, 'hkdf-sha256');
  assert.equal(auth.info, ISOLATED_RESTORE_AUTHENTICITY_INFO);
  assert.equal(auth.canonicalization, 'canonicalJson');
  assert.match(auth.salt, /^[0-9a-f]{64}$/);
  assert.match(auth.tag, /^[0-9a-f]{64}$/);
  assert.equal(receipts[1].receiptHash, receiptHash(receipts[1]));
  assert.equal(receipts[1].runtime.manifestSealDigest, restored.runtimeManifest.seal.digest);

  // Without the passphrase: consistency checks still pass, but the result is
  // NOT accepting (ok:false, authenticated:false) and the explicit status is
  // key-required (W686-F2-F1 strict boundary).
  const noKey = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.consistencyOk, true);
  assert.equal(noKey.authenticated, false);
  assert.equal(noKey.authenticity.ok, false);
  assert.equal(noKey.authenticity.keyed, true);
  assert.equal(noKey.authenticity.status, 'key-required');
  assert.equal(noKey.authenticity.authenticated, false);
  const noKeyAccount = verifyRestoreAccountEvidence({ targetDir });
  assert.equal(noKeyAccount.ok, false);
  assert.equal(noKeyAccount.consistencyOk, true);
  assert.equal(noKeyAccount.authenticity.status, 'key-required');
  const noKeyAuth = verifyRestoreEvidenceAuthenticity({ targetDir });
  assert.equal(noKeyAuth.ok, false);
  assert.equal(noKeyAuth.status, 'key-required');
  const noKeyAdapter = verifyServiceRuntimeManifest(restored.runtimeManifest, {
    targetAfter: collectRestoreDrillManifest({
      profileId: 'w684-target', profilePath: targetDir,
      dbPath: join(targetDir, 'shall-control-center.db'), rootDir: targetDir,
      filePaths: verified.meta.profile.files.map((file) => file.path).sort(), isolated: true,
    }),
  });
  assert.equal(noKeyAdapter.ok, false, 'adapter must not treat keyed evidence as a pass without the key');
  assert.ok(noKeyAdapter.problems.includes('runtime_manifest_authenticity_unverified'));

  // Correct passphrase: keyed HMAC verifies for manifest + account evidence.
  const keyed = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(keyed.ok, true);
  assert.equal(keyed.authenticated, true);
  assert.equal(keyed.authenticity.ok, true);
  assert.equal(keyed.authenticity.status, 'keyed-verified');
  assert.equal(keyed.authenticity.authenticated, true);
  assert.equal(keyed.authenticity.receiptEpoch, 2);
  assert.equal(keyed.authenticity.receiptTipHash, receipts[1].receiptHash);
  assert.equal(keyed.authenticity.reportSha256, receipts[1].artifacts.recoveryReport.sha256);
  const keyedAuth = verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: PASSPHRASE });
  assert.equal(keyedAuth.ok, true);
  assert.equal(keyedAuth.authenticated, true);
  const keyedAccount = verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE });
  assert.equal(keyedAccount.ok, true);
  assert.equal(keyedAccount.authenticated, true);
  assert.equal(keyedAccount.authenticity.status, 'keyed-verified');

  // Wrong passphrase: typed refusal, no secret echoed, no pass.
  const wrongRuntime = expectCode(
    () => verifyRestoreRuntimeManifest({ targetDir, passphrase: WRONG_PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'runtime verifier with wrong passphrase',
  );
  assert.equal(wrongRuntime.message.includes(WRONG_PASSPHRASE), false);
  assert.equal(wrongRuntime.message.includes(PASSPHRASE), false);
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: WRONG_PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'account verifier with wrong passphrase');
  expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: WRONG_PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'authenticity verifier with wrong passphrase');

  // No passphrase, no derived key, no key-check material in any audit file.
  const auditText = readFileSync(join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), 'utf8')
    + readFileSync(join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/')), 'utf8');
  assert.equal(auditText.includes(PASSPHRASE), false, 'backup passphrase must not be written into evidence');
  assert.equal(auditText.includes(WRONG_PASSPHRASE), false);
  assert.equal(auditText.includes('"passphrase"'), false);
  assert.equal(auditText.includes('"derivedKey"'), false);
  assert.equal(auditText.includes('"derived_key"'), false);
  const derivedKey = Buffer.from(hkdfSync(
    'sha256', Buffer.from(PASSPHRASE, 'utf8'), Buffer.from(auth.salt, 'hex'),
    Buffer.from(ISOLATED_RESTORE_AUTHENTICITY_INFO, 'utf8'), 32,
  ));
  assert.equal(auditText.includes(derivedKey.toString('hex')), false, 'derived key hex must not be stored');
  assert.equal(auditText.includes(derivedKey.toString('base64')), false, 'derived key base64 must not be stored');

  // Fresh salt per restore (same archive, new target): different salt + tag.
  const secondTarget = join(fixture.root, 'restored-target-2');
  const second = restoreArchive(fixture, archive.archivePath, secondTarget);
  assert.equal(second.ok, true);
  const secondAuth = readReceipts(secondTarget)[1].authenticity;
  assert.notEqual(secondAuth.salt, auth.salt);
  assert.notEqual(secondAuth.tag, auth.tag);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: secondTarget, passphrase: PASSPHRASE }).authenticated, true);

  // Verification is side-effect free: evidence bytes/tip hash unchanged.
  const before = treeFingerprint(targetDir);
  verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(captureError(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: WRONG_PASSPHRASE }))?.code,
    E.AUTHENTICITY_FAILED);
  assert.deepEqual(treeFingerprint(targetDir), before, 'verification must not rewrite the target');
  assert.deepEqual(readReceipts(targetDir)[1], receipts[1]);
  t.diagnostic('W684 keyed 1: correct pass=keyed-verified (manifest+account); no key=key-required; wrong pass=AUTHENTICITY_FAILED; no passphrase/derived key in evidence; fresh salt per restore');
});

// ---------------------------------------------------------------------------
// 2. Report-only dataLoss rewrite + legacy downgrade
// ---------------------------------------------------------------------------
test('W684-F2-KEYED 2/4 — re-linked report-only dataLoss rewrite passes only the unkeyed consistency checks; the keyed HMAC refuses it and the evaluator blocks; legacy unkeyed evidence is explicit unverified only', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'report-only' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const cleanTarget = join(fixture.root, 'clean-target');
  const clean = restoreArchive(fixture, archive.archivePath, cleanTarget);
  assert.equal(clean.ok, true);

  // Clean keyed evaluation passes with 0 blockers when the passphrase is given.
  const cleanSourceBefore = collectRestoreDrillManifest({
    profileId: 'w684-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath,
    rootDir: fixture.live, filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
  const cleanEval = evaluateRestoredEvidence({
    fixture, verified, restored: clean, sourceBefore: cleanSourceBefore,
    planId: 'w684-clean', passphrase: PASSPHRASE,
  });
  assert.equal(cleanEval.report.verdict, 'pass', JSON.stringify(cleanEval.report.blockers));
  assert.equal(cleanEval.report.blockers.length, 0);
  assert.equal(cleanEval.report.authenticity.status, 'keyed-verified');
  assert.equal(cleanEval.report.authenticity.authenticated, true);

  // Legacy variant: strip the keyed claim from the tip and re-hash the receipt.
  // The SHA-256 consistency chain still verifies and is explicitly labelled
  // legacy-unkeyed / unauthenticated.
  const legacyPath = join(fixture.root, 'legacy-target');
  const legacyRestored = restoreArchive(fixture, archive.archivePath, legacyPath);
  assert.equal(legacyRestored.ok, true);
  const legacyDir = legacyRestored.targetDir;
  const legacyReceipts = readReceipts(legacyDir);
  delete legacyReceipts[1].authenticity;
  legacyReceipts[1].receiptHash = receiptHash(legacyReceipts[1]);
  writeReceipts(legacyDir, legacyReceipts);
  const legacy = verifyRestoreRuntimeManifest({ targetDir: legacyDir });
  assert.equal(legacy.ok, false, 'legacy-unkeyed metadata is never an accepting result');
  assert.equal(legacy.consistencyOk, true);
  assert.equal(legacy.authenticated, false);
  assert.equal(legacy.authenticity.keyed, false);
  assert.equal(legacy.authenticity.status, 'legacy-unkeyed');
  assert.equal(legacy.authenticity.authenticated, false);
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir: legacyDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_UNKEYED, 'passphrase-supplied verification of legacy evidence fails closed');
  const legacyEval = evaluateRestoredEvidence({
    fixture, verified, restored: legacyRestored, sourceBefore: cleanSourceBefore,
    planId: 'w684-legacy', passphrase: undefined,
  });
  assert.equal(legacyEval.report.verdict, 'blocked',
    'legacy-unkeyed without a key is explicit but never a pass verdict');
  assert.ok(legacyEval.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'));
  assert.equal(legacyEval.report.authenticity.status, 'legacy-unkeyed');
  assert.equal(legacyEval.report.authenticity.authenticated, false);
  const legacyKeyedEval = evaluateRestoredEvidence({
    fixture, verified, restored: legacyRestored, sourceBefore: cleanSourceBefore,
    planId: 'w684-legacy-keyed', passphrase: PASSPHRASE,
  });
  assert.equal(legacyKeyedEval.report.verdict, 'blocked');
  assert.ok(legacyKeyedEval.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'));

  // Report-only dataLoss rewrite + re-linked report/receipt hashes, no DB change.
  const liedPath = join(fixture.root, 'report-lie-target');
  const liedRestored = restoreArchive(fixture, archive.archivePath, liedPath);
  assert.equal(liedRestored.ok, true);
  const liedDir = liedRestored.targetDir;
  const liedReport = mutateReportAndRepack(liedDir, (report) => {
    const loss = report.dataComparison.dataLoss;
    loss.rows = loss.intentionalRows + 7;
    loss.unintendedRows = 7;
  });
  assert.equal(liedReport.dataComparison.dataLoss.unintendedRows, 7);
  assert.equal(liedReport.dataComparison.dataLoss.rows,
    liedReport.dataComparison.dataLoss.intentionalRows + liedReport.dataComparison.dataLoss.unintendedRows);

  assert.equal(verifyRestoreAuditChain({ targetDir: liedDir }).ok, true,
    'unkeyed receipt chain is consistent again after the rewrite');
  const consistency = verifyRestoreRuntimeManifest({ targetDir: liedDir });
  assert.equal(consistency.ok, false, 'unauthenticated evidence is not an accepting result');
  assert.equal(consistency.consistencyOk, true,
    'unkeyed SHA-256 consistency checker still does not re-derive report-only dataLoss');
  assert.equal(consistency.authenticated, false);
  assert.equal(consistency.authenticity.status, 'key-required');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir: liedDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'keyed authenticity refuses the report-only dataLoss lie');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir: liedDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'keyed account-evidence check refuses the report-only dataLoss lie');

  const liedEval = evaluateRestoredEvidence({
    fixture, verified, restored: liedRestored, sourceBefore: cleanSourceBefore,
    planId: 'w684-report-lie', passphrase: PASSPHRASE,
  });
  assert.equal(liedEval.report.verdict, 'blocked');
  assert.ok(liedEval.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'));
  assert.equal(liedEval.report.authenticity.authenticated, false);
  assert.ok(liedEval.report.authenticity.errorCode === E.AUTHENTICITY_FAILED
    || liedEval.report.authenticity.status === 'failed');
  const noKeyLiedEval = evaluateRestoredEvidence({
    fixture, verified, restored: liedRestored, sourceBefore: cleanSourceBefore,
    planId: 'w684-report-lie-no-key', passphrase: undefined,
  });
  assert.equal(noKeyLiedEval.report.verdict, 'blocked',
    'keyed evidence without a passphrase must block, never pass');
  assert.ok(noKeyLiedEval.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'));

  // DB untouched by the report-only rewrite.
  const db = new DatabaseSync(join(liedDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT name FROM projects WHERE id = ?').get('p_w684_a').name, PROJECT_NAME);
  } finally { db.close(); }

  // Downgrade after the lie: strip authenticity from the re-linked tip. This
  // yields legacy-unkeyed evidence; with a passphrase the evaluator still
  // blocks (no false pass), without one it is explicitly unverified legacy.
  const downgraded = readReceipts(liedDir);
  delete downgraded[1].authenticity;
  downgraded[1].receiptHash = receiptHash(downgraded[1]);
  writeReceipts(liedDir, downgraded);
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir: liedDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_UNKEYED, 'keyed verification refuses the stripped authenticity downgrade');
  const downgradedKeyedEval = evaluateRestoredEvidence({
    fixture, verified, restored: liedRestored, sourceBefore: cleanSourceBefore,
    planId: 'w684-report-lie-downgraded', passphrase: PASSPHRASE,
  });
  assert.equal(downgradedKeyedEval.report.verdict, 'blocked');
  assert.equal(downgradedKeyedEval.report.authenticity.status, 'legacy-unkeyed');
  t.diagnostic('W684 keyed 2: clean pass=keyed-verified 0 blockers; report-only dataLoss rewrite=AUTHENTICITY_FAILED and evaluator blocked; legacy-unkeyed explicit unauthenticated; passphrase-supplied legacy refused; downgrade blocked');
});

// ---------------------------------------------------------------------------
// 3. Fully consistent rewrite still rejected by the keyed HMAC
// ---------------------------------------------------------------------------
test('W684-F2-KEYED 3/4 — a fully consistent rewrite (DB value + manifest facts + SHA-256 seal + report + receipt hash + digest mirror) is refused by the keyed HMAC and blocked by the evaluator', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'consistent-rewrite' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'restored-target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectRestoreDrillManifest({
    profileId: 'w684-source', profilePath: realpathSync(fixture.live), dbPath: fixture.dbPath,
    rootDir: fixture.live, filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });

  const dbPath = join(targetDir, 'shall-control-center.db');
  const replacement = ('W684_CONSISTENT_REWRITE_SENTINEL_' + 'X'.repeat(80)).slice(0, PROJECT_NAME.length);
  assert.equal(replacement.length, PROJECT_NAME.length);
  assert.notEqual(replacement, PROJECT_NAME);
  const db = new DatabaseSync(dbPath);
  let summary;
  try {
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(replacement, 'p_w684_a');
    summary = databaseSummaryFromDb(db);
  } finally { db.close(); }

  const rewrittenReport = mutateReportAndRepack(targetDir, (report) => {
    const state = report.runtimeManifest.restoredState;
    state.tableCount = summary.tableCount;
    state.rowCount = summary.rowCount;
    state.byteCount = summary.byteCount;
    state.tablesDigest = summary.digest;
    state.tables = summary.tables;
    resealManifest(report.runtimeManifest);
    report.runtimeSnapshot.sealDigest = report.runtimeManifest.seal.digest;
  });
  // Update the receipt manifestSealDigest mirror and re-hash the receipt so the
  // rewrite is fully consistent with the report's resealed manifest.
  const receipts = readReceipts(targetDir);
  receipts[1].runtime.manifestSealDigest = rewrittenReport.runtimeManifest.seal.digest;
  receipts[1].receiptHash = receiptHash(receipts[1]);
  writeReceipts(targetDir, receipts);

  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true,
    'unkeyed receipt chain verifies after the fully consistent rewrite');
  const unkeyed = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(unkeyed.ok, false, 'unauthenticated metadata is never an accepting result');
  assert.equal(unkeyed.consistencyOk, true,
    'unkeyed manifest/facts re-derivation is still internally consistent after the fully consistent rewrite');
  assert.equal(unkeyed.authenticated, false);
  assert.equal(unkeyed.authenticity.status, 'key-required');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'keyed HMAC refuses the fully consistent rewrite');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'keyed account evidence refuses the fully consistent rewrite');

  const keyedEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w684-consistent-rewrite', passphrase: PASSPHRASE,
  });
  assert.equal(keyedEval.report.verdict, 'blocked');
  assert.ok(keyedEval.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'));
  assert.ok(countBlockers(keyedEval.report).data_row_hash_mismatch >= 1,
    'the source-baseline data check still sees the rewritten row too');
  const noKeyEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w684-consistent-rewrite-no-key',
  });
  assert.equal(noKeyEval.report.verdict, 'blocked');
  assert.ok(noKeyEval.report.blockers.some((blocker) => blocker.code === 'restore_authenticity_unverified'));

  const rewrittenDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(rewrittenDb.prepare('SELECT name FROM projects WHERE id = ?').get('p_w684_a').name, replacement);
  } finally { rewrittenDb.close(); }
  t.diagnostic('W684 keyed 3: fully consistent unkeyed rewrite still passes SHA-256 consistency; keyed HMAC -> AUTHENTICITY_FAILED; evaluator blocked (restore_authenticity_unverified + data_row_hash_mismatch)');
});

// ---------------------------------------------------------------------------
// 4. Tip receipt/tag/mirror tamper, cross-target replay, duplicate restore
// ---------------------------------------------------------------------------
test('W684-F2-KEYED 4/4 — tampering the tip receipt, tag, mirror or replaying another target authenticity claim is refused; duplicate restore and target-state/digest behaviour is unchanged', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'tip-tamper' });
  const archive = createArchive(fixture);
  const targetA = join(fixture.root, 'target-a');
  const targetB = join(fixture.root, 'target-b');
  const restoredA = restoreArchive(fixture, archive.archivePath, targetA);
  const restoredB = restoreArchive(fixture, archive.archivePath, targetB);
  assert.equal(restoredA.ok, true);
  assert.equal(restoredB.ok, true);

  const copy = (name) => {
    const dir = join(fixture.root, name);
    cpSync(targetA, dir, { recursive: true });
    return dir;
  };

  // Tag-only tamper with a re-hashed receipt: the hash chain is consistent but
  // the HMAC fails with the correct passphrase.
  {
    const dir = copy('tag-tamper');
    const rows = readReceipts(dir);
    rows[1].authenticity.tag = (rows[1].authenticity.tag[0] === '0' ? '1' : '0') + rows[1].authenticity.tag.slice(1);
    rows[1].receiptHash = receiptHash(rows[1]);
    writeReceipts(dir, rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'tampered tag with re-hashed receipt');
    assert.equal(verifyRestoreRuntimeManifest({ targetDir: dir }).authenticity.status, 'key-required');
  }

  // Tip receipt field tamper + re-hash: tag covers the unsigned receipt too.
  {
    const dir = copy('receipt-field-tamper');
    const rows = readReceipts(dir);
    rows[1].dataLoss.unintendedRows += 1;
    rows[1].receiptHash = receiptHash(rows[1]);
    writeReceipts(dir, rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'tampered tip receipt field with re-hashed receipt');
  }

  // Report/manifest mirror mismatch with an otherwise valid chain: refused.
  {
    const dir = copy('mirror-tamper');
    const report = readReport(dir);
    report.runtimeSnapshot.sealDigest = '0'.repeat(64);
    const reportBytes = Buffer.from(JSON.stringify(report, null, 2), 'utf8');
    const rows = readReceipts(dir);
    rows[1].artifacts.recoveryReport.sha256 = sha256Hex(reportBytes);
    rows[1].artifacts.recoveryReport.bytes = reportBytes.length;
    rows[1].receiptHash = receiptHash(rows[1]);
    writeFileSync(join(dir, ...ISOLATED_RESTORE_REPORT_PATH.split('/')), reportBytes);
    writeReceipts(dir, rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    const mirrorConsistency = verifyRestoreRuntimeManifest({ targetDir: dir });
    assert.equal(mirrorConsistency.ok, false,
      'keyed metadata without a passphrase is never an accepting result');
    assert.equal(mirrorConsistency.consistencyOk, true,
      'a report-only mirror edit stays internally consistent for the unkeyed SHA-256 chain');
    assert.equal(mirrorConsistency.authenticity.status, 'key-required');
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'report runtimeSnapshot tamper breaks the keyed report binding');
  }
  {
    const dir = copy('mirror-only-tamper');
    const rows = readReceipts(dir);
    rows[1].runtime.manifestSealDigest = 'f'.repeat(64);
    rows[1].receiptHash = receiptHash(rows[1]);
    writeReceipts(dir, rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    const err = captureError(() => verifyRestoreRuntimeManifest({ targetDir: dir }));
    assert.equal(err?.code, E.AUTHENTICITY_TAMPERED,
      'the keyed claim binds the receipt manifestSealDigest mirror to the report');
  }

  // Cross-target authenticity replay: copy targetB's authenticity block into
  // targetA's tip receipt (re-hashing A's receipt). The tag verifies against B's
  // unsigned receipt, not A's, so it must fail.
  {
    const dir = copy('replay-authenticity');
    const rows = readReceipts(dir);
    rows[1].authenticity = readReceipts(targetB)[1].authenticity;
    rows[1].receiptHash = receiptHash(rows[1]);
    writeReceipts(dir, rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'authenticity block replayed from another restore target');
  }

  // Authenticity claim placed on the wrong receipt: refused structurally.
  {
    const dir = copy('wrong-receipt');
    const rows = readReceipts(dir);
    rows[0].authenticity = rows[1].authenticity;
    delete rows[1].authenticity;
    rows[0].receiptHash = receiptHash(rows[0]);
    rows[1].previousHash = rows[0].receiptHash;
    rows[1].receiptHash = receiptHash(rows[1]);
    writeReceipts(dir, rows);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: dir }),
      E.AUTHENTICITY_TAMPERED, 'authenticity must be exactly on the receipt-chain tip');
  }

  // Duplicate restore into the existing target is still TARGET_EXISTS and
  // leaves the target byte-identical (replay/digest behaviour unchanged).
  const before = treeFingerprint(targetA);
  expectCode(() => restoreArchive(fixture, archive.archivePath, targetA), E.TARGET_EXISTS,
    'second restore into an existing keyed target');
  assert.deepEqual(treeFingerprint(targetA), before, 'refused duplicate restore must not alter the target');
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: targetA, passphrase: PASSPHRASE }).authenticated, true);
  assert.equal(readReceipts(targetA)[1].authenticity.salt !== readReceipts(targetB)[1].authenticity.salt, true);
  t.diagnostic('W684 keyed 4: tag/tip-field/mirror tamper + cross-target authenticity replay + wrong-receipt claim refused; duplicate restore TARGET_EXISTS, target unchanged, distinct salt per target');
});

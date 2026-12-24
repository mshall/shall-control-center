// V10 R02 — W581-F2 strict no-key / legacy-unkeyed authenticity boundary.
//
// Task R02-W581-F2-STRICT-AUTH (w687). Local-only, keychain-free, synthetic
// temp fixtures only. Closes W686-F2-F1: unauthenticated restore metadata is
// never an accepting result.
//
// New semantics verified by this focused fixture:
//   - keyed evidence without a passphrase: raw verifiers return ok:false with
//     consistencyOk:true + authenticity.status:'key-required' (never ok:true);
//     adapter omits runtime/account evidence; evaluator verdict is blocked.
//   - a keyed claim stripped + re-hashed: explicit 'legacy-unkeyed' status is
//     retained for honest visibility, but raw/adapter/evaluator results are
//     false/blocked (no pass, no 0-blocker verdict) both with and without a key.
//   - correct backup passphrase: raw verifiers, adapter and evaluator PASS
//     with `authenticated === true` / 'keyed-verified' and 0 blockers.
//   - no passphrase, derived key or key-check material is stored or returned.
//
// W581-F2 remains OPEN pending independent audit; W686-F2-F1 is a Low residual
// boundary and this is a BUILT/VERIFIED_TEST worker result only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, hkdfSync } from 'node:crypto';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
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
  verifyRestoreEvidenceAuthenticity,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import {
  collectRestoreDrillManifest,
  evaluateServiceRestoreEvidence,
  verifyServiceAccountEvidence,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql')).sort().map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w687-strict-auth-passphrase-0001';
const AT = '2026-12-24T00:00:00.000Z';
const T_GRANT = '2026-12-24T00:10:00.000Z';
const BACKUP_ISO = '2026-12-24T09:00:00.000Z';
const RESTORE_ISO = '2026-12-24T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-24T12:00:00.000Z');
const ACCOUNT_ID = 'acc_w687';
const PROJECT_NAME = 'W687_STRICT_AUTH_SENTINEL_PROJECT_NAME';
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]), published: Object.freeze([]),
});
const PROFILE = Object.freeze([
  { path: 'brand.json', bytes: Buffer.from('{"name":"W687_SYNTHETIC_BRAND_SENTINEL"}'), mode: 0o640 },
  { path: 'attachments/note.txt', bytes: Buffer.from('W687_SYNTHETIC_PROFILE_SENTINEL\n'), mode: 0o600 },
]);

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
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

function reportPath(targetDir) {
  return join(targetDir, ...ISOLATED_RESTORE_REPORT_PATH.split('/'));
}

function receiptsPath(targetDir) {
  return join(targetDir, ...ISOLATED_RESTORE_RECEIPTS_PATH.split('/'));
}

function readReport(targetDir) {
  return JSON.parse(readFileSync(reportPath(targetDir), 'utf8'));
}

function readReceipts(targetDir) {
  return readFileSync(receiptsPath(targetDir), 'utf8')
    .trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function writeReceipts(targetDir, receipts) {
  writeFileSync(receiptsPath(targetDir), `${receipts.map((row) => JSON.stringify(row)).join('\n')}\n`);
}

function receiptHash(receipt) {
  const { receiptHash: ignored, ...unsigned } = receipt;
  void ignored;
  return sha256Hex(canonicalJson(unsigned));
}

function hasBlocker(report, code) {
  return Array.isArray(report.blockers)
    && report.blockers.some((blocker) => String(blocker.code).endsWith(code));
}

function blockerWithCode(report, code) {
  return Array.isArray(report.blockers)
    ? report.blockers.find((blocker) => String(blocker.code).endsWith(code))
    : undefined;
}

function derivedKey(salt) {
  return Buffer.from(hkdfSync(
    'sha256', Buffer.from(PASSPHRASE, 'utf8'), Buffer.from(salt, 'hex'),
    Buffer.from(ISOLATED_RESTORE_AUTHENTICITY_INFO, 'utf8'), 32,
  ));
}

function createFixture(t, { label = 'base' } = {}) {
  const root = mkdtempSync(join(tmpdir(), `shall-w687-strict-auth-${label}-`));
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
      .run('t_w687', 'w687', 'Synthetic W687 Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run('o_w687', 't_w687', 'Synthetic W687 Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run('w_w687', 'o_w687', 'Synthetic W687 Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u_w687', 't_w687', 'owner@w687.invalid', 'Synthetic W687 Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run('p_w687_a', 'w_w687', PROJECT_NAME, 'existing', 'active');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run(ACCOUNT_ID, 'u_w687', 'active', AT, AT);
    ensureAccountSecurityState(db, { accountId: ACCOUNT_ID, at: AT });
    grantAccountConsent(db, { accountId: ACCOUNT_ID, actor: 'owner:u_w687', at: T_GRANT });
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

function collectSourceManifest(fixture, verified) {
  return collectRestoreDrillManifest({
    profileId: 'w687-source',
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
}

function collectTargetManifest(targetDir, verified) {
  return collectRestoreDrillManifest({
    profileId: 'w687-target',
    profilePath: targetDir,
    dbPath: join(targetDir, verified.meta.db.targetName),
    rootDir: targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
}

function evaluateRestoredEvidence({
  fixture, verified, restored, sourceBefore, planId = 'w687-strict', passphrase,
}) {
  const targetDir = restored.targetDir;
  const sourceAfter = collectSourceManifest(fixture, verified);
  const targetAfter = collectTargetManifest(targetDir, verified);
  const targetBefore = {
    profile: { profileId: 'w687-target', path: targetDir },
    isolated: true, files: [], data: { tables: [] },
  };
  const args = {
    report: readReport(targetDir),
    receipts: readReceipts(targetDir),
    verifiedBackup: verified,
    sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w687-source', targetProfileId: 'w687-target',
    planId, expectedSchema: expectedSchema(), targetDir,
  };
  if (passphrase !== undefined) args.passphrase = passphrase;
  return evaluateServiceRestoreEvidence(args, { now: EVAL_NOW });
}

// ---------------------------------------------------------------------------
// 1. Keyed evidence without a passphrase: key-required, never a pass.
//    Correct passphrase: raw verifier + adapter + evaluator all pass.
// ---------------------------------------------------------------------------
test('W687-F2-STRICT 1/2 — keyed evidence without a passphrase is key-required and blocked at every layer; the correct backup passphrase verifies and passes with zero blockers; no passphrase/derived key is stored or returned', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'keyed' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectSourceManifest(fixture, verified);
  const descriptor = readReceipts(targetDir)[1].authenticity;
  assert.match(descriptor.salt, /^[0-9a-f]{64}$/);
  assert.match(descriptor.tag, /^[0-9a-f]{64}$/);

  // Raw authenticity API: keyed evidence without a key is key-required.
  const authNoKey = verifyRestoreEvidenceAuthenticity({ targetDir });
  assert.equal(authNoKey.ok, false);
  assert.equal(authNoKey.keyed, true);
  assert.equal(authNoKey.authenticated, false);
  assert.equal(authNoKey.status, 'key-required');

  // Raw authoritative verifiers now fail closed on unauthenticated metadata:
  // consistency checks still report consistencyOk, but ok is false.
  const runtimeNoKey = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(runtimeNoKey.ok, false, 'no-key keyed runtime manifest must not be an accepting result');
  assert.equal(runtimeNoKey.consistencyOk, true);
  assert.equal(runtimeNoKey.authenticated, false);
  assert.equal(runtimeNoKey.authenticity.ok, false);
  assert.equal(runtimeNoKey.authenticity.keyed, true);
  assert.equal(runtimeNoKey.authenticity.status, 'key-required');
  const accountNoKey = verifyRestoreAccountEvidence({ targetDir });
  assert.equal(accountNoKey.ok, false, 'no-key keyed account evidence must not be an accepting result');
  assert.equal(accountNoKey.consistencyOk, true);
  assert.equal(accountNoKey.authenticated, false);
  assert.equal(accountNoKey.authenticity.status, 'key-required');

  // Adapter: unauthenticated runtime/account evidence is omitted + flagged.
  const targetAfter = collectTargetManifest(targetDir, verified);
  const adapterRuntimeNoKey = verifyServiceRuntimeManifest(restored.runtimeManifest, { targetAfter, targetDir });
  assert.equal(adapterRuntimeNoKey.ok, false);
  assert.ok(adapterRuntimeNoKey.problems.includes('runtime_manifest_authenticity_unverified'));
  assert.equal(adapterRuntimeNoKey.runtime, null);
  assert.equal(adapterRuntimeNoKey.authenticity.status, 'key-required');
  const report = readReport(targetDir);
  const sourceAfter = collectSourceManifest(fixture, verified);
  const adapterAccountNoKey = verifyServiceAccountEvidence(report, {
    sourceBefore, sourceAfter, targetAfter, targetDir,
  });
  assert.equal(adapterAccountNoKey.ok, false);
  assert.ok(adapterAccountNoKey.problems.includes('account_evidence_authenticity_unverified'));
  assert.equal(adapterAccountNoKey.sourceAccount, null);
  assert.equal(adapterAccountNoKey.authenticity.status, 'key-required');

  // Evaluator: no-key keyed evidence is blocked with a single authenticity
  // blocker (plus the omitted runtime/account evidence blockers as applicable).
  const evalNoKey = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w687-keyed-no-key',
  });
  assert.equal(evalNoKey.report.verdict, 'blocked');
  assert.equal(evalNoKey.report.ok, false);
  assert.ok(hasBlocker(evalNoKey.report, 'restore_authenticity_unverified'));
  assert.equal(blockerWithCode(evalNoKey.report, 'restore_authenticity_unverified').authenticityStatus, 'key-required');
  assert.equal(evalNoKey.report.authenticity.status, 'key-required');
  assert.equal(evalNoKey.report.authenticity.authenticated, false);

  // Correct passphrase: all three verification layers verify and the evaluator
  // passes with zero blockers.
  const runtimeKeyed = verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE });
  assert.equal(runtimeKeyed.ok, true);
  assert.equal(runtimeKeyed.consistencyOk, true);
  assert.equal(runtimeKeyed.authenticated, true);
  assert.equal(runtimeKeyed.authenticity.status, 'keyed-verified');
  const accountKeyed = verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE });
  assert.equal(accountKeyed.ok, true);
  assert.equal(accountKeyed.authenticated, true);
  assert.equal(accountKeyed.authenticity.status, 'keyed-verified');
  const authKeyed = verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: PASSPHRASE });
  assert.equal(authKeyed.ok, true);
  assert.equal(authKeyed.authenticated, true);
  assert.equal(authKeyed.status, 'keyed-verified');
  const adapterRuntimeKeyed = verifyServiceRuntimeManifest(restored.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterRuntimeKeyed.ok, true);
  assert.equal(adapterRuntimeKeyed.authenticity.authenticated, true);
  const adapterAccountKeyed = verifyServiceAccountEvidence(report, {
    sourceBefore, sourceAfter, targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterAccountKeyed.ok, true);
  assert.equal(adapterAccountKeyed.authenticity.authenticated, true);
  const evalKeyed = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w687-keyed-correct', passphrase: PASSPHRASE,
  });
  assert.equal(evalKeyed.report.verdict, 'pass', JSON.stringify(evalKeyed.report.blockers));
  assert.equal(evalKeyed.report.blockers.length, 0);
  assert.equal(evalKeyed.report.authenticity.status, 'keyed-verified');
  assert.equal(evalKeyed.report.authenticity.authenticated, true);

  // No passphrase / derived key / key-check material is stored or returned.
  const auditText = readFileSync(reportPath(targetDir), 'utf8') + readFileSync(receiptsPath(targetDir), 'utf8');
  assert.equal(auditText.includes(PASSPHRASE), false);
  assert.equal(auditText.includes('"passphrase"'), false);
  assert.equal(auditText.includes('"derivedKey"'), false);
  const key = derivedKey(descriptor.salt);
  try {
    assert.equal(auditText.includes(key.toString('hex')), false);
    assert.equal(auditText.includes(key.toString('base64')), false);
    for (const result of [runtimeKeyed, accountKeyed, authKeyed, evalKeyed, evalNoKey]) {
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(PASSPHRASE), false);
      assert.equal(serialized.includes(key.toString('hex')), false);
      assert.equal(serialized.includes(key.toString('base64')), false);
    }
  } finally {
    key.fill(0);
  }
});

// ---------------------------------------------------------------------------
// 2. Strip the keyed claim -> explicit legacy-unkeyed, blocked without a key;
//    a supplied passphrase is refused with ERR_RESTORE_AUTHENTICITY_UNKEYED.
// ---------------------------------------------------------------------------
test('W687-F2-STRICT 2/2 — a stripped keyed claim is explicit legacy-unkeyed and blocked without a key at every layer; a supplied passphrase refuses it; legacy visibility stays honest but is never a pass', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'legacy' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectSourceManifest(fixture, verified);

  // Baseline before stripping: keyed no-key evaluation is already blocked.
  const beforeStrip = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w687-before-strip',
  });
  assert.equal(beforeStrip.report.verdict, 'blocked');
  assert.equal(beforeStrip.report.authenticity.status, 'key-required');

  // Attacker strips the keyed claim from the tip and re-hashes the receipt.
  const receipts = readReceipts(targetDir);
  assert.equal(Object.hasOwn(receipts[1], 'authenticity'), true);
  delete receipts[1].authenticity;
  receipts[1].receiptHash = receiptHash(receipts[1]);
  writeReceipts(targetDir, receipts);

  // Raw authenticity API: explicit legacy status, never ok/authenticated.
  for (const options of [{}, { passphrase: PASSPHRASE }]) {
    const auth = verifyRestoreEvidenceAuthenticity({ targetDir, ...options });
    assert.equal(auth.ok, false);
    assert.equal(auth.keyed, false);
    assert.equal(auth.authenticated, false);
    assert.equal(auth.status, 'legacy-unkeyed');
  }

  // Raw authoritative verifiers without a key: consistencyOk true, ok false,
  // explicit legacy-unkeyed status retained for visibility.
  const runtimeNoKey = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(runtimeNoKey.ok, false, 'legacy-unkeyed runtime metadata must not be an accepting result');
  assert.equal(runtimeNoKey.consistencyOk, true);
  assert.equal(runtimeNoKey.authenticated, false);
  assert.equal(runtimeNoKey.authenticity.keyed, false);
  assert.equal(runtimeNoKey.authenticity.status, 'legacy-unkeyed');
  assert.equal(runtimeNoKey.authenticity.authenticated, false);
  const accountNoKey = verifyRestoreAccountEvidence({ targetDir });
  assert.equal(accountNoKey.ok, false, 'legacy-unkeyed account evidence must not be an accepting result');
  assert.equal(accountNoKey.consistencyOk, true);
  assert.equal(accountNoKey.authenticated, false);
  assert.equal(accountNoKey.authenticity.status, 'legacy-unkeyed');

  // Supplying a passphrase explicitly refuses legacy evidence.
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_UNKEYED, 'runtime verifier refuses legacy evidence with a supplied passphrase');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_UNKEYED, 'account verifier refuses legacy evidence with a supplied passphrase');

  // Adapter: legacy-unkeyed evidence without a key is unverified/omitted.
  const targetAfter = collectTargetManifest(targetDir, verified);
  const adapterRuntimeNoKey = verifyServiceRuntimeManifest(restored.runtimeManifest, { targetAfter, targetDir });
  assert.equal(adapterRuntimeNoKey.ok, false);
  assert.ok(adapterRuntimeNoKey.problems.includes('runtime_manifest_authenticity_unverified'));
  assert.equal(adapterRuntimeNoKey.runtime, null);
  assert.equal(adapterRuntimeNoKey.authenticity.status, 'legacy-unkeyed');
  const report = readReport(targetDir);
  const sourceAfter = collectSourceManifest(fixture, verified);
  const adapterAccountNoKey = verifyServiceAccountEvidence(report, {
    sourceBefore, sourceAfter, targetAfter, targetDir,
  });
  assert.equal(adapterAccountNoKey.ok, false);
  assert.ok(adapterAccountNoKey.problems.includes('account_evidence_authenticity_unverified'));
  assert.equal(adapterAccountNoKey.sourceAccount, null);
  assert.equal(adapterAccountNoKey.authenticity.status, 'legacy-unkeyed');

  // Evaluator: legacy-unkeyed without a key is blocked (no pass, no
  // 0-blocker verdict) and explicitly carries the legacy status.
  const evalNoKey = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w687-legacy-no-key',
  });
  assert.equal(evalNoKey.report.verdict, 'blocked');
  assert.equal(evalNoKey.report.ok, false);
  assert.notEqual(evalNoKey.report.blockers.length, 0);
  assert.ok(hasBlocker(evalNoKey.report, 'restore_authenticity_unverified'));
  assert.equal(blockerWithCode(evalNoKey.report, 'restore_authenticity_unverified').authenticityStatus, 'legacy-unkeyed');
  assert.equal(evalNoKey.report.authenticity.status, 'legacy-unkeyed');
  assert.equal(evalNoKey.report.authenticity.authenticated, false);

  // Evaluator with a passphrase: still blocked, legacy status still visible.
  const evalKeyed = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w687-legacy-keyed', passphrase: PASSPHRASE,
  });
  assert.equal(evalKeyed.report.verdict, 'blocked');
  assert.ok(hasBlocker(evalKeyed.report, 'restore_authenticity_unverified'));
  assert.equal(evalKeyed.report.authenticity.status, 'legacy-unkeyed');
  assert.equal(evalKeyed.report.authenticity.authenticated, false);
});

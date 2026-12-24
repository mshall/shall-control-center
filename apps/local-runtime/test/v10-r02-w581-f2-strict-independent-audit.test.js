// V10 R02 — W581-F2 strict authenticity boundary: INDEPENDENT AUDIT (w690).
//
// Task R02-W581-F2-STRICT-AUDIT. Independent audit of w687 58cc08f3 against
// base 60a1a219. Local-only, keychain-free, synthetic temp fixtures only.
//
// The fixture, seed rows, timestamps, canonical JSON, receipt hash and
// HKDF/HMAC recomputation below are written from the documented service
// contract (not copied from the worker's test helpers) so that the audit can
// disagree with the implementation instead of mirroring it.
//
// Asserted strict boundary (W686-F2-F1):
//   - verifyRestoreRuntimeManifest / verifyRestoreAccountEvidence: ok is true
//     only when authenticity.authenticated === true; without a key they return
//     ok:false, consistencyOk:true, authenticated:false and explicit
//     key-required / legacy-unkeyed status.
//   - verifyServiceRuntimeManifest / verifyServiceAccountEvidence reject ANY
//     authenticated !== true, omit the evidence and flag the unverified
//     authenticity problem.
//   - evaluateServiceRestoreEvidence always requires authenticated === true;
//     legacy-unkeyed without a key is blocked with exactly one
//     restore_authenticity_unverified blocker (plus any other honest blockers),
//     never a pass and never a zero-blocker report.
//   - correct key: raw verifiers, adapters, evaluator and v7 apply pass with
//     zero blockers; wrong key, relinked report-only tamper and a fully
//     consistent rewrite are refused; the key is never stored or echoed.
//   - documented residual boundaries: symmetric HMAC (a passphrase holder can
//     re-tag), and a stripped claim is indistinguishable from genuine legacy
//     evidence to a no-key verifier (both now fail closed).

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import {
  chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { migrate, openStore } from '../../../packages/shall-store/src/index.js';
import {
  ensureAccountSecurityState, grantAccountConsent,
} from '../../../packages/shall-product/src/accountSecurity.js';
import {
  ISOLATED_RESTORE_AUTHENTICITY_DOMAIN,
  ISOLATED_RESTORE_AUTHENTICITY_INFO,
  ISOLATED_RESTORE_AUTHENTICITY_SCHEMA,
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
  verifyServiceAccountEvidence,
  verifyServiceRuntimeManifest,
} from '../src/restoreEvidenceAdapter.js';
import { createV7RestoreCoordinator } from '../src/v7RestoreWiring.js';

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql'))
  .sort()
  .map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = MIGRATIONS.length;

const PASSPHRASE = 'w690-f2-strict-audit-synthetic-passphrase-2026-12-24';
const WRONG_PASSPHRASE = 'w690-f2-strict-audit-wrong-synthetic-passphrase-0000';
const AT = '2026-12-24T01:00:00.000Z';
const T_GRANT = '2026-12-24T01:10:00.000Z';
const BACKUP_ISO = '2026-12-24T08:00:00.000Z';
const RESTORE_ISO = '2026-12-24T09:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-24T12:00:00.000Z');
const ACCOUNT_ID = 'acc_w690_f2_audit';
const PROJECT_ID = 'p_w690_f2_audit';
const PROJECT_NAME = 'W690_F2_STRICT_AUDIT_SENTINEL_PROJECT';
// Same length: the sealed credential-scan counters include scanned.chars, so
// a fully consistent rewrite must not change the total scanned character count.
const REWRITTEN_PROJECT_NAME = `${PROJECT_NAME.slice(0, -1)}X`;
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]),
  published: Object.freeze([]),
});
const PROFILE = Object.freeze([
  { path: 'brand.json', bytes: Buffer.from('{"name":"W690_SYNTHETIC_BRAND_SENTINEL"}'), mode: 0o640 },
  { path: 'attachments/audit-note.txt', bytes: Buffer.from('W690_SYNTHETIC_PROFILE_SENTINEL\n'), mode: 0o600 },
]);
const OMIT = Symbol('omit-passphrase');

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

// Own canonical JSON: sorted code-unit keys, undefined omitted, array order kept.
function ownCanonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) return `[${value.map((entry) => ownCanonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${ownCanonicalJson(value[key])}`).join(',')}}`;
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
  return sha256Hex(ownCanonicalJson(unsigned));
}

// Independent reconstruction of the documented HMAC claim object.
function independentClaims({ receipt, report, reportBytes }) {
  const unsigned = { ...receipt };
  delete unsigned.receiptHash;
  delete unsigned.authenticity;
  return {
    schema: ISOLATED_RESTORE_AUTHENTICITY_SCHEMA,
    version: 1,
    domain: ISOLATED_RESTORE_AUTHENTICITY_DOMAIN,
    algorithm: 'hmac-sha256',
    kdf: 'hkdf-sha256',
    info: ISOLATED_RESTORE_AUTHENTICITY_INFO,
    archiveSha256: unsigned.archive?.sha256 ?? null,
    backupId: unsigned.archive?.backupId ?? null,
    previousReceiptHash: unsigned.previousHash ?? null,
    reportSha256: sha256Hex(reportBytes),
    runtimeManifestDigest: unsigned.runtime?.manifestSealDigest ?? null,
    accountEvidenceSha256: report?.accountEvidence
      ? sha256Hex(ownCanonicalJson(report.accountEvidence))
      : null,
    receipt: unsigned,
  };
}

function derivedKey(passphrase, saltHex) {
  return Buffer.from(hkdfSync(
    'sha256', Buffer.from(passphrase, 'utf8'), Buffer.from(saltHex, 'hex'),
    Buffer.from(ISOLATED_RESTORE_AUTHENTICITY_INFO, 'utf8'), 32,
  ));
}

function independentTag({ receipt, report, reportBytes, passphrase, salt }) {
  const key = derivedKey(passphrase, salt);
  try {
    return createHmac('sha256', key)
      .update(ownCanonicalJson(independentClaims({ receipt, report, reportBytes })), 'utf8')
      .digest('hex');
  } finally {
    key.fill(0);
  }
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

function baseCode(code) {
  return String(code).replace(/^restoreDrill\//, '');
}

function countBlockers(report, suffix) {
  return (Array.isArray(report?.blockers) ? report.blockers : [])
    .filter((blocker) => baseCode(blocker.code) === suffix).length;
}

function findBlocker(report, suffix) {
  return (Array.isArray(report?.blockers) ? report.blockers : [])
    .find((blocker) => baseCode(blocker.code) === suffix);
}

function hasBlocker(report, suffix) {
  return countBlockers(report, suffix) > 0;
}

function quoteIdent(name) {
  return `"${String(name).replaceAll('"', '""')}"`;
}

// Own deterministic DB summary, used so the fully consistent rewrite is truly
// internally consistent after an adversarial row edit.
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
    tables,
    digest: sha256Hex(ownCanonicalJson(
      tables.map(({ name, rows, bytes, sha256 }) => ({ name, rows, bytes, sha256 })),
    )),
  };
}

function resealManifest(manifest) {
  const { seal: oldSeal, ...unsigned } = manifest;
  manifest.seal = { ...oldSeal, digest: sha256Hex(ownCanonicalJson(unsigned)) };
  return manifest;
}

// Rewrite report bytes, relink the tip receipt artifact digest and recompute
// its chain hash. Deliberately does NOT touch the HMAC tag.
function relinkReportAndTip(targetDir, mutateReport) {
  const path = reportPath(targetDir);
  const report = JSON.parse(readFileSync(path, 'utf8'));
  mutateReport(report);
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(path, reportBytes);
  const receipts = readReceipts(targetDir);
  const tip = receipts[receipts.length - 1];
  tip.artifacts.recoveryReport.sha256 = sha256Hex(reportBytes);
  tip.artifacts.recoveryReport.bytes = reportBytes.length;
  tip.receiptHash = receiptHash(tip);
  writeReceipts(targetDir, receipts);
  return { report, reportBytes, receipts };
}

function assertBytesAbsent(root, needles, label) {
  const buffers = needles.map((needle) => (Buffer.isBuffer(needle) ? needle : Buffer.from(String(needle), 'utf8')));
  const stack = [root];
  let files = 0;
  while (stack.length > 0) {
    const directory = stack.pop();
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        stack.push(absolute);
      } else if (entry.isFile()) {
        files += 1;
        const bytes = readFileSync(absolute);
        for (const needle of buffers) {
          assert.equal(bytes.indexOf(needle), -1,
            `${label}: forbidden passphrase/derived-key bytes found under ${absolute}`);
        }
      }
    }
  }
  assert.ok(files > 0, `${label}: expected files to scan`);
}

function createFixture(t, label) {
  const root = mkdtempSync(join(tmpdir(), `shall-w690-f2-strict-audit-${label}-`));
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
      .run('t_w690_f2', 'w690-f2-audit', 'W690 F2 Audit Synthetic Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run('o_w690_f2', 't_w690_f2', 'W690 F2 Audit Synthetic Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run('w_w690_f2', 'o_w690_f2', 'W690 F2 Audit Synthetic Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u_w690_f2', 't_w690_f2', 'owner@w690-f2-audit.invalid', 'W690 F2 Audit Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run(PROJECT_ID, 'w_w690_f2', PROJECT_NAME, 'existing', 'active');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run(ACCOUNT_ID, 'u_w690_f2', 'active', AT, AT);
    ensureAccountSecurityState(db, { accountId: ACCOUNT_ID, at: AT });
    grantAccountConsent(db, { accountId: ACCOUNT_ID, actor: 'owner:u_w690_f2', at: T_GRANT });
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
    profileId: 'w690-source',
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
}

function collectTargetManifest(targetDir, verified) {
  return collectRestoreDrillManifest({
    profileId: 'w690-target',
    profilePath: targetDir,
    dbPath: join(targetDir, verified.meta.db.targetName),
    rootDir: targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
}

function evaluateAt({
  fixture, verified, targetDir, sourceBefore, planId, passphrase = OMIT,
}) {
  const sourceAfter = collectSourceManifest(fixture, verified);
  const targetAfter = collectTargetManifest(targetDir, verified);
  const targetBefore = {
    profile: { profileId: 'w690-target', path: targetDir },
    isolated: true,
    files: [],
    data: { tables: [] },
  };
  const args = {
    report: readReport(targetDir),
    receipts: readReceipts(targetDir),
    verifiedBackup: verified,
    sourceBefore,
    sourceAfter,
    targetBefore,
    targetAfter,
    sourceProfileId: 'w690-source',
    targetProfileId: 'w690-target',
    planId,
    expectedSchema: expectedSchema(),
    targetDir,
  };
  if (passphrase !== OMIT) args.passphrase = passphrase;
  return evaluateServiceRestoreEvidence(args, { now: EVAL_NOW });
}

// ---------------------------------------------------------------------------
// 1. Keyed evidence: strict no-key failure at every layer, correct-key pass at
//    every layer, v7 apply passphrase threading, no key material stored/echoed.
// ---------------------------------------------------------------------------
test('W690-F2-AUDIT 1/4 — keyed evidence without a key fails closed at raw/adapter/evaluator layers with key-required; the correct key passes all layers and v7 apply with 0 blockers; no passphrase or derived key is stored or echoed', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, 'keyed');
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const restored = restoreArchive(fixture, archive.archivePath, join(fixture.root, 'target-keyed'));
  assert.equal(restored.ok, true);
  const targetDir = restored.targetDir;
  const sourceBefore = collectSourceManifest(fixture, verified);

  const receipts = readReceipts(targetDir);
  assert.equal(receipts.length, 2);
  assert.equal(Object.hasOwn(receipts[0], 'authenticity'), false);
  assert.equal(Object.hasOwn(receipts[1], 'authenticity'), true);
  const reportBytes = readFileSync(reportPath(targetDir));
  const report = JSON.parse(reportBytes.toString('utf8'));
  assert.equal(receipts[1].receiptHash, receiptHash(receipts[1]),
    'own canonical receipt hash recomputation matches');
  assert.equal(receipts[1].authenticity.tag, independentTag({
    receipt: receipts[1], report, reportBytes, passphrase: PASSPHRASE, salt: receipts[1].authenticity.salt,
  }), 'own HKDF-SHA256 + HMAC-SHA256 recomputation matches the stored tag');

  // Raw authenticity API: keyed without a key is key-required; with the key
  // it is keyed-verified.
  for (const [label, options, expected] of [
    ['no key', {}, { ok: false, authenticated: false, status: 'key-required' }],
    ['null key', { passphrase: null }, { ok: false, authenticated: false, status: 'key-required' }],
    ['correct key', { passphrase: PASSPHRASE }, { ok: true, authenticated: true, status: 'keyed-verified' }],
  ]) {
    const auth = verifyRestoreEvidenceAuthenticity({ targetDir, ...options });
    assert.equal(auth.ok, expected.ok, `authenticity ${label}.ok`);
    assert.equal(auth.authenticated, expected.authenticated, `authenticity ${label}.authenticated`);
    assert.equal(auth.status, expected.status, `authenticity ${label}.status`);
    assert.equal(auth.keyed, true, `authenticity ${label}.keyed`);
  }

  // Raw authoritative verifiers: ok is authenticity.authenticated === true.
  for (const [label, verifyFn] of [
    ['verifyRestoreRuntimeManifest', verifyRestoreRuntimeManifest],
    ['verifyRestoreAccountEvidence', verifyRestoreAccountEvidence],
  ]) {
    const noKey = verifyFn({ targetDir });
    assert.equal(noKey.ok, false, `${label} no-key .ok`);
    assert.equal(noKey.consistencyOk, true, `${label} no-key structural consistency still holds`);
    assert.equal(noKey.authenticated, false, `${label} no-key .authenticated`);
    assert.equal(noKey.authenticity.ok, false, `${label} no-key .authenticity.ok`);
    assert.equal(noKey.authenticity.keyed, true, `${label} no-key .authenticity.keyed`);
    assert.equal(noKey.authenticity.authenticated, false, `${label} no-key .authenticity.authenticated`);
    assert.equal(noKey.authenticity.status, 'key-required', `${label} no-key status`);

    const keyed = verifyFn({ targetDir, passphrase: PASSPHRASE });
    assert.equal(keyed.ok, true, `${label} keyed .ok`);
    assert.equal(keyed.consistencyOk, true, `${label} keyed .consistencyOk`);
    assert.equal(keyed.authenticated, true, `${label} keyed .authenticated`);
    assert.equal(keyed.authenticity.ok, true, `${label} keyed .authenticity.ok`);
    assert.equal(keyed.authenticity.authenticated, true, `${label} keyed .authenticity.authenticated`);
    assert.equal(keyed.authenticity.status, 'keyed-verified', `${label} keyed status`);
  }

  // Adapters: ANY authenticated !== true omits the runtime/account evidence.
  const targetAfter = collectTargetManifest(targetDir, verified);
  const sourceAfter = collectSourceManifest(fixture, verified);
  const reportForAccount = readReport(targetDir);
  const adapterRuntimeNoKey = verifyServiceRuntimeManifest(restored.runtimeManifest, { targetAfter, targetDir });
  assert.equal(adapterRuntimeNoKey.ok, false);
  assert.equal(adapterRuntimeNoKey.problems
    .filter((problem) => problem === 'runtime_manifest_authenticity_unverified').length, 1);
  assert.equal(adapterRuntimeNoKey.runtime, null);
  assert.equal(adapterRuntimeNoKey.authenticity.status, 'key-required');
  assert.equal(adapterRuntimeNoKey.authenticity.authenticated, false);

  const adapterRuntimeKeyed = verifyServiceRuntimeManifest(restored.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterRuntimeKeyed.ok, true);
  assert.deepEqual(adapterRuntimeKeyed.problems, []);
  assert.ok(adapterRuntimeKeyed.runtime);
  assert.equal(adapterRuntimeKeyed.authenticity.authenticated, true);
  assert.equal(adapterRuntimeKeyed.authenticity.status, 'keyed-verified');

  const adapterAccountNoKey = verifyServiceAccountEvidence(reportForAccount, {
    sourceBefore, sourceAfter, targetAfter, targetDir,
  });
  assert.equal(adapterAccountNoKey.ok, false);
  assert.equal(adapterAccountNoKey.problems
    .filter((problem) => problem === 'account_evidence_authenticity_unverified').length, 1);
  assert.equal(adapterAccountNoKey.sourceAccount, null);
  assert.equal(adapterAccountNoKey.targetAccount, null);
  assert.equal(adapterAccountNoKey.accountId, null);
  assert.equal(adapterAccountNoKey.authenticity.status, 'key-required');
  assert.equal(adapterAccountNoKey.authenticity.authenticated, false);

  const adapterAccountKeyed = verifyServiceAccountEvidence(reportForAccount, {
    sourceBefore, sourceAfter, targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterAccountKeyed.ok, true);
  assert.deepEqual(adapterAccountKeyed.problems, []);
  assert.equal(adapterAccountKeyed.accountId, ACCOUNT_ID);
  assert.ok(adapterAccountKeyed.sourceAccount);
  assert.ok(adapterAccountKeyed.targetAccount);
  assert.equal(adapterAccountKeyed.authenticity.authenticated, true);
  assert.equal(adapterAccountKeyed.authenticity.status, 'keyed-verified');

  // Evaluator: no key (omitted or explicit null) blocks; correct key passes.
  const evaluations = [];
  for (const [label, passphrase] of [['omitted', OMIT], ['null', null]]) {
    const evaluated = evaluateAt({
      fixture, verified, targetDir, sourceBefore, planId: `w690-keyed-no-key-${label}`, passphrase,
    });
    evaluations.push(evaluated);
    assert.equal(evaluated.report.verdict, 'blocked', `evaluator ${label} passphrase verdict`);
    assert.equal(evaluated.report.ok, false, `evaluator ${label} passphrase ok`);
    assert.equal(countBlockers(evaluated.report, 'restore_authenticity_unverified'), 1,
      `evaluator ${label} passphrase: exactly one authenticity blocker`);
    const blocker = findBlocker(evaluated.report, 'restore_authenticity_unverified');
    assert.equal(blocker.authenticityStatus, 'key-required');
    assert.equal(evaluated.report.authenticity.status, 'key-required');
    assert.equal(evaluated.report.authenticity.authenticated, false);
    assert.equal(evaluated.report.diff?.identical, false);
    assert.ok(evaluated.report.blockers.length > 0);
  }
  const evalKeyed = evaluateAt({
    fixture, verified, targetDir, sourceBefore, planId: 'w690-keyed-correct', passphrase: PASSPHRASE,
  });
  evaluations.push(evalKeyed);
  assert.equal(evalKeyed.report.verdict, 'pass', JSON.stringify(evalKeyed.report.blockers));
  assert.equal(evalKeyed.report.ok, true);
  assert.equal(evalKeyed.report.blockers.length, 0);
  assert.equal(evalKeyed.report.diff?.identical, true);
  assert.equal(evalKeyed.report.authenticity.authenticated, true);
  assert.equal(evalKeyed.report.authenticity.status, 'keyed-verified');

  // No passphrase/derived key stored in the target tree or returned in any
  // result object (including the failure results).
  const key = derivedKey(PASSPHRASE, receipts[1].authenticity.salt);
  try {
    const auditText = readFileSync(reportPath(targetDir), 'utf8') + readFileSync(receiptsPath(targetDir), 'utf8');
    assert.equal(auditText.includes(PASSPHRASE), false);
    assert.equal(auditText.includes('"passphrase"'), false);
    assert.equal(auditText.includes(key.toString('hex')), false);
    assert.equal(auditText.includes(key.toString('base64')), false);
    assertBytesAbsent(targetDir, [PASSPHRASE, key.toString('hex'), key.toString('base64')],
      'keyed restore target tree');
    for (const result of [
      adapterRuntimeNoKey, adapterRuntimeKeyed, adapterAccountNoKey, adapterAccountKeyed,
      ...evaluations,
    ]) {
      const serialized = JSON.stringify(result);
      assert.equal(serialized.includes(PASSPHRASE), false);
      assert.equal(serialized.includes(key.toString('hex')), false);
      assert.equal(serialized.includes(key.toString('base64')), false);
    }
  } finally {
    key.fill(0);
  }

  // v7 apply key threading, exercised behaviourally: with the passphrase the
  // coordinator reports keyed-verified runtime + account evidence and a pass
  // with zero blockers. (Without passphrase threading all three calls would
  // block: the evaluator now always requires authenticated === true.)
  const v7Target = join(fixture.root, 'target-v7-apply');
  const coordinator = createV7RestoreCoordinator({
    liveDataDir: fixture.live,
    databasePath: fixture.dbPath,
    now: () => EVAL_NOW,
  });
  const preview = coordinator.preview({
    archivePath: archive.archivePath, passphrase: PASSPHRASE, targetDir: v7Target,
  });
  assert.equal(preview.ok, true);
  const applied = coordinator.apply({
    archivePath: archive.archivePath,
    passphrase: PASSPHRASE,
    targetDir: v7Target,
    confirm: true,
    previewDigest: preview.previewDigest,
  });
  assert.equal(applied.restored, true);
  assert.equal(applied.verdict, 'pass', JSON.stringify(applied.blockers));
  assert.equal(applied.ok, true);
  assert.equal(applied.blockers.length, 0);
  assert.equal(applied.runtimeManifest.ok, true);
  assert.equal(applied.runtimeManifest.authenticated, true);
  assert.equal(applied.runtimeManifest.authenticityStatus, 'keyed-verified');
  assert.equal(applied.accountEvidence.status, 'verified');
  assert.equal(applied.accountEvidence.authenticated, true);
  assert.equal(applied.accountEvidence.authenticityStatus, 'keyed-verified');
  assert.equal(applied.verification.verdict, 'pass');
  assert.equal(JSON.stringify(applied).includes(PASSPHRASE), false);
  assert.equal(JSON.stringify(applied).includes('"passphrase"'), false);

  const v7Receipts = readReceipts(v7Target);
  assert.equal(v7Receipts.length, 2);
  assert.equal(Object.hasOwn(v7Receipts[1], 'authenticity'), true);
  const v7Key = derivedKey(PASSPHRASE, v7Receipts[1].authenticity.salt);
  try {
    assert.equal(JSON.stringify(applied).includes(v7Key.toString('hex')), false);
    assert.equal(JSON.stringify(applied).includes(v7Key.toString('base64')), false);
    assertBytesAbsent(v7Target, [PASSPHRASE, v7Key.toString('hex'), v7Key.toString('base64')],
      'v7 apply restore target tree');
  } finally {
    v7Key.fill(0);
  }

  t.diagnostic('W690 audit 1: keyed no-key=key-required at raw/adapter/evaluator; correct key=pass 0 blockers; v7 apply threads passphrase (authenticated true, keyed-verified, pass 0 blockers); no key material stored or echoed');
});

// ---------------------------------------------------------------------------
// 2. Stripped keyed claim: legacy-unkeyed blocks with and without a key, at
//    every layer; the no-key evaluator has exactly one auth blocker and is
//    never pass/zero-blocker. Old keyed||passphrase gate is gone.
// ---------------------------------------------------------------------------
test('W690-F2-AUDIT 2/4 — a stripped keyed claim (re-hashed) is legacy-unkeyed and blocked at every layer with or without the key; no-key evaluator has exactly one authenticity blocker and is never pass or zero-blocker', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, 'strip');
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const restored = restoreArchive(fixture, archive.archivePath, join(fixture.root, 'target-strip'));
  assert.equal(restored.ok, true);
  const targetDir = restored.targetDir;
  const sourceBefore = collectSourceManifest(fixture, verified);

  const cleanEval = evaluateAt({
    fixture, verified, targetDir, sourceBefore, planId: 'w690-strip-clean', passphrase: PASSPHRASE,
  });
  assert.equal(cleanEval.report.verdict, 'pass', JSON.stringify(cleanEval.report.blockers));
  assert.equal(cleanEval.report.blockers.length, 0);

  // Attacker strips the keyed claim from the tip and recomputes the receipt
  // hash so the unkeyed audit chain is consistent again.
  const stripped = readReceipts(targetDir);
  assert.equal(Object.hasOwn(stripped[1], 'authenticity'), true);
  delete stripped[1].authenticity;
  stripped[1].receiptHash = receiptHash(stripped[1]);
  writeReceipts(targetDir, stripped);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true, 'unkeyed chain is consistent after stripping');

  // Raw authenticity API is explicit legacy-unkeyed and never accepting, with
  // or without a supplied key (it does not throw for this function).
  for (const options of [{}, { passphrase: PASSPHRASE }]) {
    const auth = verifyRestoreEvidenceAuthenticity({ targetDir, ...options });
    assert.equal(auth.ok, false);
    assert.equal(auth.keyed, false);
    assert.equal(auth.authenticated, false);
    assert.equal(auth.status, 'legacy-unkeyed');
  }

  // Raw authoritative verifiers: no key => consistencyOk true, ok false,
  // explicit legacy-unkeyed. A supplied key refuses with AUTHENTICITY_UNKEYED.
  for (const [label, verifyFn] of [
    ['verifyRestoreRuntimeManifest', verifyRestoreRuntimeManifest],
    ['verifyRestoreAccountEvidence', verifyRestoreAccountEvidence],
  ]) {
    const noKey = verifyFn({ targetDir });
    assert.equal(noKey.ok, false, `${label} legacy no-key .ok`);
    assert.equal(noKey.consistencyOk, true, `${label} legacy consistencyOk`);
    assert.equal(noKey.authenticated, false, `${label} legacy authenticated`);
    assert.equal(noKey.authenticity.ok, false, `${label} legacy authenticity.ok`);
    assert.equal(noKey.authenticity.keyed, false, `${label} legacy keyed`);
    assert.equal(noKey.authenticity.authenticated, false, `${label} legacy authenticity.authenticated`);
    assert.equal(noKey.authenticity.status, 'legacy-unkeyed', `${label} legacy status`);

    const error = expectCode(() => verifyFn({ targetDir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_UNKEYED, `${label} legacy with supplied passphrase`);
    assert.equal(error.message.includes(PASSPHRASE), false);
  }

  // Adapters without a key omit the evidence and flag unverified authenticity.
  const targetAfter = collectTargetManifest(targetDir, verified);
  const sourceAfter = collectSourceManifest(fixture, verified);
  const reportForAccount = readReport(targetDir);
  const adapterRuntimeNoKey = verifyServiceRuntimeManifest(restored.runtimeManifest, { targetAfter, targetDir });
  assert.equal(adapterRuntimeNoKey.ok, false);
  assert.equal(adapterRuntimeNoKey.problems
    .filter((problem) => problem === 'runtime_manifest_authenticity_unverified').length, 1);
  assert.equal(adapterRuntimeNoKey.runtime, null);
  assert.equal(adapterRuntimeNoKey.authenticity.status, 'legacy-unkeyed');
  const adapterAccountNoKey = verifyServiceAccountEvidence(reportForAccount, {
    sourceBefore, sourceAfter, targetAfter, targetDir,
  });
  assert.equal(adapterAccountNoKey.ok, false);
  assert.equal(adapterAccountNoKey.problems
    .filter((problem) => problem === 'account_evidence_authenticity_unverified').length, 1);
  assert.equal(adapterAccountNoKey.sourceAccount, null);
  assert.equal(adapterAccountNoKey.targetAccount, null);
  assert.equal(adapterAccountNoKey.authenticity.status, 'legacy-unkeyed');

  // With a supplied key the authoritative verifier throws UNKEYED; the adapter
  // fails closed too (never public name not verified).
  const adapterRuntimeKeyed = verifyServiceRuntimeManifest(restored.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterRuntimeKeyed.ok, false);
  assert.ok(adapterRuntimeKeyed.problems.includes('runtime_manifest_authoritative_verification_failed'));
  assert.equal(adapterRuntimeKeyed.runtime, null);
  const adapterAccountKeyed = verifyServiceAccountEvidence(reportForAccount, {
    sourceBefore, sourceAfter, targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterAccountKeyed.ok, false);
  assert.equal(adapterAccountKeyed.errorCode, E.AUTHENTICITY_UNKEYED);
  assert.ok(adapterAccountKeyed.problems.some((problem) =>
    problem.startsWith('account_evidence_authoritative_verification_failed:')));
  assert.equal(adapterAccountKeyed.sourceAccount, null);
  assert.equal(adapterAccountKeyed.targetAccount, null);

  // Evaluator without and with a supplied key: blocked with exactly one
  // restore_authenticity_unverified blocker, legacy status visible, never pass
  // and never a zero-blocker verdict.
  for (const [label, passphrase] of [['no key', OMIT], ['supplied key', PASSPHRASE]]) {
    const evaluated = evaluateAt({
      fixture, verified, targetDir, sourceBefore, planId: `w690-legacy-${label}`, passphrase,
    });
    assert.equal(evaluated.report.verdict, 'blocked', `legacy ${label} verdict`);
    assert.equal(evaluated.report.ok, false, `legacy ${label} ok`);
    assert.notEqual(evaluated.report.blockers.length, 0, `legacy ${label} must not have zero blockers`);
    assert.equal(countBlockers(evaluated.report, 'restore_authenticity_unverified'), 1,
      `legacy ${label} exactly one authenticity blocker`);
    const blocker = findBlocker(evaluated.report, 'restore_authenticity_unverified');
    assert.equal(blocker.authenticityStatus, 'legacy-unkeyed');
    assert.equal(evaluated.report.authenticity.status, 'legacy-unkeyed');
    assert.equal(evaluated.report.authenticity.authenticated, false);
    assert.equal(evaluated.report.authenticity.ok, false);
    assert.equal(evaluated.report.diff?.identical, false);
  }

  // The old keyed||passphrase gate must not be present in the evaluator.
  const adapterSource = readFileSync(new URL('../src/restoreEvidenceAdapter.js', import.meta.url), 'utf8');
  assert.equal(/\brequiresVerification\b/.test(adapterSource), false,
    'old keyed||passphrase gate is gone; evaluator always requires authenticated === true');

  t.diagnostic('W690 audit 2: stripped claim=legacy-unkeyed; no-key raw=runtime/account ok:false consistencyOk:true, adapters omit+flag, evaluator blocked with exactly one restore_authenticity_unverified; supplied key=UNKEYED refusal; never pass/0-blocker');
});

// ---------------------------------------------------------------------------
// 3. Adversarial: wrong key, relinked report-only tamper, fully consistent
//    rewrite, plus the documented symmetric-MAC re-tag boundary.
// ---------------------------------------------------------------------------
test('W690-F2-AUDIT 3/4 — wrong key, relinked report-only tamper and a fully consistent rewrite are refused by the keyed HMAC and blocked; no-key checks stay non-accepting; a passphrase holder can still re-tag (symmetric boundary)', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, 'adversarial');
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const restored = restoreArchive(fixture, archive.archivePath, join(fixture.root, 'target-clean'));
  assert.equal(restored.ok, true);
  const targetDir = restored.targetDir;
  const sourceBefore = collectSourceManifest(fixture, verified);
  const cleanEval = evaluateAt({
    fixture, verified, targetDir, sourceBefore, planId: 'w690-adversarial-clean', passphrase: PASSPHRASE,
  });
  assert.equal(cleanEval.report.verdict, 'pass', JSON.stringify(cleanEval.report.blockers));
  assert.equal(cleanEval.report.blockers.length, 0);

  const cleanReceipts = readReceipts(targetDir);
  const salt = cleanReceipts[1].authenticity.salt;
  const tag = cleanReceipts[1].authenticity.tag;
  const key = derivedKey(PASSPHRASE, salt);
  try {
    // Wrong key: every authoritative verifier refuses; adapters omit evidence;
    // the evaluator blocks with authenticity failed; nothing echoes any key.
    for (const [label, verifyFn] of [
      ['verifyRestoreEvidenceAuthenticity', verifyRestoreEvidenceAuthenticity],
      ['verifyRestoreRuntimeManifest', verifyRestoreRuntimeManifest],
      ['verifyRestoreAccountEvidence', verifyRestoreAccountEvidence],
    ]) {
      const error = expectCode(() => verifyFn({ targetDir, passphrase: WRONG_PASSPHRASE }),
        E.AUTHENTICITY_FAILED, `${label} wrong key`);
      const text = `${error.message}\n${JSON.stringify(error)}\n${String(error.stack ?? '')}`;
      for (const needle of [WRONG_PASSPHRASE, PASSPHRASE, key.toString('hex'), key.toString('base64'), tag]) {
        assert.equal(text.includes(needle), false, `${label} wrong-key error must not echo key material/tag`);
      }
    }
    const targetAfter = collectTargetManifest(targetDir, verified);
    const sourceAfter = collectSourceManifest(fixture, verified);
    const reportForAccount = readReport(targetDir);
    const adapterRuntimeWrong = verifyServiceRuntimeManifest(restored.runtimeManifest, {
      targetAfter, targetDir, passphrase: WRONG_PASSPHRASE,
    });
    assert.equal(adapterRuntimeWrong.ok, false);
    assert.ok(adapterRuntimeWrong.problems.includes('runtime_manifest_authoritative_verification_failed'));
    assert.equal(adapterRuntimeWrong.runtime, null);
    const adapterAccountWrong = verifyServiceAccountEvidence(reportForAccount, {
      sourceBefore, sourceAfter, targetAfter, targetDir, passphrase: WRONG_PASSPHRASE,
    });
    assert.equal(adapterAccountWrong.ok, false);
    assert.equal(adapterAccountWrong.errorCode, E.AUTHENTICITY_FAILED);
    assert.equal(adapterAccountWrong.sourceAccount, null);
    assert.equal(adapterAccountWrong.targetAccount, null);
    const wrongEval = evaluateAt({
      fixture, verified, targetDir, sourceBefore, planId: 'w690-wrong-key', passphrase: WRONG_PASSPHRASE,
    });
    assert.equal(wrongEval.report.verdict, 'blocked');
    assert.equal(wrongEval.report.ok, false);
    assert.equal(countBlockers(wrongEval.report, 'restore_authenticity_unverified'), 1);
    assert.equal(findBlocker(wrongEval.report, 'restore_authenticity_unverified').authenticityStatus, 'failed');
    assert.equal(wrongEval.report.authenticity.status, 'failed');
    assert.equal(wrongEval.report.authenticity.errorCode, E.AUTHENTICITY_FAILED);
    assert.equal(wrongEval.report.authenticity.authenticated, false);
    const wrongSerialized = JSON.stringify(wrongEval);
    for (const needle of [WRONG_PASSPHRASE, PASSPHRASE, key.toString('hex'), key.toString('base64'), tag]) {
      assert.equal(wrongSerialized.includes(needle), false, 'wrong-key evaluator result must not echo key material/tag');
    }

    // Relinked report-only dataLoss lie: chain is consistent but HMAC refuses.
    const reportOnlyRestored = restoreArchive(fixture, archive.archivePath, join(fixture.root, 'variant-report-only'));
    assert.equal(reportOnlyRestored.ok, true);
    const reportOnlyDir = reportOnlyRestored.targetDir;
    const lied = relinkReportAndTip(reportOnlyDir, (reportNow) => {
      const loss = reportNow.dataComparison.dataLoss;
      assert.equal(loss.unintendedRows, 0);
      loss.unintendedRows = 11;
      loss.rows = loss.intentionalRows + loss.unintendedRows;
    });
    assert.equal(lied.report.dataComparison.dataLoss.unintendedRows, 11);
    assert.equal(verifyRestoreAuditChain({ targetDir: reportOnlyDir }).ok, true);
    for (const [label, verifyFn] of [
      ['verifyRestoreRuntimeManifest', verifyRestoreRuntimeManifest],
      ['verifyRestoreAccountEvidence', verifyRestoreAccountEvidence],
    ]) {
      const noKey = verifyFn({ targetDir: reportOnlyDir });
      assert.equal(noKey.ok, false, `${label} report-only no-key .ok`);
      assert.equal(noKey.consistencyOk, true, `${label} report-only no-key consistencyOk`);
      assert.equal(noKey.authenticated, false);
      assert.equal(noKey.authenticity.status, 'key-required');
      expectCode(() => verifyFn({ targetDir: reportOnlyDir, passphrase: PASSPHRASE }),
        E.AUTHENTICITY_FAILED, `${label} report-only keyed`);
    }
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: reportOnlyDir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'raw report-only keyed');
    const reportOnlyNoKeyEval = evaluateAt({
      fixture, verified, targetDir: reportOnlyDir, sourceBefore, planId: 'w690-report-only-no-key',
    });
    assert.equal(reportOnlyNoKeyEval.report.verdict, 'blocked');
    assert.equal(countBlockers(reportOnlyNoKeyEval.report, 'restore_authenticity_unverified'), 1);
    assert.equal(findBlocker(reportOnlyNoKeyEval.report, 'restore_authenticity_unverified').authenticityStatus,
      'key-required');
    const reportOnlyKeyedEval = evaluateAt({
      fixture, verified, targetDir: reportOnlyDir, sourceBefore, planId: 'w690-report-only-keyed',
      passphrase: PASSPHRASE,
    });
    assert.equal(reportOnlyKeyedEval.report.verdict, 'blocked');
    assert.equal(reportOnlyKeyedEval.report.ok, false);
    assert.equal(countBlockers(reportOnlyKeyedEval.report, 'restore_authenticity_unverified'), 1);
    assert.equal(reportOnlyKeyedEval.report.authenticity.status, 'failed');
    assert.equal(reportOnlyKeyedEval.report.authenticity.errorCode, E.AUTHENTICITY_FAILED);

    // Fully consistent rewrite: DB value + manifest facts + resealed manifest
    // + report + tip receipt hash + digest mirror. Unkeyed consistency accepts
    // it structurally, the keyed HMAC still refuses, and evaluation blocks.
    const rewriteRestored = restoreArchive(fixture, archive.archivePath, join(fixture.root, 'variant-full-rewrite'));
    assert.equal(rewriteRestored.ok, true);
    const rewriteDir = rewriteRestored.targetDir;
    const rewriteDb = new DatabaseSync(join(rewriteDir, 'shall-control-center.db'));
    let summary;
    try {
      rewriteDb.prepare('UPDATE projects SET name = ? WHERE id = ?').run(REWRITTEN_PROJECT_NAME, PROJECT_ID);
      summary = databaseSummaryFromDb(rewriteDb);
      rewriteDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } finally {
      rewriteDb.close();
    }
    const rewritten = relinkReportAndTip(rewriteDir, (reportNow) => {
      const state = reportNow.runtimeManifest.restoredState;
      state.tableCount = summary.tableCount;
      state.rowCount = summary.rowCount;
      state.byteCount = summary.byteCount;
      state.tablesDigest = summary.digest;
      state.tables = summary.tables;
      resealManifest(reportNow.runtimeManifest);
      reportNow.runtimeSnapshot.sealDigest = reportNow.runtimeManifest.seal.digest;
    });
    const rewrittenReceipts = readReceipts(rewriteDir);
    rewrittenReceipts[1].runtime.manifestSealDigest = rewritten.report.runtimeManifest.seal.digest;
    rewrittenReceipts[1].receiptHash = receiptHash(rewrittenReceipts[1]);
    writeReceipts(rewriteDir, rewrittenReceipts);
    assert.equal(verifyRestoreAuditChain({ targetDir: rewriteDir }).ok, true,
      'unkeyed chain is consistent after the fully consistent rewrite');

    const rewriteRuntimeNoKey = verifyRestoreRuntimeManifest({ targetDir: rewriteDir });
    assert.equal(rewriteRuntimeNoKey.ok, false, 'rewrite must never be accepting without a key');
    assert.equal(rewriteRuntimeNoKey.consistencyOk, true,
      'fully consistent rewrite passes unkeyed manifest/facts re-derivation');
    assert.equal(rewriteRuntimeNoKey.authenticated, false);
    assert.equal(rewriteRuntimeNoKey.authenticity.status, 'key-required');
    const rewriteAccountNoKey = verifyRestoreAccountEvidence({ targetDir: rewriteDir });
    assert.equal(rewriteAccountNoKey.ok, false, 'rewrite account evidence must never be accepting without a key');
    assert.equal(rewriteAccountNoKey.consistencyOk, true);
    assert.equal(rewriteAccountNoKey.authenticated, false);
    assert.equal(rewriteAccountNoKey.authenticity.status, 'key-required');
    expectCode(() => verifyRestoreRuntimeManifest({ targetDir: rewriteDir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'keyed HMAC refuses fully consistent rewrite (runtime)');
    expectCode(() => verifyRestoreAccountEvidence({ targetDir: rewriteDir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'keyed HMAC refuses fully consistent rewrite (account)');

    const rewriteNoKeyEval = evaluateAt({
      fixture, verified, targetDir: rewriteDir, sourceBefore, planId: 'w690-rewrite-no-key',
    });
    assert.equal(rewriteNoKeyEval.report.verdict, 'blocked');
    assert.ok(hasBlocker(rewriteNoKeyEval.report, 'restore_authenticity_unverified'));
    const rewriteKeyedEval = evaluateAt({
      fixture, verified, targetDir: rewriteDir, sourceBefore, planId: 'w690-rewrite-keyed',
      passphrase: PASSPHRASE,
    });
    assert.equal(rewriteKeyedEval.report.verdict, 'blocked');
    assert.equal(rewriteKeyedEval.report.ok, false);
    assert.equal(countBlockers(rewriteKeyedEval.report, 'restore_authenticity_unverified'), 1);
    assert.equal(rewriteKeyedEval.report.authenticity.errorCode, E.AUTHENTICITY_FAILED);
    assert.ok(hasBlocker(rewriteKeyedEval.report, 'data_row_hash_mismatch'),
      'the independent source-baseline data check still sees the rewritten row');
    const rewrittenDbCheck = new DatabaseSync(join(rewriteDir, 'shall-control-center.db'), { readOnly: true });
    try {
      assert.equal(rewrittenDbCheck.prepare('SELECT name FROM projects WHERE id = ?').get(PROJECT_ID).name,
        REWRITTEN_PROJECT_NAME);
    } finally {
      rewrittenDbCheck.close();
    }

    // Documented symmetric-MAC boundary, reproduced from the public contract:
    // the passphrase holder can recompute the tag over the lied report, after
    // which the keyed verifier accepts and the evaluator passes. This is a
    // residual boundary, not a regression; it is not a host-held signature.
    const retagRestored = restoreArchive(fixture, archive.archivePath, join(fixture.root, 'variant-symmetric-retag'));
    assert.equal(retagRestored.ok, true);
    const retagDir = retagRestored.targetDir;
    const retagLied = relinkReportAndTip(retagDir, (reportNow) => {
      const loss = reportNow.dataComparison.dataLoss;
      assert.equal(loss.unintendedRows, 0);
      loss.unintendedRows = 5;
      loss.rows = loss.intentionalRows + loss.unintendedRows;
    });
    const retagReceipts = readReceipts(retagDir);
    const retagTip = retagReceipts[1];
    const originalTag = retagTip.authenticity.tag;
    retagTip.authenticity.tag = independentTag({
      receipt: retagTip,
      report: retagLied.report,
      reportBytes: retagLied.reportBytes,
      passphrase: PASSPHRASE,
      salt: retagTip.authenticity.salt,
    });
    assert.notEqual(retagTip.authenticity.tag, originalTag);
    retagTip.receiptHash = receiptHash(retagTip);
    writeReceipts(retagDir, retagReceipts);
    const retagAuth = verifyRestoreEvidenceAuthenticity({ targetDir: retagDir, passphrase: PASSPHRASE });
    assert.equal(retagAuth.ok, true);
    assert.equal(retagAuth.authenticated, true);
    assert.equal(retagAuth.status, 'keyed-verified');
    const retagEval = evaluateAt({
      fixture, verified, targetDir: retagDir, sourceBefore, planId: 'w690-symmetric-retag',
      passphrase: PASSPHRASE,
    });
    assert.equal(retagEval.report.verdict, 'pass', JSON.stringify(retagEval.report.blockers));
    assert.equal(retagEval.report.blockers.length, 0);
    assert.equal(retagEval.report.authenticity.status, 'keyed-verified');
    const retagNoKeyEval = evaluateAt({
      fixture, verified, targetDir: retagDir, sourceBefore, planId: 'w690-symmetric-retag-no-key',
    });
    assert.equal(retagNoKeyEval.report.verdict, 'blocked');
    assert.equal(countBlockers(retagNoKeyEval.report, 'restore_authenticity_unverified'), 1);
  } finally {
    key.fill(0);
  }

  t.diagnostic('W690 audit 3: wrong key=AUTHENTICITY_FAILED at raw/adapter/evaluator, no echo; report-only lie=AUTHENTICITY_FAILED+blocked; fully consistent rewrite passes unkeyed consistency but keyed HMAC refuses and evaluator blocked (auth + data_row_hash_mismatch); passphrase holder can re-tag a report-only lie (symmetric MAC residual)');
});

// ---------------------------------------------------------------------------
// 4. Static audit guard for the exact semantic changes at 58cc08f3. (The
//    review that the 20 updated existing test files contain no removed test
//    and no weakened acceptance assertion is recorded in the audit doc.)
// ---------------------------------------------------------------------------
test('W690-F2-AUDIT 4/4 — source-level strict guards: raw ok is authenticated===true, adapters reject any authenticated!==true, evaluator requires it unconditionally, and v7 apply threads the same passphrase to all three calls', {
  timeout: 30_000,
}, (t) => {
  const service = readFileSync(new URL('../src/isolatedRestoreService.js', import.meta.url), 'utf8');
  const adapter = readFileSync(new URL('../src/restoreEvidenceAdapter.js', import.meta.url), 'utf8');
  const wiring = readFileSync(new URL('../src/v7RestoreWiring.js', import.meta.url), 'utf8');

  const rawOkCount = service.split('ok: authenticity.authenticated === true,').length - 1;
  assert.equal(rawOkCount, 2,
    'both verifyRestoreRuntimeManifest and verifyRestoreAccountEvidence return ok = authenticated===true');
  assert.equal(adapter.includes('if (authenticity?.keyed === true && authenticity.authenticated !== true)'), false,
    'old keyed-only adapter guard is gone');
  assert.equal(adapter.includes('if (authenticity?.authenticated !== true) {\n        problems.push(\'runtime_manifest_authenticity_unverified\');'), true,
    'runtime adapter rejects any authenticated!==true');
  assert.equal(adapter.includes('if (verified.authenticity?.authenticated !== true) {'), true,
    'account adapter rejects any authenticated!==true');
  assert.equal(adapter.includes('const requiresVerification ='), false,
    'old evaluator keyed||passphrase gate is gone');
  assert.equal(adapter.includes('if (authenticity.authenticated !== true) {'), true,
    'evaluator unconditionally blocks when authenticated!==true');

  assert.ok(wiring.includes('svc.verifyRestoreRuntimeManifest({ targetDir: targetRoot, passphrase })'),
    'v7 apply threads passphrase into verifyRestoreRuntimeManifest');
  assert.ok(wiring.includes('svc.verifyRestoreAccountEvidence({ targetDir: targetRoot, passphrase })'),
    'v7 apply threads passphrase into verifyRestoreAccountEvidence');
  assert.match(wiring, /svc\.evaluateServiceRestoreEvidence\(\{[\s\S]{0,1600}?\n\s*passphrase,\n/,
    'v7 apply threads passphrase into evaluateServiceRestoreEvidence');

  t.diagnostic('W690 audit 4: source guards confirm both raw ok returns use authenticated===true, adapters/evaluator reject any authenticated!==true, old gates gone, v7 apply passes the passphrase at all three call sites');
});

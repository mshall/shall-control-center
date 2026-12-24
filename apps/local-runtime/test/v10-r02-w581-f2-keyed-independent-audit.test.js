// V10 R02 — W581-F2 keyed restore-evidence authenticity: INDEPENDENT audit.
//
// Task R02-W581-F2-AUDIT (w686). Local-only, keychain-free, synthetic temp
// fixtures only. This file is NEW and owns its fixture; it does not edit any
// product code or existing test. It re-implements the documented HKDF-SHA256 /
// HMAC-SHA256 derivation and claim assembly with node:crypto only, so a bug in
// the service's own helper cannot hide behind itself.
//
// Independent probes:
//   1. Recompute the stored tag byte-for-byte from passphrase + fresh salt +
//      fixed domain label and the documented claims (unsigned tip receipt,
//      previousHash, archive sha256/backupId, exact report sha256, manifest
//      digest mirror, account-evidence digest). Show sensitivity to every
//      claim group, KDF domain separation, fresh 32-byte salt per restore,
//      side-effect-free verification and no passphrase/derived-key storage.
//   2. Report-only dataLoss rewrite + relinked report/receipt SHA-256 chain is
//      refused by the keyed HMAC and blocks the evaluator; a stripped claim is
//      explicitly legacy-unkeyed and blocks when a passphrase is supplied.
//   3. Fully consistent rewrite (DB value + manifest facts + seal + report +
//      receipt hash + digest mirror) is refused by the keyed HMAC; receipt 1,
//      archive binding, extra tip fields, descriptor domain and cross-target
//      replay variants all fail at the authenticity layer.
//   4. Missing/wrong/empty/non-string passphrase behaviour; no echo of the
//      passphrase, derived key or tag in errors; v7 apply wiring passes the
//      in-memory passphrase to all three key-aware calls.
//   5. Symmetric-MAC boundary: a passphrase holder can re-tag a report-only
//      dataLoss lie and the evaluator then passes. This is the documented
//      "same owner passphrase" boundary, not host/OS authentication.
//
// This is an audit result only: W581-F2 remains OPEN; no R02/C4 acceptance.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import {
  chmodSync, cpSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, writeFileSync,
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
import {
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

const MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/shall-store/migrations/', import.meta.url));
const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((name) => name.endsWith('.sql')).sort().map((name) => name.replace(/\.sql$/, ''));
const EXPECTED_SCHEMA_VERSION = MIGRATIONS.length;

const PASSPHRASE = 'synthetic-w686-keyed-independent-audit-passphrase-0001';
const WRONG_PASSPHRASE = 'synthetic-w686-wrong-independent-audit-passphrase-0002';
const AT = '2026-12-24T00:00:00.000Z';
const T_GRANT = '2026-12-24T00:10:00.000Z';
const BACKUP_ISO = '2026-12-24T09:00:00.000Z';
const RESTORE_ISO = '2026-12-24T10:00:00.000Z';
const EVAL_NOW = Date.parse('2026-12-24T12:00:00.000Z');
const ACCOUNT_ID = 'acc_w686';
const PROJECT_NAME = 'W686_KEYED_AUDIT_SENTINEL_PROJECT_NAME';
const ACCOUNT_ID_PROJECT_ID = 'p_w686_a';
const SECURITY = Object.freeze({
  epochs: Object.freeze({ access: 0, device: 0, publication: 0 }),
  revoked: Object.freeze([]), published: Object.freeze([]),
});
const PROFILE = Object.freeze([
  { path: 'brand.json', bytes: Buffer.from('{"name":"W686_SYNTHETIC_BRAND_SENTINEL"}'), mode: 0o640 },
  { path: 'attachments/note.txt', bytes: Buffer.from('W686_SYNTHETIC_PROFILE_SENTINEL\n'), mode: 0o600 },
]);

// Literal copies of the public descriptor constants (NOT imported): the audit
// recomputation must break if the product's domain/label silently changes.
const AUTH_SCHEMA = 'shall.isolated-full-restore.authenticity.v1';
const AUTH_INFO = 'shall.restore-evidence.authenticity.hmac-sha256.v1';
const AUTH_DOMAIN = 'shall.isolated-full-restore.authenticity';
const OTHER_INFO = 'shall.restore-evidence.authenticity.hmac-sha256.v1.other-context';
const DESCRIPTOR_KEYS = ['algorithm', 'canonicalization', 'info', 'kdf', 'salt', 'schema', 'tag', 'version'];

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

function flipHex(hex) {
  return (hex[0] === '0' ? '1' : '0') + hex.slice(1);
}

// Own canonical JSON (sorted code-unit keys, undefined omitted, array order
// kept) matching the documented canonicalJson canonicalization.
function ownCanonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) return `[${value.map((entry) => ownCanonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${ownCanonicalJson(value[key])}`).join(',')}}`;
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

// The documented claim object, rebuilt here from the public spec and the
// actual report bytes (never from the service's internal helper).
function independentClaims({ receipt, report, reportBytes }) {
  const unsigned = { ...receipt };
  delete unsigned.receiptHash;
  delete unsigned.authenticity;
  return {
    schema: AUTH_SCHEMA,
    version: 1,
    domain: AUTH_DOMAIN,
    algorithm: 'hmac-sha256',
    kdf: 'hkdf-sha256',
    info: AUTH_INFO,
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

function independentTag({ receipt, report, reportBytes, passphrase, salt, info = AUTH_INFO }) {
  const key = Buffer.from(hkdfSync(
    'sha256', Buffer.from(passphrase, 'utf8'), Buffer.from(salt, 'hex'),
    Buffer.from(info, 'utf8'), 32,
  ));
  try {
    const claims = independentClaims({ receipt, report, reportBytes });
    claims.info = info;
    return createHmac('sha256', key).update(ownCanonicalJson(claims), 'utf8').digest('hex');
  } finally {
    key.fill(0);
  }
}

function derivedKey(passphrase, salt) {
  return Buffer.from(hkdfSync(
    'sha256', Buffer.from(passphrase, 'utf8'), Buffer.from(salt, 'hex'),
    Buffer.from(AUTH_INFO, 'utf8'), 32,
  ));
}

function countBlockers(report) {
  const counts = {};
  for (const blocker of report.blockers) {
    const suffix = String(blocker.code).replace(/^restoreDrill\//, '');
    counts[suffix] = (counts[suffix] ?? 0) + 1;
  }
  return counts;
}

function hasBlocker(report, code) {
  return Array.isArray(report.blockers)
    && report.blockers.some((blocker) => String(blocker.code).endsWith(code));
}

// Own copy of the service's deterministic DB summary (recomputed after an
// adversarial DB edit so the "fully consistent rewrite" really is consistent).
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
    digest: sha256Hex(ownCanonicalJson(tables.map(({ name, rows, bytes, sha256 }) => ({ name, rows, bytes, sha256 })))),
  };
}

function resealManifest(manifest) {
  const { seal: oldSeal, ...unsigned } = manifest;
  manifest.seal = { ...oldSeal, digest: sha256Hex(ownCanonicalJson(unsigned)) };
  return manifest;
}

// Rewrite the report object, write its exact 2-space bytes and relink the tip
// receipt's report artifact + receipt hash. Does NOT touch the HMAC tag.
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

function createFixture(t, { label = 'fixture' } = {}) {
  const root = mkdtempSync(join(tmpdir(), `shall-w686-f2-audit-${label}-`));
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
      .run('t_w686', 'w686', 'Synthetic W686 Tenant');
    db.prepare('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)')
      .run('o_w686', 't_w686', 'Synthetic W686 Org');
    db.prepare('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)')
      .run('w_w686', 'o_w686', 'Synthetic W686 Workspace');
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run('u_w686', 't_w686', 'owner@w686.invalid', 'Synthetic W686 Owner', 'org_owner', 'active');
    db.prepare('INSERT INTO projects(id,workspace_id,name,kind,status) VALUES (?,?,?,?,?)')
      .run(ACCOUNT_ID_PROJECT_ID, 'w_w686', PROJECT_NAME, 'existing', 'active');
    db.prepare('INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES (?,?,?,?,?)')
      .run(ACCOUNT_ID, 'u_w686', 'active', AT, AT);
    ensureAccountSecurityState(db, { accountId: ACCOUNT_ID, at: AT });
    grantAccountConsent(db, { accountId: ACCOUNT_ID, actor: 'owner:u_w686', at: T_GRANT });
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
    profileId: 'w686-source',
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
}

function evaluateRestoredEvidence({
  fixture, verified, restored, sourceBefore, planId = 'w686-audit', passphrase,
}) {
  const targetDir = restored.targetDir;
  const sourceAfter = collectRestoreDrillManifest({
    profileId: 'w686-source',
    profilePath: realpathSync(fixture.live),
    dbPath: fixture.dbPath,
    rootDir: fixture.live,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: false,
  });
  const targetAfter = collectRestoreDrillManifest({
    profileId: 'w686-target',
    profilePath: targetDir,
    dbPath: join(targetDir, verified.meta.db.targetName),
    rootDir: targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
  const targetBefore = {
    profile: { profileId: 'w686-target', path: targetDir },
    isolated: true, files: [], data: { tables: [] },
  };
  const args = {
    report: readReport(targetDir),
    receipts: readReceipts(targetDir),
    verifiedBackup: verified,
    sourceBefore, sourceAfter, targetBefore, targetAfter,
    sourceProfileId: 'w686-source', targetProfileId: 'w686-target',
    planId, expectedSchema: expectedSchema(), targetDir,
  };
  if (passphrase !== undefined) args.passphrase = passphrase;
  return evaluateServiceRestoreEvidence(args, { now: EVAL_NOW });
}

// ---------------------------------------------------------------------------
// 1. Independent recomputation, claim coverage, KDF domain separation,
//    fresh salts, side-effect freedom, no key material in evidence.
// ---------------------------------------------------------------------------
test('W686-F2-AUDIT 1/5 — independent HKDF-SHA256/HMAC-SHA256 recomputation matches the stored tag and is sensitive to every documented claim; fresh salt, domain separation, no key stored', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'recompute' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetA = join(fixture.root, 'target-a');
  const restoredA = restoreArchive(fixture, archive.archivePath, targetA);
  assert.equal(restoredA.ok, true);

  const bytes = readFileSync(reportPath(targetA));
  const report = JSON.parse(bytes.toString('utf8'));
  const receipts = readReceipts(targetA);
  assert.equal(receipts.length, 2);
  assert.equal(Object.hasOwn(receipts[0], 'authenticity'), false, 'the keyed claim belongs to the tip only');
  assert.equal(verifyRestoreAuditChain({ targetDir: targetA }).ok, true);
  assert.equal(receipts[1].receiptHash, receiptHash(receipts[1]), 'receipt hash covers the tag-bearing tip');

  const auth = receipts[1].authenticity;
  assert.deepEqual(Object.keys(auth).sort(), DESCRIPTOR_KEYS);
  assert.equal(auth.schema, AUTH_SCHEMA);
  assert.equal(auth.version, 1);
  assert.equal(auth.algorithm, 'hmac-sha256');
  assert.equal(auth.kdf, 'hkdf-sha256');
  assert.equal(auth.info, AUTH_INFO);
  assert.equal(auth.canonicalization, 'canonicalJson');
  assert.match(auth.salt, /^[0-9a-f]{64}$/, 'salt is 32 random bytes hex');
  assert.match(auth.tag, /^[0-9a-f]{64}$/, 'tag is a 32-byte HMAC-SHA256 hex');

  // The documented claims: every named binding is actually present.
  assert.ok(report.accountEvidence, 'fixture carries account evidence');
  assert.ok(report.runtimeManifest?.seal?.digest, 'fixture carries a runtime manifest seal digest');
  const claims = independentClaims({ receipt: receipts[1], report, reportBytes: bytes });
  assert.equal(claims.previousReceiptHash, receipts[0].receiptHash);
  assert.equal(claims.archiveSha256, verified.archiveSha256);
  assert.equal(claims.backupId, verified.backupId);
  assert.equal(claims.reportSha256, sha256Hex(bytes));
  assert.equal(claims.runtimeManifestDigest, report.runtimeManifest.seal.digest);
  assert.equal(claims.runtimeManifestDigest, receipts[1].runtime.manifestSealDigest);
  assert.equal(claims.accountEvidenceSha256, sha256Hex(ownCanonicalJson(report.accountEvidence)));
  assert.equal(Object.hasOwn(claims.receipt, 'receiptHash'), false);
  assert.equal(Object.hasOwn(claims.receipt, 'authenticity'), false);
  assert.deepEqual(claims.receipt, (() => {
    const copy = { ...receipts[1] };
    delete copy.receiptHash;
    delete copy.authenticity;
    return copy;
  })(), 'the claims cover EVERY remaining tip-receipt field, not a hand-picked subset');

  const recomputed = independentTag({
    receipt: receipts[1], report, reportBytes: bytes, passphrase: PASSPHRASE, salt: auth.salt,
  });
  assert.equal(recomputed, auth.tag, 'independent HKDF-SHA256 + HMAC-SHA256 recomputation must reproduce the stored tag');

  // Sensitivity: changing any one documented claim changes the tag.
  const receiptMutations = [
    ['archive sha256', (r) => { r.archive.sha256 = flipHex(r.archive.sha256); }],
    ['backupId', (r) => { r.archive.backupId = `${r.archive.backupId}-mutated`; }],
    ['previous receipt hash', (r) => { r.previousHash = flipHex(r.previousHash); }],
    ['runtime manifest digest mirror', (r) => { r.runtime.manifestSealDigest = flipHex(r.runtime.manifestSealDigest); }],
    ['tip dataLoss fact', (r) => { r.dataLoss.unintendedRows += 1; }],
    ['extra unsigned tip field', (r) => { r.unattestedFact = 'must break the tag'; }],
    ['removed tip field', (r) => { delete r.dataLoss; }],
  ];
  for (const [label, mutate] of receiptMutations) {
    const mutated = JSON.parse(JSON.stringify(receipts[1]));
    mutate(mutated);
    const tag = independentTag({
      receipt: mutated, report, reportBytes: bytes, passphrase: PASSPHRASE, salt: auth.salt,
    });
    assert.notEqual(tag, auth.tag, `${label} must be inside the HMAC claim`);
  }
  {
    const mutatedReport = JSON.parse(JSON.stringify(report));
    mutatedReport.accountEvidence.auditMarker = 'account-evidence-digest-must-change';
    const tag = independentTag({
      receipt: receipts[1], report: mutatedReport, reportBytes: bytes, passphrase: PASSPHRASE, salt: auth.salt,
    });
    assert.notEqual(tag, auth.tag, 'the accountEvidence digest must be inside the HMAC claim');
  }
  {
    const tag = independentTag({
      receipt: receipts[1], report,
      reportBytes: Buffer.concat([bytes, Buffer.from(' ', 'utf8')]),
      passphrase: PASSPHRASE, salt: auth.salt,
    });
    assert.notEqual(tag, auth.tag, 'the exact report bytes (hence every report fact) must be inside the HMAC claim');
  }

  // Domain separation: the same passphrase + salt under another HKDF info /
  // claims label must not reproduce the tag; nor does a wrong passphrase or a
  // naive HMAC keyed directly by the raw passphrase bytes.
  const otherDomainTag = independentTag({
    receipt: receipts[1], report, reportBytes: bytes, passphrase: PASSPHRASE, salt: auth.salt, info: OTHER_INFO,
  });
  assert.notEqual(otherDomainTag, auth.tag, 'HKDF info/domain separation must change the tag');
  assert.notEqual(independentTag({
    receipt: receipts[1], report, reportBytes: bytes, passphrase: WRONG_PASSPHRASE, salt: auth.salt,
  }), auth.tag);
  assert.notEqual(createHmac('sha256', Buffer.from(PASSPHRASE, 'utf8'))
    .update(ownCanonicalJson(claims), 'utf8').digest('hex'), auth.tag,
  'the tag must be keyed by the HKDF subkey, not the raw passphrase bytes');

  // Fresh salt + tag per restore from the SAME archive and passphrase.
  const targetB = join(fixture.root, 'target-b');
  const targetC = join(fixture.root, 'target-c');
  const restoredB = restoreArchive(fixture, archive.archivePath, targetB);
  const restoredC = restoreArchive(fixture, archive.archivePath, targetC);
  assert.equal(restoredB.ok, true);
  assert.equal(restoredC.ok, true);
  const receiptsB = readReceipts(targetB);
  const receiptsC = readReceipts(targetC);
  const auths = [auth, receiptsB[1].authenticity, receiptsC[1].authenticity];
  assert.equal(new Set(auths.map((entry) => entry.salt)).size, 3, 'each restore must have its own salt');
  assert.equal(new Set(auths.map((entry) => entry.tag)).size, 3, 'each restore must have its own tag');
  for (const entry of [receiptsB, receiptsC]) {
    const otherBytes = readFileSync(reportPath(entry === receiptsB ? targetB : targetC));
    assert.equal(independentTag({
      receipt: entry[1], report: JSON.parse(otherBytes.toString('utf8')), reportBytes: otherBytes,
      passphrase: PASSPHRASE, salt: entry[1].authenticity.salt,
    }), entry[1].authenticity.tag, 'each target tag is an independent HKDF/HMAC recomputation');
  }
  assert.notEqual(auth.salt, '0'.repeat(64));

  // Verification success and failure are side-effect free.
  const before = treeFingerprint(targetA);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: targetA, passphrase: PASSPHRASE }).authenticated, true);
  assert.equal(verifyRestoreAccountEvidence({ targetDir: targetA, passphrase: PASSPHRASE }).authenticated, true);
  assert.equal(captureError(() => verifyRestoreEvidenceAuthenticity({
    targetDir: targetA, passphrase: WRONG_PASSPHRASE,
  }))?.code, E.AUTHENTICITY_FAILED);
  assert.equal(verifyRestoreEvidenceAuthenticity({ targetDir: targetA }).status, 'key-required');
  assert.deepEqual(treeFingerprint(targetA), before, 'verification must not rewrite the target');

  // No passphrase, derived key, or derived-key encoding is stored/returned.
  const key = derivedKey(PASSPHRASE, auth.salt);
  const evidenceText = readFileSync(reportPath(targetA), 'utf8') + readFileSync(receiptsPath(targetA), 'utf8');
  assert.equal(evidenceText.includes(PASSPHRASE), false);
  assert.equal(evidenceText.includes(WRONG_PASSPHRASE), false);
  assert.equal(evidenceText.includes(key.toString('hex')), false);
  assert.equal(evidenceText.includes(key.toString('base64')), false);
  assert.equal(evidenceText.includes('"passphrase"'), false);
  assert.equal(evidenceText.includes('"derivedKey"'), false);
  assert.equal(JSON.stringify(restoredA).includes(PASSPHRASE), false);
  const verification = verifyRestoreEvidenceAuthenticity({ targetDir: targetA, passphrase: PASSPHRASE });
  assert.equal(verification.ok, true);
  assert.equal(verification.authenticated, true);
  assert.equal(verification.status, 'keyed-verified');
  assert.equal(verification.salt, auth.salt);
  assert.equal(verification.tag, auth.tag, 'the public tag is reported by design');
  assert.equal(Object.hasOwn(verification, 'passphrase'), false);
  assert.equal(JSON.stringify(verification).includes(PASSPHRASE), false);
  assert.equal(JSON.stringify(verification).includes(key.toString('hex')), false);
  key.fill(0);
  t.diagnostic('W686 audit 1: independent recompute equals stored tag; all claim groups + domain separation + 3 distinct salts/tags verified; key not stored/returned; verification side-effect free');
});

// ---------------------------------------------------------------------------
// 2. Report-only dataLoss lie + relink; legacy downgrade.
// ---------------------------------------------------------------------------
test('W686-F2-AUDIT 2/5 — report-only dataLoss rewrite with a relinked chain is refused by the keyed HMAC and blocks the evaluator; stripped keyed claim is legacy-unkeyed and blocks with a passphrase', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'report-only' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectSourceManifest(fixture, verified);

  const cleanEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-clean', passphrase: PASSPHRASE,
  });
  assert.equal(cleanEval.report.verdict, 'pass', JSON.stringify(cleanEval.report.blockers));
  assert.equal(cleanEval.report.blockers.length, 0);
  assert.equal(cleanEval.report.authenticity.status, 'keyed-verified');
  assert.equal(cleanEval.report.authenticity.authenticated, true);

  const lied = relinkReportAndTip(targetDir, (report) => {
    const loss = report.dataComparison.dataLoss;
    assert.equal(loss.unintendedRows, 0, 'clean restore has no unintended loss');
    loss.unintendedRows = 7;
    loss.rows = loss.intentionalRows + loss.unintendedRows;
  });
  assert.equal(lied.report.dataComparison.dataLoss.unintendedRows, 7);
  assert.equal(lied.report.dataComparison.dataLoss.rows,
    lied.report.dataComparison.dataLoss.intentionalRows + lied.report.dataComparison.dataLoss.unintendedRows);

  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true, 'the unkeyed chain is consistent again');
  const unkeyed = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(unkeyed.ok, false, 'unauthenticated metadata is never an accepting result');
  assert.equal(unkeyed.consistencyOk, true, 'unkeyed consistency still does not re-derive report-only dataLoss');
  assert.equal(unkeyed.authenticated, false);
  assert.equal(unkeyed.authenticity.status, 'key-required');
  expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'report-only dataLoss rewrite is refused by the keyed HMAC');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'runtime verifier with the key refuses the report-only lie');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'account verifier with the key refuses the report-only lie');

  const liedEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-lie', passphrase: PASSPHRASE,
  });
  assert.equal(liedEval.report.verdict, 'blocked');
  assert.ok(hasBlocker(liedEval.report, 'restore_authenticity_unverified'));
  assert.equal(liedEval.report.authenticity.authenticated, false);
  const liedEvalNoKey = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-lie-no-key',
  });
  assert.equal(liedEvalNoKey.report.verdict, 'blocked', 'keyed evidence without the key must block');
  assert.ok(hasBlocker(liedEvalNoKey.report, 'restore_authenticity_unverified'));

  // The DB was never touched by the report-only edit.
  const db = new DatabaseSync(join(targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT name FROM projects WHERE id = ?').get(ACCOUNT_ID_PROJECT_ID).name, PROJECT_NAME);
  } finally { db.close(); }

  // Strip the keyed claim and re-hash the tip: historical legacy-unkeyed.
  const downgraded = readReceipts(targetDir);
  delete downgraded[1].authenticity;
  downgraded[1].receiptHash = receiptHash(downgraded[1]);
  writeReceipts(targetDir, downgraded);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  const legacyAuth = verifyRestoreEvidenceAuthenticity({ targetDir });
  assert.equal(legacyAuth.ok, false);
  assert.equal(legacyAuth.keyed, false);
  assert.equal(legacyAuth.authenticated, false);
  assert.equal(legacyAuth.status, 'legacy-unkeyed');
  const legacyRuntime = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(legacyRuntime.ok, false, 'legacy-unkeyed metadata is never an accepting result');
  assert.equal(legacyRuntime.consistencyOk, true);
  assert.equal(legacyRuntime.authenticated, false);
  assert.equal(legacyRuntime.authenticity.status, 'legacy-unkeyed');
  const legacyAuthWithKey = verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: PASSPHRASE });
  assert.equal(legacyAuthWithKey.ok, false, 'the raw authenticity API reports legacy-unkeyed, never ok, even with a key');
  assert.equal(legacyAuthWithKey.keyed, false);
  assert.equal(legacyAuthWithKey.authenticated, false);
  assert.equal(legacyAuthWithKey.status, 'legacy-unkeyed');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_UNKEYED, 'runtime verifier refuses legacy evidence when a passphrase is supplied');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_UNKEYED, 'account verifier refuses legacy evidence when a passphrase is supplied');

  // Historical no-passphrase compatibility: the explicit legacy-unkeyed
  // status stays visible, but it is never a pass verdict (W686-F2-F1).
  const legacyEvalNoKey = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-legacy-no-key',
  });
  assert.equal(legacyEvalNoKey.report.authenticity.status, 'legacy-unkeyed');
  assert.equal(legacyEvalNoKey.report.authenticity.authenticated, false);
  assert.equal(legacyEvalNoKey.report.verdict, 'blocked',
    'legacy-unkeyed without a passphrase must not produce a pass verdict');
  assert.ok(hasBlocker(legacyEvalNoKey.report, 'restore_authenticity_unverified'));
  assert.equal(countBlockers(legacyEvalNoKey.report).restore_authenticity_unverified, 1);
  const legacyEvalKeyed = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-legacy-keyed', passphrase: PASSPHRASE,
  });
  assert.equal(legacyEvalKeyed.report.verdict, 'blocked');
  assert.ok(hasBlocker(legacyEvalKeyed.report, 'restore_authenticity_unverified'));
  assert.equal(legacyEvalKeyed.report.authenticity.status, 'legacy-unkeyed');
  assert.equal(countBlockers(legacyEvalKeyed.report).restore_authenticity_unverified, 1);
  t.diagnostic('W686 audit 2: clean=keyed pass; report-only dataLoss lie=AUTHENTICITY_FAILED + blocked; stripped claim=legacy-unkeyed, refused with passphrase and blocked; no-key legacy compatibility remains labelled unauthenticated');
});

// ---------------------------------------------------------------------------
// 3. Fully consistent rewrite + tip/chain claim boundary variants.
// ---------------------------------------------------------------------------
test('W686-F2-AUDIT 3/5 — a fully consistent rewrite (DB value + manifest facts + resealed manifest + report + receipt hash + digest mirror) fails the keyed HMAC; receipt-1, archive, extra-field, domain and cross-target replay variants fail at the authenticity layer', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'consistent-rewrite' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectSourceManifest(fixture, verified);

  const dbPath = join(targetDir, 'shall-control-center.db');
  const replacement = ('W686_CONSISTENT_REWRITE_SENTINEL_' + 'X'.repeat(80)).slice(0, PROJECT_NAME.length);
  assert.equal(replacement.length, PROJECT_NAME.length);
  assert.notEqual(replacement, PROJECT_NAME);
  const db = new DatabaseSync(dbPath);
  let summary;
  try {
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(replacement, ACCOUNT_ID_PROJECT_ID);
    summary = databaseSummaryFromDb(db);
  } finally { db.close(); }

  const rewritten = relinkReportAndTip(targetDir, (report) => {
    const state = report.runtimeManifest.restoredState;
    state.tableCount = summary.tableCount;
    state.rowCount = summary.rowCount;
    state.byteCount = summary.byteCount;
    state.tablesDigest = summary.digest;
    state.tables = summary.tables;
    resealManifest(report.runtimeManifest);
    report.runtimeSnapshot.sealDigest = report.runtimeManifest.seal.digest;
  });
  const rows = readReceipts(targetDir);
  rows[1].runtime.manifestSealDigest = rewritten.report.runtimeManifest.seal.digest;
  rows[1].receiptHash = receiptHash(rows[1]);
  writeReceipts(targetDir, rows);

  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true, 'chain is consistent after the rewrite');
  const unkeyed = verifyRestoreRuntimeManifest({ targetDir });
  assert.equal(unkeyed.ok, false, 'unauthenticated metadata is never an accepting result');
  assert.equal(unkeyed.consistencyOk, true,
    'the unkeyed consistency checker is still internally consistent after the fully consistent rewrite');
  assert.equal(unkeyed.authenticated, false);
  assert.equal(unkeyed.authenticity.status, 'key-required');
  const unkeyedAccount = verifyRestoreAccountEvidence({ targetDir });
  assert.equal(unkeyedAccount.ok, false,
    'unauthenticated account evidence is never an accepting result');
  assert.equal(unkeyedAccount.consistencyOk, true,
    'the unkeyed account-evidence consistency checker also still accepts it');
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'keyed HMAC refuses the fully consistent rewrite');
  expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'keyed account-evidence HMAC refuses the fully consistent rewrite');

  const keyedEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-consistent-rewrite', passphrase: PASSPHRASE,
  });
  assert.equal(keyedEval.report.verdict, 'blocked');
  assert.ok(hasBlocker(keyedEval.report, 'restore_authenticity_unverified'));
  assert.ok(hasBlocker(keyedEval.report, 'data_row_hash_mismatch'),
    'the independent source-baseline data check still sees the rewritten row');
  const noKeyEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-consistent-rewrite-no-key',
  });
  assert.equal(noKeyEval.report.verdict, 'blocked');
  assert.ok(hasBlocker(noKeyEval.report, 'restore_authenticity_unverified'));
  const rewrittenDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.equal(rewrittenDb.prepare('SELECT name FROM projects WHERE id = ?').get(ACCOUNT_ID_PROJECT_ID).name, replacement);
  } finally { rewrittenDb.close(); }

  const copyTarget = (name) => {
    const dir = join(fixture.root, name);
    cpSync(targetDir, dir, { recursive: true });
    return dir;
  };

  // (a) Receipt 1 (backup-verified epoch) change: re-hash receipt 1 and relink
  // previousHash in receipt 2 so the unkeyed SHA-256 chain is consistent.
  {
    const dir = copyTarget('variant-receipt1');
    const variant = readReceipts(dir);
    variant[0].manifestSummary.rowCount += 1;
    variant[0].receiptHash = receiptHash(variant[0]);
    variant[1].previousHash = variant[0].receiptHash;
    variant[1].receiptHash = receiptHash(variant[1]);
    writeReceipts(dir, variant);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'receipt-1 facts are bound through previousHash');
  }

  // (b) Archive sha256 + backupId are inside the HMAC claim.
  {
    const dir = copyTarget('variant-archive-binding');
    const variant = readReceipts(dir);
    variant[1].archive.sha256 = flipHex(variant[1].archive.sha256);
    variant[1].archive.backupId = `${variant[1].archive.backupId}-mutated`;
    variant[1].receiptHash = receiptHash(variant[1]);
    writeReceipts(dir, variant);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'archive sha256 + backupId are inside the HMAC claim');
  }

  // (c) A new unsigned tip field changes the tag: the whole tip is covered.
  {
    const dir = copyTarget('variant-extra-tip-field');
    const variant = readReceipts(dir);
    variant[1].unattestedFact = 'added after the restore';
    variant[1].receiptHash = receiptHash(variant[1]);
    writeReceipts(dir, variant);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'any added unsigned tip field is covered by the HMAC');
  }

  // (d) Descriptor domain/scheme fields are fixed by the verifier (not just
  // the tag): changing info is a structural TAMPERED refusal.
  {
    const dir = copyTarget('variant-info-domain');
    const variant = readReceipts(dir);
    variant[1].authenticity.info = OTHER_INFO;
    variant[1].receiptHash = receiptHash(variant[1]);
    writeReceipts(dir, variant);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_TAMPERED, 'wrong HKDF info/domain descriptor is rejected structurally');
  }
  {
    const dir = copyTarget('variant-extra-descriptor-key');
    const variant = readReceipts(dir);
    variant[1].authenticity.extra = true;
    variant[1].receiptHash = receiptHash(variant[1]);
    writeReceipts(dir, variant);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_TAMPERED, 'unexpected authenticity descriptor keys are rejected');
  }

  // (e) Replay the authenticity block from a second restore (same archive and
  // passphrase, different target/salt): tag no longer matches.
  {
    const targetB = join(fixture.root, 'target-b');
    const restoredB = restoreArchive(fixture, archive.archivePath, targetB);
    assert.equal(restoredB.ok, true);
    const authB = readReceipts(targetB)[1].authenticity;
    assert.notEqual(authB.salt, readReceipts(targetDir)[1].authenticity.salt);
    const dir = copyTarget('variant-cross-target');
    const variant = readReceipts(dir);
    variant[1].authenticity = authB;
    variant[1].receiptHash = receiptHash(variant[1]);
    writeReceipts(dir, variant);
    assert.equal(verifyRestoreAuditChain({ targetDir: dir }).ok, true);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: dir, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'authenticity block replayed from another restore target');
    const saltOnly = copyTarget('variant-salt-only');
    const saltRows = readReceipts(saltOnly);
    saltRows[1].authenticity.salt = authB.salt;
    saltRows[1].receiptHash = receiptHash(saltRows[1]);
    writeReceipts(saltOnly, saltRows);
    expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir: saltOnly, passphrase: PASSPHRASE }),
      E.AUTHENTICITY_FAILED, 'swapping only the HKDF salt breaks the tag');
  }

  t.diagnostic('W686 audit 3: consistent rewrite passes unkeyed consistency but keyed HMAC=AUTHENTICITY_FAILED and evaluator blocked (authenticity + data_row_hash_mismatch); receipt1/archive/extra-field/domain/descriptor/cross-target/salt variants all rejected at authenticity layer');
});

// ---------------------------------------------------------------------------
// 4. Passphrase normalisation, wrong/missing keys, no echo, v7 wiring.
// ---------------------------------------------------------------------------
test('W686-F2-AUDIT 4/5 — missing passphrase is key-required; empty/non-string passphrases are refused; wrong key fails; no passphrase/derived key/tag echo; v7 apply passes the in-memory passphrase to verify and evaluate', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'normalization' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectSourceManifest(fixture, verified);
  const auth = readReceipts(targetDir)[1].authenticity;

  // Missing (undefined or null) => explicit key-required, never authenticated.
  for (const options of [{}, { passphrase: null }]) {
    const result = verifyRestoreEvidenceAuthenticity({ targetDir, ...options });
    assert.equal(result.ok, false);
    assert.equal(result.keyed, true);
    assert.equal(result.authenticated, false);
    assert.equal(result.status, 'key-required');
  }
  const noKey = verifyRestoreRuntimeManifest({ targetDir, passphrase: null });
  assert.equal(noKey.ok, false, 'unauthenticated metadata is never an accepting result');
  assert.equal(noKey.consistencyOk, true);
  assert.equal(noKey.authenticated, false);
  assert.equal(noKey.authenticity.status, 'key-required');

  // Wrong string passphrases => AUTHENTICITY_FAILED, and the error must not
  // echo the passphrase, derived key or tag.
  const key = derivedKey(PASSPHRASE, auth.salt);
  try {
    for (const wrong of [WRONG_PASSPHRASE, '   ', `${PASSPHRASE}-extra`, PASSPHRASE.toUpperCase()]) {
      const error = expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: wrong }),
        E.AUTHENTICITY_FAILED, `wrong passphrase ${JSON.stringify(wrong)}`);
      assert.equal(error.message.includes(wrong), false);
      const serialized = `${error.message}\n${JSON.stringify(error)}\n${String(error.stack ?? '')}`;
      assert.equal(serialized.includes(PASSPHRASE), false);
      assert.equal(serialized.includes(WRONG_PASSPHRASE), false);
      assert.equal(serialized.includes(key.toString('hex')), false);
      assert.equal(serialized.includes(key.toString('base64')), false);
      assert.equal(serialized.includes(auth.tag), false, 'error must not echo the tag');
    }

    // Empty and non-string passphrases (String object, Buffer, number, bool,
    // object, array) are typed INVALID_INPUT refusals from the key derivation;
    // none may return authenticated:true.
    const invalidInputs = ['', 123, true, {}, [], Buffer.from(PASSPHRASE), new String(PASSPHRASE)]; // eslint-disable-line no-new-wrappers
    for (const bad of invalidInputs) {
      const label = bad instanceof String || bad instanceof Buffer ? bad.constructor.name : JSON.stringify(bad);
      expectCode(() => verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: bad }),
        E.INVALID_INPUT, `verifyRestoreEvidenceAuthenticity(${label})`);
      expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: bad }),
        E.INVALID_INPUT, `verifyRestoreRuntimeManifest(${label})`);
      expectCode(() => verifyRestoreAccountEvidence({ targetDir, passphrase: bad }),
        E.INVALID_INPUT, `verifyRestoreAccountEvidence(${label})`);
    }
  } finally {
    key.fill(0);
  }

  // The evaluator must block empty/non-string/null passphrases on keyed
  // evidence instead of treating them as a verified or absent-key pass.
  for (const bad of ['', 123, null]) {
    const evaluated = evaluateRestoredEvidence({
      fixture, verified, restored, sourceBefore, planId: `w686-bad-pass-${String(bad)}`, passphrase: bad,
    });
    assert.equal(evaluated.report.verdict, 'blocked', `evaluator must block passphrase=${JSON.stringify(bad)}`);
    assert.equal(evaluated.report.authenticity.authenticated, false);
    assert.ok(hasBlocker(evaluated.report, 'restore_authenticity_unverified'));
    assert.equal(JSON.stringify(evaluated).includes(PASSPHRASE), false);
  }

  // Adapter: keyed evidence is not a pass without a key, and an empty
  // passphrase is treated as a failed authoritative verification (not a pass).
  const targetAfter = collectRestoreDrillManifest({
    profileId: 'w686-target',
    profilePath: targetDir,
    dbPath: join(targetDir, verified.meta.db.targetName),
    rootDir: targetDir,
    filePaths: verified.meta.profile.files.map((file) => file.path).sort(),
    isolated: true,
  });
  const adapterNoKey = verifyServiceRuntimeManifest(restored.runtimeManifest, { targetAfter, targetDir });
  assert.equal(adapterNoKey.ok, false);
  assert.ok(adapterNoKey.problems.includes('runtime_manifest_authenticity_unverified'));
  assert.equal(adapterNoKey.runtime, null, 'unauthenticated runtime evidence is omitted');
  assert.equal(adapterNoKey.authenticity.status, 'key-required');
  const adapterGood = verifyServiceRuntimeManifest(restored.runtimeManifest, {
    targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterGood.ok, true);
  assert.equal(adapterGood.authenticity.status, 'keyed-verified');
  assert.equal(adapterGood.authenticity.authenticated, true);
  const adapterEmpty = verifyServiceRuntimeManifest(restored.runtimeManifest, {
    targetAfter, targetDir, passphrase: '',
  });
  assert.equal(adapterEmpty.ok, false);
  assert.ok(adapterEmpty.problems.includes('runtime_manifest_authoritative_verification_failed'));
  assert.equal(adapterEmpty.runtime, null);
  const sourceAfter = collectSourceManifest(fixture, verified);
  const reportForAccount = readReport(targetDir);
  const adapterAccountNoKey = verifyServiceAccountEvidence(reportForAccount, {
    sourceBefore, sourceAfter, targetAfter, targetDir,
  });
  assert.equal(adapterAccountNoKey.ok, false);
  assert.ok(adapterAccountNoKey.problems.includes('account_evidence_authenticity_unverified'));
  assert.equal(adapterAccountNoKey.sourceAccount, null, 'unauthenticated account evidence is omitted');
  const adapterAccountGood = verifyServiceAccountEvidence(reportForAccount, {
    sourceBefore, sourceAfter, targetAfter, targetDir, passphrase: PASSPHRASE,
  });
  assert.equal(adapterAccountGood.ok, true);
  assert.equal(adapterAccountGood.authenticity.status, 'keyed-verified');
  assert.equal(adapterAccountGood.authenticity.authenticated, true);

  // The clean keyed evaluator still passes with the correct passphrase and
  // its result never carries passphrase or derived-key material.
  const cleanEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-normalization-clean', passphrase: PASSPHRASE,
  });
  assert.equal(cleanEval.report.verdict, 'pass');
  assert.equal(cleanEval.report.authenticity.authenticated, true);
  assert.equal(JSON.stringify(cleanEval).includes(PASSPHRASE), false);
  const evalKey = derivedKey(PASSPHRASE, cleanEval.report.authenticity.salt);
  assert.equal(JSON.stringify(cleanEval).includes(evalKey.toString('hex')), false);
  evalKey.fill(0);

  // v7 apply wiring: static structure check that the in-memory apply
  // passphrase is threaded through all three key-aware calls, and the new
  // error codes have safe messages/409 mapping. (Behavioural coverage lives in
  // the existing v10-r02-isolated-restore-wiring tests run separately.)
  const wiring = readFileSync(new URL('../src/v7RestoreWiring.js', import.meta.url), 'utf8');
  assert.ok(wiring.includes('svc.verifyRestoreRuntimeManifest({ targetDir: targetRoot, passphrase })'),
    'v7 apply passes passphrase to verifyRestoreRuntimeManifest');
  assert.ok(wiring.includes('svc.verifyRestoreAccountEvidence({ targetDir: targetRoot, passphrase })'),
    'v7 apply passes passphrase to verifyRestoreAccountEvidence');
  assert.match(wiring, /evaluateServiceRestoreEvidence\(\{[\s\S]{0,1600}?\n\s*passphrase,\n/,
    'v7 apply passes passphrase to evaluateServiceRestoreEvidence');
  for (const code of ['AUTHENTICITY_FAILED', 'AUTHENTICITY_TAMPERED', 'AUTHENTICITY_UNKEYED']) {
    assert.ok(wiring.includes(`[E.${code}]:`), `v7 wiring has a safe message for ${code}`);
  }
  assert.match(wiring, /if \(code === E\.AUTHENTICITY_FAILED \|\| code === E\.AUTHENTICITY_TAMPERED \|\| code === E\.AUTHENTICITY_UNKEYED\) return 409;/);
  const serviceSource = readFileSync(new URL('../src/isolatedRestoreService.js', import.meta.url), 'utf8');
  assert.ok(serviceSource.includes('timingSafeEqual(suppliedTag, expectedTag)'),
    'the 32-byte tag comparison is timingSafeEqual after the length check');
  t.diagnostic('W686 audit 4: missing/null=key-required; wrong strings=AUTHENTICITY_FAILED; empty/non-string=INVALID_INPUT; evaluator+adapter block; no pass/key/tag echo; v7 apply threads passphrase to verify+account+evaluate with safe 409 messages');
});

// ---------------------------------------------------------------------------
// 5. Symmetric-MAC boundary: the passphrase holder can re-tag.
// ---------------------------------------------------------------------------
test('W686-F2-AUDIT 5/5 — symmetric-MAC boundary: a passphrase holder can re-tag a report-only dataLoss lie and the evaluator then passes; the tag is not OS-held authentication', {
  timeout: 300_000,
}, (t) => {
  const fixture = createFixture(t, { label: 'symmetric-boundary' });
  const archive = createArchive(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: archive.archivePath, passphrase: PASSPHRASE });
  const targetDir = join(fixture.root, 'target');
  const restored = restoreArchive(fixture, archive.archivePath, targetDir);
  assert.equal(restored.ok, true);
  const sourceBefore = collectSourceManifest(fixture, verified);

  const cleanEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-symmetric-clean', passphrase: PASSPHRASE,
  });
  assert.equal(cleanEval.report.verdict, 'pass');

  // Report-only dataLoss lie, relinked. Without the key the tag does not move.
  relinkReportAndTip(targetDir, (report) => {
    const loss = report.dataComparison.dataLoss;
    loss.unintendedRows = 7;
    loss.rows = loss.intentionalRows + loss.unintendedRows;
  });
  expectCode(() => verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }),
    E.AUTHENTICITY_FAILED, 'before re-tagging the dataLoss lie is refused');

  // The passphrase holder (same symmetric key) recomputes the tag over the
  // rewritten tip receipt + report and rehashes the receipt hash.
  const reportBytes = readFileSync(reportPath(targetDir));
  const report = JSON.parse(reportBytes.toString('utf8'));
  const receipts = readReceipts(targetDir);
  const tip = receipts[receipts.length - 1];
  const originalTag = tip.authenticity.tag;
  tip.authenticity.tag = independentTag({
    receipt: tip, report, reportBytes, passphrase: PASSPHRASE, salt: tip.authenticity.salt,
  });
  assert.notEqual(tip.authenticity.tag, originalTag);
  tip.receiptHash = receiptHash(tip);
  writeReceipts(targetDir, receipts);

  const authenticity = verifyRestoreEvidenceAuthenticity({ targetDir, passphrase: PASSPHRASE });
  assert.equal(authenticity.ok, true);
  assert.equal(authenticity.authenticated, true);
  assert.equal(authenticity.status, 'keyed-verified');
  assert.equal(verifyRestoreRuntimeManifest({ targetDir, passphrase: PASSPHRASE }).authenticated, true);
  const forgedEval = evaluateRestoredEvidence({
    fixture, verified, restored, sourceBefore, planId: 'w686-symmetric-forged', passphrase: PASSPHRASE,
  });
  assert.equal(forgedEval.report.authenticity.status, 'keyed-verified');
  assert.equal(forgedEval.report.verdict, 'pass',
    'the documented symmetric boundary: the passphrase holder can forge report-only facts');
  assert.equal(forgedEval.report.blockers.length, 0);
  t.diagnostic('W686 audit 5: passphrase holder re-tagged the report-only dataLoss lie; verify=keyed-verified and evaluator verdict=pass — symmetric MAC only, no host/OS-held key or non-repudiation');
});

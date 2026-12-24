// V10 R02 / W581-F3 — INDEPENDENT validation of the w636 content-aware
// credential-value scan for isolated restore (subject commit 65605ea0).
//
// This is a NEW validation file only. It does not edit product source, an
// existing test, the ledger/CP/README/R01, or any existing evidence payload.
//
// Targeted, keychain-free: temporary synthetic SQLite databases and synthetic
// archives only. No Keychain/SecureStore/credentials import, no real account,
// device or network, no deployment or spend, no full test suite.
//
// AI evidence-level validation, NOT R02/C4 acceptance or qualification and NOT
// a release GO. The findings W637-F1..F6 are recorded in
// docs/implementation/workstreams/v10-r02-w581-f3-independent-validation.md.
// w639 (R02-W581-F3-FIXES) updated the F1..F7 pins in place: the historical
// gap characterisation now asserts the fixed fail-closed behaviour of the same
// inputs, with extra regression cases; the original findings remain recorded
// in the independent-validation doc and its w639 addendum.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { canonicalJson } from '../../../packages/shall-backup/src/encryptedBackup.js';
import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA,
  RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS as LIMITS,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  scanRestoreCredentialValues,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import { createV7RestoreCoordinator } from '../src/v7RestoreWiring.js';

const PASSPHRASE = 'synthetic-only-w637-independent-audit-passphrase';
const AT = '2026-12-23T12:00:00.000Z';
const BACKUP_ISO = '2026-12-23T13:00:00.000Z';
const RESTORE_ISO = '2026-12-23T14:00:00.000Z';
const NOW = Date.parse('2026-12-23T15:00:00.000Z');

// ---------------------------------------------------------------------------
// Synthetic token-shaped literals, assembled at runtime so the tracked-tree
// secret scanner sees no literal credential-shaped value. All are obviously
// synthetic ("W637Audit...").
// ---------------------------------------------------------------------------
const pad = (text, length) => text.padEnd(length, 'A').slice(0, length);
const GITHUB_TOKEN = ['ghp', '_', pad('W637AuditGithub', 36)].join('');
const GITLAB_TOKEN = ['glpat', '-', pad('W637AuditGitlab', 24)].join('');
const SLACK_TOKEN = ['xoxb', '-', pad('W637AuditSlack', 24)].join('');
const NPM_TOKEN = ['npm', '_', pad('W637AuditNpm', 36)].join('');
const GOOGLE_API_KEY = ['AIza', pad('W637AuditGoogle', 35)].join('');
const SENDGRID_API_KEY = ['SG', '.', pad('W637AuditSendgrid', 22), '.', pad('W637AuditSendgridSecret', 43)].join('');
const OPENAI_API_KEY = ['sk', '-proj-', pad('W637AuditOpenAI', 24)].join('');
const BEARER_TOKEN = 'W637AuditBearerToken0123456789AbCd';
const PEM_BLOCK = ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----', '\nW637AuditPemProbe\n', '-----END OPENSSH PRIVATE KEY-----'].join('');
const AWS_ACCESS_KEY_ID = ['AKIA', pad('W637AUDITPROBE', 16)].join('');
const AWS_SECRET = 'W637AuditAwsSecretAccessKeyValue0000000000';
const AWS_CONTEXT = `aws_access_key_id=${AWS_ACCESS_KEY_ID} aws_secret_access_key=${AWS_SECRET}`;

// Unprefixed opaque values: these are NOT token shapes. They exercise only the
// JSON secret-like-key layer.
const OPAQUE = 'W637AuditOpaqueCredentialValue00000000000000000000';
const OPAQUE_2 = 'W637AuditOpaqueCredentialValueTwo000000000000000000';
const OPAQUE_3 = 'W637AuditOpaqueCredentialValueThree0000000000000000';
const OPAQUE_4 = 'W637AuditOpaqueCredentialValueFour000000000000000000';
const OPAQUE_5 = 'W637AuditOpaqueCredentialValueFive000000000000000000';
const OPAQUE_6 = 'W637AuditOpaqueCredentialValueSix0000000000000000000';
const OPAQUE_7 = 'W637AuditOpaqueCredentialValueSeven00000000000000000';
const OPAQUE_8 = 'W637AuditOpaqueCredentialValueEight00000000000000000';
const OPAQUE_9 = 'W637AuditOpaqueCredentialValueNine00000000000000000';
const OPAQUE_10 = 'W637AuditOpaqueCredentialValueTen0000000000000000000';
const OPAQUE_11 = 'W637AuditOpaqueCredentialValueEleven00000000000000000';

const NORMAL_DESCRIPTION = [
  'Ordinary project description.',
  'Reference https://example.invalid/docs/prompt?mode=read only.',
  'Integrity digest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855.',
  'Bearer authentication is documented in prose but no credential is present.',
].join(' ');

const PLACEHOLDER_JSON = JSON.stringify({
  api_key: 'env:OPENAI_API_KEY',
  token: '{{ token }}',
  password: '%PASSWORD%',
  secret: 'vault:secret/data/item',
  clientSecret: 'op://vault/item/field',
  passphrase: 'ref:secret-ref',
  accessToken: '<access-token>',
  privateKey: '************',
  refreshToken: 'your_token_here',
  bearerToken: 'keychain:service/account',
  credentials: { password: '${DB_PASSWORD}' },
  apiKey: 'test-only',
  sessionKey: 'example-session-key',
  id_token: 'placeholder',
  password_hash: '[redacted]',
  nested: { token: 'null' },
});

const NORMAL_JSON = JSON.stringify({
  theme: 'dark',
  endpoint: 'https://example.invalid/api?mode=read&ref=abc#frag',
  secretExposure: 'prohibited',
  maxTokens: 1200,
  promptTokens: 42,
  tokenCount: 3,
  accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
  tokenType: 'bearer',
  secretName: 'workspace-setting',
  token: 123456,
  notes: 'No credential material; see https://example.invalid/docs and digest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855.',
});

// ---------------------------------------------------------------------------
// Fixture helpers (independent copies; nothing is imported from the w636
// test, and no production file is modified).
// ---------------------------------------------------------------------------
function seedBasics(db) {
  db.exec('BEGIN');
  try {
    const insert = (sql, ...params) => db.prepare(sql).run(...params);
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't_w637', 'w637-audit', 'W637 Audit Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o_w637', 't_w637', 'W637 Audit Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w_w637', 'o_w637', 'W637 Audit Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u_w637', 't_w637', 'owner@w637.invalid', 'W637 Audit Owner', 'org_owner', 'active');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status,description) VALUES (?,?,?,?,?,?)',
      'p_w637', 'w_w637', 'W637 audit normal project', 'existing', 'active', NORMAL_DESCRIPTION);
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a_w637_normal', AT, 't_w637', 'u_w637', 'w637.audit.normal', JSON.stringify({ n: 1, action: 'normal' }));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w637-f3-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  const applied = migrate(db);
  assert.ok(applied.length > 0, 'fixture migrates through the shipped chain');
  seedBasics(db);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  writeFileSync(join(live, 'brand.json'), '{"name":"W637 audit fixture"}\n');
  chmodSync(join(live, 'brand.json'), 0o600);
  return { root, live, dbPath, outDir: join(root, 'archives'), targetDir: join(root, 'isolated-target'), archivePath: null };
}

function mutateDb(dbPath, fn) {
  const db = new DatabaseSync(dbPath);
  try {
    fn(db);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    db.close();
  }
}

function backup(fixture) {
  mkdirSync(fixture.outDir, { recursive: true, mode: 0o700 });
  const created = createFullDatabaseBackup({
    dbPath: fixture.dbPath, dataDir: fixture.live, outDir: fixture.outDir,
    passphrase: PASSPHRASE, now: new Date(BACKUP_ISO),
  });
  fixture.archivePath = created.archivePath;
  return created;
}

function restore(fixture, extra = {}) {
  return restoreFullDatabaseBackup({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir,
    liveDataDir: fixture.live, confirm: true, now: new Date(RESTORE_ISO),
    ...extra,
  });
}

function coordinatorFor(fixture) {
  return createV7RestoreCoordinator({
    liveDataDir: fixture.live, databasePath: fixture.dbPath, now: () => NOW,
  });
}

function previewBody(fixture) {
  return { archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir };
}

function applyBody(fixture, preview) {
  return { ...previewBody(fixture), confirm: true, previewDigest: preview.previewDigest };
}

function captureThrow(fn) {
  try {
    return { threw: false, value: fn(), code: null, status: null, message: null, extra: null, details: null };
  } catch (error) {
    return {
      threw: true,
      value: null,
      code: error?.code ?? null,
      status: Number.isInteger(error?.status) ? error.status : null,
      message: String(error?.message ?? error),
      extra: error?.extra ?? null,
      details: error?.details ?? null,
    };
  }
}

function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Logical content fingerprint of every user table (live source unchanged proof). */
function logicalDbFingerprint(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const names = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    ).all().map((row) => row.name);
    const parts = [];
    for (const name of names) {
      const quoted = `"${String(name).replaceAll('"', '""')}"`;
      const rows = db.prepare(`SELECT * FROM ${quoted}`).all().map((row) => JSON.stringify(row)).sort();
      parts.push(`${name}\u0000${sha256Hex(rows.join('\n'))}`);
    }
    return sha256Hex(parts.join('\n'));
  } finally {
    db.close();
  }
}

function insertSettings(db, values) {
  const statement = db.prepare('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)');
  for (const [key, value] of Object.entries(values)) statement.run(key, value, AT);
}

function memoryDb() {
  return new DatabaseSync(':memory:');
}

function scanSingleText(text) {
  const db = memoryDb();
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run(text);
    return scanRestoreCredentialValues(db);
  } finally {
    db.close();
  }
}

function captureScan(text) {
  const db = memoryDb();
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run(text);
    try {
      return { scan: scanRestoreCredentialValues(db), code: null, details: null, message: null };
    } catch (error) {
      return { scan: null, code: error?.code ?? null, details: error?.details ?? null, message: String(error?.message ?? error) };
    }
  } finally {
    db.close();
  }
}

function nestedJson(depth, leaf) {
  let value = leaf;
  for (let index = 0; index < depth; index += 1) value = { a: value };
  return JSON.stringify(value);
}

/** Re-seal a tampered manifest report and its receipt-2 report binding. */
function resealReport(targetDir, mutateReport) {
  const reportPath = join(targetDir, 'restore-audit', 'recovery-report.json');
  const receiptsPath = join(targetDir, 'restore-audit', 'receipts.jsonl');
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  mutateReport(report);
  const { seal, ...unsignedManifest } = report.runtimeManifest;
  void seal;
  report.runtimeManifest.seal.digest = sha256Hex(canonicalJson(unsignedManifest));
  const reportBytes = Buffer.from(JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(reportPath, reportBytes);
  const receipts = readFileSync(receiptsPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const last = receipts[receipts.length - 1];
  last.artifacts.recoveryReport.sha256 = sha256Hex(reportBytes);
  last.artifacts.recoveryReport.bytes = reportBytes.length;
  const { receiptHash: ignored, ...unsignedReceipt } = last;
  void ignored;
  last.receiptHash = sha256Hex(Buffer.from(canonicalJson(unsignedReceipt), 'utf8'));
  writeFileSync(receiptsPath, receipts.map((receipt) => JSON.stringify(receipt)).join('\n') + '\n');
}

// ---------------------------------------------------------------------------
// TEST 1 — positive coverage: shapes in ordinary columns, JSON key variants,
//          qualified plural arrays and nested JSON-in-string.
// ---------------------------------------------------------------------------
test('W637 independent validation — content scan finds high-confidence shapes in ordinary text columns and JSON secret-key variants/nesting, redacted to table/column/path/kind', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?')
      .run(`${NORMAL_DESCRIPTION} ${GOOGLE_API_KEY}`, 'p_w637');
    db.prepare('UPDATE projects SET product_name = ? WHERE id = ?').run(`kp ${OPENAI_API_KEY}`, 'p_w637');
    db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(`proj ${PEM_BLOCK}`, 'p_w637');
    db.prepare('UPDATE workspaces SET name = ? WHERE id = ?').run(`ws ${SLACK_TOKEN}`, 'w_w637');
    db.prepare('UPDATE audit_events SET action = ?, payload_json = ? WHERE id = ?')
      .run(`act ${NPM_TOKEN} ${GITLAB_TOKEN}`, JSON.stringify({ note: `Bearer ${BEARER_TOKEN}`, ok: true }), 'a_w637_normal');
    insertSettings(db, {
      'w637.f3.variant.apiKey': JSON.stringify({ apiKey: OPAQUE }),
      'w637.f3.variant.API_KEY': JSON.stringify({ API_KEY: OPAQUE_2 }),
      'w637.f3.variant.access_token': JSON.stringify({ access_token: OPAQUE_3 }),
      'w637.f3.variant.clientSecret': JSON.stringify({ clientSecret: OPAQUE_4 }),
      'w637.f3.variant.password_hash': JSON.stringify({ password_hash: OPAQUE_5 }),
      'w637.f3.variant.secretValue': JSON.stringify({ secretValue: OPAQUE_6 }),
      'w637.f3.variant.authTokens': JSON.stringify({ authTokens: [OPAQUE_7] }),
      'w637.f3.variant.credentials': JSON.stringify({ credentials: [{ password: OPAQUE_8 }] }),
      'w637.f3.variant.nestedString': JSON.stringify({ wrapper: JSON.stringify({ credentials: { password: OPAQUE_9 } }) }),
      'w637.f3.variant.deep': JSON.stringify({ deep: { access: { apiKey: OPAQUE_10 } } }),
      // A token shape in a non-JSON, non-excluded text primary-key column.
      [GITHUB_TOKEN]: '{}',
    });
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify({ note: 'shape-free' }), GITHUB_TOKEN);
  });

  const db = new DatabaseSync(fixture.dbPath, { readOnly: true });
  let scan;
  try {
    scan = scanRestoreCredentialValues(db);
  } finally { db.close(); }
  assert.equal(scan.schema, ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA);
  assert.equal(scan.ok, false);
  assert.equal(scan.complete, true);

  const kinds = new Set(scan.findings.map((finding) => finding.kind));
  for (const expected of [
    'google-api-key', 'openai-api-key', 'pem-private-key-block', 'slack-token',
    'npm-token', 'gitlab-token', 'bearer-token', 'github-token', 'json-secret-key-value',
  ]) {
    assert.ok(kinds.has(expected), `expected a ${expected} finding`);
  }

  const jsonFindings = scan.findings.filter((finding) => finding.kind === 'json-secret-key-value');
  assert.equal(jsonFindings.length, 10, 'ten JSON secret-key findings from the ten variant rows');
  const jsonPaths = jsonFindings.map((finding) => `${finding.table}.${finding.column}${finding.path}`).sort();
  assert.deepEqual(jsonPaths, [
    'workforce_settings.value_json$.API_KEY',
    'workforce_settings.value_json$.access_token',
    'workforce_settings.value_json$.apiKey',
    'workforce_settings.value_json$.authTokens[0]',
    'workforce_settings.value_json$.clientSecret',
    'workforce_settings.value_json$.credentials[0].password',
    'workforce_settings.value_json$.deep.access.apiKey',
    'workforce_settings.value_json$.password_hash',
    'workforce_settings.value_json$.secretValue',
    'workforce_settings.value_json$.wrapper.credentials.password',
  ]);
  assert.ok(scan.findings.some((finding) => finding.table === 'workforce_settings' && finding.column === 'key' && finding.kind === 'github-token'),
    'a token shape in an ordinary text primary-key column is found');
  assert.ok(scan.findings.some((finding) => finding.table === 'projects' && finding.column === 'product_name' && finding.kind === 'openai-api-key'));
  assert.ok(scan.findings.some((finding) => finding.table === 'audit_events' && finding.column === 'payload_json' && finding.path === '$.note' && finding.kind === 'bearer-token'));
  assert.equal(scan.findingCount, 18, '10 JSON secret-key findings + 8 high-confidence token-shape findings');
  assert.equal(scan.findingCount, scan.findings.length);
  assert.equal(scan.findingsTruncated, false);

  const serialized = JSON.stringify(scan);
  for (const secretValue of [
    GOOGLE_API_KEY, OPENAI_API_KEY, SLACK_TOKEN, NPM_TOKEN, GITLAB_TOKEN, BEARER_TOKEN, GITHUB_TOKEN,
    OPAQUE, OPAQUE_2, OPAQUE_3, OPAQUE_4, OPAQUE_5, OPAQUE_6, OPAQUE_7, OPAQUE_8, OPAQUE_9, OPAQUE_10,
  ]) {
    assert.equal(serialized.includes(secretValue), false, 'the scan never records a matched value');
  }
  for (const finding of scan.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ['column', 'kind', 'matchLength', 'path', 'rowRef', 'table']);
  }
  assert.ok(scan.findings.every((finding) => Number.isFinite(finding.matchLength) && finding.matchLength > 0));
});

// ---------------------------------------------------------------------------
// TEST 2 — negative controls: placeholders/templates/env refs, URLs, SHA-256
//          hex, prose and policy/counter keys are not flagged and restore
//          verbatim with a zero-finding, sealed scan.
// ---------------------------------------------------------------------------
test('W637 independent validation — placeholders, templates, env/keychain refs, URLs, SHA-256 hex, prose and policy/counter keys are NOT flagged; clean restore preserves them and seals a zero-finding scan', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, {
      'w637.f3.negative.placeholders': PLACEHOLDER_JSON,
      'w637.f3.negative.normal': NORMAL_JSON,
    });
    db.prepare('UPDATE audit_events SET payload_json = ? WHERE id = ?')
      .run(JSON.stringify({ note: NORMAL_DESCRIPTION, items: [1, 2, 3], flag: true }), 'a_w637_normal');
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);

  const directDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  let directScan;
  try { directScan = scanRestoreCredentialValues(directDb); } finally { directDb.close(); }
  assert.equal(directScan.ok, true, 'placeholder/normal controls are all clean');
  assert.equal(directScan.findingCount, 0);

  backup(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, true);
  assert.equal(verified.credentialScan.findingCount, 0);

  const restored = restore(fixture);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  const valueScan = restored.hardening.credentialScan.valueScan;
  assert.equal(valueScan.ok, true);
  assert.equal(valueScan.complete, true);
  assert.equal(valueScan.findingCount, 0);
  assert.equal(valueScan.findingsTruncated, false);
  assert.ok(valueScan.scanned.textValues > 0);
  assert.ok(valueScan.scanned.jsonDocuments >= 2);
  assert.equal(restored.hardening.totals.credentialValuesFound, 0);
  assert.ok(Array.isArray(restored.hardening.credentialScan.excludedTableColumns));
  assert.deepEqual(valueScan.limits, { ...LIMITS });
  assert.match(valueScan.heuristic, /content-aware/i);

  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w637.f3.negative.placeholders').value_json,
      PLACEHOLDER_JSON, 'placeholder values survive the restore verbatim (not scrubbed)');
    assert.equal(targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w637.f3.negative.normal').value_json,
      NORMAL_JSON);
    assert.equal(targetDb.prepare('SELECT description FROM projects WHERE id = ?').get('p_w637').description, NORMAL_DESCRIPTION);
    assert.equal(targetDb.prepare('SELECT count(*) AS c FROM sessions').get().c, 0);
  } finally { targetDb.close(); }

  const reportRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const receiptRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  const report = JSON.parse(reportRaw);
  const receipts = receiptRaw.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.ok, true);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.findingCount, 0);
  assert.equal(receipts.length, 2);
  assert.equal(receipts[1].chainEpoch, 2);
  assert.equal(receipts[1].hardening.credentialScan.valueScan.ok, true);
  assert.equal(receipts[1].hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(report.hardening.credentialScan.heuristic.includes('not credential-scanned'), false);
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source rows unchanged');
});

// ---------------------------------------------------------------------------
// TEST 3 — wiring refusal: preview/apply 409, no previewDigest, no target,
//          structured redacted findings, impossible apply after refusal.
// ---------------------------------------------------------------------------
test('W637 independent validation — preview refuses a credential-bearing archive with 409 restore/credential-shaped-value and NO previewDigest; no target is published and no surface echoes the token', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637.f3.refusal': JSON.stringify({ api_key: OPAQUE }) });
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637');
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);

  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true, 'archive authenticity/integrity still verifies');
  assert.equal(verified.credentialScan.ok, false);
  assert.equal(verified.credentialScan.findingCount, 2);
  assert.equal(JSON.stringify(verified).includes(GITHUB_TOKEN), false, 'verification result never carries the token');
  assert.equal(JSON.stringify(verified).includes(OPAQUE), false, 'verification result never carries the JSON secret');

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.match(preview.message, /projects\.description/);
  assert.match(preview.message, /workforce_settings\.value_json/);
  assert.match(preview.message, /\$\.api_key/);
  assert.equal(preview.message.includes(GITHUB_TOKEN), false);
  assert.equal(preview.message.includes(OPAQUE), false);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(OPAQUE), false);
  assert.ok(Array.isArray(preview.extra.blockers) && preview.extra.blockers.length > 0);
  assert.equal(preview.extra.blockers[0].code, 'restore/credential-shaped-value');
  assert.equal(preview.extra.previewDigest, undefined, 'no previewDigest is issued with the refusal');
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra, 'previewDigest'), false);
  assert.equal(preview.extra.credentialScan.ok, false);
  assert.equal(preview.extra.credentialScan.findingCount, 2);
  assert.equal(preview.extra.credentialScan.findings.length, 2);
  assert.ok(preview.extra.credentialScan.findings.length <= 12);
  for (const finding of preview.extra.credentialScan.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ['column', 'kind', 'path', 'rowRef', 'table']);
  }
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged after refused preview');

  // A guessed digest cannot turn the refused preview into an apply.
  const noPreview = captureThrow(() => co.apply({
    ...previewBody(fixture), confirm: true, previewDigest: '0'.repeat(64),
  }));
  assert.equal(noPreview.threw, true);
  assert.equal(noPreview.status, 409);
  assert.equal(noPreview.code, 'restore/preview-required');
  assert.equal(existsSync(fixture.targetDir), false);

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(direct.message, /projects\.description/);
  assert.equal(direct.message.includes(GITHUB_TOKEN), false, 'service refusal message never echoes the token');
  assert.equal(direct.message.includes(OPAQUE), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(GITHUB_TOKEN), false, 'structured refusal details never echo it');
  assert.equal(JSON.stringify(direct.details ?? {}).includes(OPAQUE), false);
  assert.equal(direct.details.credentialScan.ok, false);
  assert.equal(direct.details.credentialScan.findingCount, 2);
  assert.equal(direct.details.credentialScan.findings[0].column, 'description');
  assert.equal(existsSync(fixture.targetDir), false, 'fail-closed restore publishes no target directory or DB');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source rows unchanged after refusal');

  // A clean retry (credential removed, fresh archive) succeeds and its audit
  // evidence carries a completed zero-finding scan and never the old values.
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(NORMAL_DESCRIPTION, 'p_w637');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run('w637.f3.refusal');
  });
  const liveAfterCleanup = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);
  const cleanPreview = co.preview(previewBody(fixture));
  assert.equal(cleanPreview.ok, true);
  const applied = co.apply(applyBody(fixture, cleanPreview));
  assert.equal(applied.restored, true);
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveAfterCleanup);
  const reportRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const receiptRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  const report = JSON.parse(reportRaw);
  const receipts = receiptRaw.trim().split('\n').map((line) => JSON.parse(line));
  for (const [label, raw] of [['report', reportRaw], ['receipts', receiptRaw], ['manifest', JSON.stringify(report.runtimeManifest)]]) {
    assert.equal(raw.includes(GITHUB_TOKEN), false, `${label} must not contain the old token`);
    assert.equal(raw.includes(OPAQUE), false, `${label} must not contain the old JSON secret`);
  }
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(receipts[1].hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
});

// ---------------------------------------------------------------------------
// TEST 4 — apply re-checks the archive: a preview digest issued for a clean
//          archive cannot be used after the archive bytes are swapped for a
//          credential-bearing archive at the same path.
// ---------------------------------------------------------------------------
test('W637 independent validation — a clean previewDigest cannot apply a credential-bearing archive swapped in at the same path: apply re-verifies and refuses 409 with no target', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const cleanArchivePath = fixture.archivePath;
  const cleanBytes = readFileSync(cleanArchivePath);
  const co = coordinatorFor(fixture);
  const cleanPreview = co.preview(previewBody(fixture));
  assert.equal(cleanPreview.ok, true);

  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637');
  });
  backup(fixture);
  const credentialArchivePath = fixture.archivePath;
  assert.notEqual(credentialArchivePath, cleanArchivePath);
  writeFileSync(cleanArchivePath, readFileSync(credentialArchivePath));
  assert.notEqual(sha256Hex(readFileSync(cleanArchivePath)), sha256Hex(cleanBytes), 'archive bytes at the previewed path were swapped');

  const swapped = captureThrow(() => co.apply({
    archivePath: cleanArchivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir,
    confirm: true, previewDigest: cleanPreview.previewDigest,
  }));
  assert.equal(swapped.threw, true);
  assert.equal(swapped.status, 409);
  assert.equal(swapped.code, 'restore/credential-shaped-value');
  assert.equal(String(swapped.message).includes(GITHUB_TOKEN), false);
  assert.equal(existsSync(fixture.targetDir), false, 'swapped credential archive publishes no target');
});

// ---------------------------------------------------------------------------
// TEST 5 — ordering: the archive scan refuses before target preflight, so a
//          pre-existing target directory is neither reported as the error nor
//          touched, and a fresh parent receives no new entries.
// ---------------------------------------------------------------------------
test('W637 independent validation — archive credential scan runs before target preflight/creation: existing target stays untouched, no new files appear', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637');
  });
  backup(fixture);

  // Pre-existing target: TARGET_EXISTS would be the preflight error. The
  // credential refusal must win because the archive scan runs first.
  mkdirSync(fixture.targetDir, { mode: 0o700 });
  writeFileSync(join(fixture.targetDir, 'sentinel.txt'), 'pre-existing target must survive\n');
  const preexisting = captureThrow(() => restore(fixture));
  assert.equal(preexisting.threw, true);
  assert.equal(preexisting.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.notEqual(preexisting.code, E.TARGET_EXISTS, 'credential scan precedes target preflight');
  assert.equal(existsSync(join(fixture.targetDir, 'sentinel.txt')), true, 'the refusal did not remove a pre-existing target');
  assert.equal(readFileSync(join(fixture.targetDir, 'sentinel.txt'), 'utf8'), 'pre-existing target must survive\n');
  assert.deepEqual(readdirSync(fixture.targetDir), ['sentinel.txt']);
  rmSync(fixture.targetDir, { recursive: true, force: true });

  // Fresh target: no filesystem entries are added at all before the refusal.
  const entriesBefore = readdirSync(fixture.root).sort();
  const fresh = captureThrow(() => restore(fixture));
  assert.equal(fresh.threw, true);
  assert.equal(fresh.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(existsSync(fixture.targetDir), false, 'no target directory is created');
  assert.deepEqual(readdirSync(fixture.root).sort(), entriesBefore, 'the refused restore leaves the parent unchanged');
});

// ---------------------------------------------------------------------------
// TEST 6 — post-migration gate: a clean archive whose restored DB gains a
//          credential during migration is refused inside the hardening
//          transaction; the target is removed and a clean re-run succeeds.
// ---------------------------------------------------------------------------
test('W637 independent validation — a clean archive that gains a credential during migration is refused by the post-migration in-transaction scan; target rolled back/removed and clean retry succeeds', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const archiveVerified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(archiveVerified.credentialScan.ok, true, 'the archive itself is clean; the credential is migration-added');

  let migrationSawCredential = false;
  const migrationsWithInjectedCredential = (db) => {
    const applied = migrate(db);
    db.prepare('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)')
      .run('w637.f3.migration.injected', JSON.stringify({ api_key: OPAQUE }), AT);
    migrationSawCredential = true;
    return applied;
  };
  const refused = captureThrow(() => restore(fixture, { migrations: migrationsWithInjectedCredential }));
  assert.equal(migrationSawCredential, true);
  assert.equal(refused.threw, true);
  assert.equal(refused.code, E.CREDENTIAL_VALUE_DETECTED, 'the post-migration scan refuses the migration-added credential');
  assert.match(refused.message, /workforce_settings\.value_json/);
  assert.match(refused.message, /\$\.api_key/);
  assert.equal(refused.message.includes(OPAQUE), false, 'the post-migration refusal never echoes the value');
  assert.equal(JSON.stringify(refused.details ?? {}).includes(OPAQUE), false);
  assert.equal(existsSync(fixture.targetDir), false, 'the failed target is rolled back and removed');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');

  // The same clean archive still restores through the normal migration path.
  const clean = restore(fixture);
  assert.equal(clean.ok, true);
  assert.equal(clean.hardening.credentialScan.valueScan.ok, true);
  assert.equal(clean.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(existsSync(join(fixture.targetDir, 'shall-control-center.db')), true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
});

// ---------------------------------------------------------------------------
// TEST 7 — fixed caps (tables, columns, rows, field chars, total chars):
//          at-limit scans complete; one past the limit throws the typed limit
//          error and never reports a partial scan as safe.
// ---------------------------------------------------------------------------
test('W637 independent validation — scan caps hold exactly at the boundary and fail closed one past it (tables/columns/rows/field chars/total chars)', () => {
  // maxTables
  {
    const db = memoryDb();
    db.exec('BEGIN');
    for (let index = 0; index < LIMITS.maxTables; index += 1) db.exec(`CREATE TABLE t${index}(id INTEGER PRIMARY KEY, v TEXT)`);
    db.exec('COMMIT');
    const atLimit = scanRestoreCredentialValues(db);
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.scanned.tables, LIMITS.maxTables);
    db.exec('CREATE TABLE t_overflow(id INTEGER PRIMARY KEY)');
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxTables');
    db.close();
  }

  // maxColumnsPerTable
  {
    const wide = (count) => `CREATE TABLE t(${Array.from({ length: count }, (_, index) => `c${index} TEXT`).join(', ')})`;
    const dbAt = memoryDb();
    dbAt.exec(wide(LIMITS.maxColumnsPerTable));
    const atLimit = scanRestoreCredentialValues(dbAt);
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.scanned.columns, LIMITS.maxColumnsPerTable);
    dbAt.close();
    const dbOver = memoryDb();
    dbOver.exec(wide(LIMITS.maxColumnsPerTable + 1));
    const over = captureScanDb(dbOver);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxColumnsPerTable');
    dbOver.close();
  }

  // maxRowsPerTable
  {
    const db = memoryDb();
    db.exec('CREATE TABLE many(id INTEGER PRIMARY KEY, v TEXT)');
    db.exec('BEGIN');
    const insert = db.prepare('INSERT INTO many(id, v) VALUES (?, ?)');
    for (let index = 0; index < LIMITS.maxRowsPerTable; index += 1) insert.run(index, null);
    db.exec('COMMIT');
    const atLimit = scanRestoreCredentialValues(db);
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.scanned.rows, LIMITS.maxRowsPerTable);
    insert.run(LIMITS.maxRowsPerTable, null);
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxRowsPerTable');
    db.close();
  }

  // maxFieldChars
  {
    const db = memoryDb();
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run('a'.repeat(LIMITS.maxFieldChars));
    const atLimit = scanRestoreCredentialValues(db);
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.scanned.chars, LIMITS.maxFieldChars);
    db.prepare('UPDATE t SET v = ?').run('a'.repeat(LIMITS.maxFieldChars + 1));
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxFieldChars');
    assert.equal(over.message.includes('a'.repeat(100)), false, 'the limit error never echoes the oversized value');
    db.close();
  }

  // maxTotalChars
  {
    const db = memoryDb();
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.exec('BEGIN');
    const insert = db.prepare('INSERT INTO t(id, v) VALUES (?, ?)');
    const one = 'a'.repeat(LIMITS.maxFieldChars);
    for (let index = 0; index < LIMITS.maxTotalChars / LIMITS.maxFieldChars; index += 1) insert.run(index, one);
    db.exec('COMMIT');
    const atLimit = scanRestoreCredentialValues(db);
    assert.equal(atLimit.ok, true);
    assert.equal(atLimit.scanned.chars, LIMITS.maxTotalChars);
    insert.run(LIMITS.maxTotalChars / LIMITS.maxFieldChars, one);
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxTotalChars');
    db.close();
  }
});

/** Scan a DB that may be over a limit; returns the typed error details. */
function captureScanDb(db) {
  try {
    const scan = scanRestoreCredentialValues(db);
    return { scan, code: null, details: null, message: null };
  } catch (error) {
    return { scan: null, code: error?.code ?? null, details: error?.details ?? null, message: String(error?.message ?? error) };
  }
}

// ---------------------------------------------------------------------------
// TEST 8 — JSON depth boundary, findings cap/truncation honesty.
// ---------------------------------------------------------------------------
test('W637 independent validation — JSON depth cap is exact (32 allowed / 33 refused) and the findings cap truncates storage but not the findingCount', () => {
  // maxJsonDepth
  {
    const db = memoryDb();
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run(nestedJson(LIMITS.maxJsonDepth, 'leaf'));
    const atLimit = scanRestoreCredentialValues(db);
    assert.equal(atLimit.ok, true, 'depth equal to maxJsonDepth is scanned completely');
    db.prepare('UPDATE t SET v = ?').run(nestedJson(LIMITS.maxJsonDepth + 1, 'leaf'));
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxJsonDepth');
    assert.equal(over.message.includes('leaf'), false);
    db.close();
  }

  // maxFindings: storage truncates, findingCount continues to count.
  {
    const db = memoryDb();
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    const obj = {};
    for (let index = 0; index < LIMITS.maxFindings + 5; index += 1) obj[`k${index}`] = { api_key: `W637AuditTruncationValue${index}` };
    db.prepare('INSERT INTO t(v) VALUES (?)').run(JSON.stringify(obj));
    const scan = scanRestoreCredentialValues(db);
    assert.equal(scan.ok, false);
    assert.equal(scan.complete, true);
    assert.equal(scan.findingCount, LIMITS.maxFindings + 5, 'findingCount is honest after truncation');
    assert.equal(scan.findings.length, LIMITS.maxFindings);
    assert.equal(scan.findingsTruncated, true);
    db.close();
  }
});

// ---------------------------------------------------------------------------
// TEST 9 — malformed JSON behaviour and JSON-in-string recursion (W637-F3
//          fixed by w639: JSON string scalars and double-encoded objects are
//          recursed, with the existing maxJsonDepth cap failing closed).
// ---------------------------------------------------------------------------
test('W637 independent validation — malformed JSON still gets the raw token-shape scan; nested JSON-in-string layers are walked; JSON-encoded scalars and double-encoded objects are now recursed (W637-F3 fixed by w639)', () => {
  // A token shape in malformed JSON is still found by the raw-text shape scan.
  const malformedWithShape = captureScan(`{"api_key": "${GITHUB_TOKEN}"`);
  assert.equal(malformedWithShape.scan.ok, false);
  assert.ok(malformedWithShape.scan.findings.some((finding) => finding.kind === 'github-token' && finding.path === null));

  // Unprefixed secret under a secret-like key in malformed JSON is NOT found
  // (documented residual: the shape scan cannot see an unprefixed value).
  const malformedUnprefixed = captureScan(`{"api_key":"${OPAQUE}"`);
  assert.equal(malformedUnprefixed.scan.ok, true);
  assert.equal(malformedUnprefixed.scan.findingCount, 0);

  // One object-wrapped JSON-in-string layer is parsed and walked recursively.
  const wrapped = scanSingleText(JSON.stringify({ wrapper: JSON.stringify({ credentials: { password: OPAQUE_2 } }) }));
  assert.equal(wrapped.ok, false);
  assert.ok(wrapped.findings.some((finding) => finding.path === '$.wrapper.credentials.password'
    && finding.kind === 'json-secret-key-value'));

  // Escaped JSON key names are decoded by JSON.parse before the key predicate.
  const escapedKey = scanSingleText('{"api\\u005fkey":"' + OPAQUE_3 + '"}');
  assert.equal(escapedKey.ok, false);
  assert.ok(escapedKey.findings.some((finding) => finding.path === '$.api_key'));

  // W637-F3 fixed by w639: a top-level JSON string scalar that itself encodes
  // a JSON object is parsed and walked; the secret is found under its decoded path.
  const stringScalar = scanSingleText(JSON.stringify('{"password":"' + OPAQUE_4 + '"}'));
  assert.equal(stringScalar.ok, false, 'W637-F3 fixed: top-level JSON string scalar is recursed');
  assert.ok(stringScalar.findings.some((finding) => finding.path === '$.password'
    && finding.kind === 'json-secret-key-value'));
  const doubleEncoded = scanSingleText(JSON.stringify(JSON.stringify({ password: OPAQUE_5 })));
  assert.equal(doubleEncoded.ok, false, 'W637-F3 fixed: double-encoded JSON object is recursed');
  assert.ok(doubleEncoded.findings.some((finding) => finding.path === '$.password'
    && finding.kind === 'json-secret-key-value'));
  const decodedScalar = scanSingleText(JSON.stringify('{"password":"' + OPAQUE_5 + '"}'));
  assert.equal(JSON.stringify(decodedScalar).includes(OPAQUE_5), false, 'the decoded secret is never echoed');

  // A string scalar nested inside a normal JSON object is recursed too.
  const nestedScalar = scanSingleText(JSON.stringify({
    wrapper: JSON.stringify('{"password":"' + OPAQUE_6 + '"}'),
  }));
  assert.equal(nestedScalar.ok, false, 'nested JSON-encoded scalar object is recursed');
  assert.ok(nestedScalar.findings.some((finding) => finding.path === '$.wrapper.password'));

  // W637-F3: encoded nesting consumes the existing maxJsonDepth cap and an
  // excessive encoded structure fails closed with the typed limit error.
  const encoded = (payload, layers) => {
    let text = JSON.stringify(payload);
    for (let index = 0; index < layers; index += 1) text = JSON.stringify(text);
    return text;
  };
  const wrapEncoded = (text, layers) => `${'{"a":'.repeat(layers)}${text}${'}'.repeat(layers)}`;
  // 21 object wrappers + 10 string layers + the leaf string = depth 32 (allowed),
  // 22 wrappers = depth 33 (refused). Small inputs keep the test quick.
  const boundaryAllowed = scanSingleText(wrapEncoded(encoded({ password: OPAQUE_7 }, 10), 21));
  assert.equal(boundaryAllowed.ok, false, 'encoded nesting at the depth cap is still scanned');
  assert.ok(boundaryAllowed.findings.some((finding) => finding.path.endsWith('.password')));
  const boundaryOver = captureScan(wrapEncoded(encoded({ password: OPAQUE_7 }, 10), 22));
  assert.equal(boundaryOver.scan, null);
  assert.equal(boundaryOver.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(boundaryOver.details.limit, 'maxJsonDepth');
  assert.equal(JSON.stringify(boundaryOver.details ?? {}).includes(OPAQUE_7), false,
    'the depth-limit error never echoes the leaf secret');
});

// ---------------------------------------------------------------------------
// TEST 10 (a-e) — W637 findings F1..F6 fixed by w639. These replace the old
// gap-characterisation pins in place: the same inputs now fail closed and the
// redacted finding never echoes a matched credential or token-shaped key.
// ---------------------------------------------------------------------------
test('W639-F1 fixed — a high-confidence token as a JSON object key is found, path-redacted, never echoed, and refused end-to-end with no target published', (t) => {
  const tokenKeyDoc = JSON.stringify({ [GITHUB_TOKEN]: 'placeholder-only' });
  const tokenKeyScan = scanSingleText(tokenKeyDoc);
  assert.equal(tokenKeyScan.ok, false, 'w639 F1: token-shaped JSON key is reported');
  assert.equal(tokenKeyScan.findingCount, 1);
  assert.equal(tokenKeyScan.findings[0].kind, 'github-token');
  assert.equal(tokenKeyScan.findings[0].path, '$[<redacted-key>]');
  assert.equal(JSON.stringify(tokenKeyScan).includes(GITHUB_TOKEN), false,
    'the token-shaped key is never echoed by the scan');

  // A JSON-escaped token key is decoded before the key shape scan too.
  const escapedTokenKeyDoc = `{"ghp\\u005f${GITHUB_TOKEN.slice(4)}":"placeholder-only"}`;
  const escapedKeyScan = scanSingleText(escapedTokenKeyDoc);
  assert.equal(escapedKeyScan.ok, false, 'an escaped token-shaped key is decoded and reported');
  assert.equal(JSON.stringify(escapedKeyScan).includes(GITHUB_TOKEN), false);

  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w639.f1.token_key': tokenKeyDoc });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true, 'archive authenticity still verifies');
  assert.equal(verified.credentialScan.ok, false, 'w639 F1: archive scan reports unsafe');
  assert.equal(verified.credentialScan.findingCount, 1);
  assert.equal(verified.credentialScan.findings[0].path, '$[<redacted-key>]');
  assert.equal(JSON.stringify(verified).includes(GITHUB_TOKEN), false,
    'the verification result never echoes the token-shaped key');

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(preview.extra.previewDigest, undefined, 'no previewDigest is issued');
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(GITHUB_TOKEN), false,
    'the preview refusal never echoes the token-shaped key');
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(direct.message.includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(existsSync(fixture.targetDir), false, 'no target DB is published with the token key');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');
});

test('W639-F2 fixed — duplicate JSON keys are all walked regardless of order (nested JSON-in-string and escaped key aliases included), so a shadowed credential value is refused', () => {
  const dupShadowed = scanSingleText(`{"api_key":"${OPAQUE}","api_key":"changeme"}`);
  assert.equal(dupShadowed.ok, false, 'w639 F2: first duplicate (credential) value is not hidden by a later placeholder');
  assert.ok(dupShadowed.findings.some((finding) => finding.path === '$.api_key'
    && finding.kind === 'json-secret-key-value'));
  const dupLastReal = scanSingleText(`{"api_key":"changeme","api_key":"${OPAQUE}"}`);
  assert.equal(dupLastReal.ok, false, 'the last duplicate value is still flagged');

  // Both duplicate values are checked; a high-confidence shape in a shadowed
  // non-secret key is also found.
  const dupShape = scanSingleText(`{"note":"${GITHUB_TOKEN}","note":"ordinary"}`);
  assert.equal(dupShape.ok, false, 'a shape in a shadowed duplicate value is found');
  assert.ok(dupShape.findings.some((finding) => finding.kind === 'github-token' && finding.path === '$.note'));

  // Nested JSON-in-string duplicate keys are preserved by the recursive parse.
  const nestedDup = scanSingleText(JSON.stringify({
    wrapper: `{"api_key":"${OPAQUE_2}","api_key":"changeme"}`,
  }));
  assert.equal(nestedDup.ok, false, 'duplicate keys inside a JSON-in-string value are walked');
  assert.ok(nestedDup.findings.some((finding) => finding.path === '$.wrapper.api_key'));

  // An escaped key alias decodes to the same key and its shadowed value is walked.
  const escapedDup = scanSingleText(`{"api_key":"${OPAQUE_3}","api\\u005fkey":"changeme"}`);
  assert.equal(escapedDup.ok, false, 'escaped duplicate key aliases keep both values visible');
  assert.ok(escapedDup.findings.some((finding) => finding.path === '$.api_key'));

  // Duplicate placeholder-only fields carry no credential material and stay clean.
  const bothPlaceholders = scanSingleText('{"api_key":"changeme","api_key":"placeholder"}');
  assert.equal(bothPlaceholders.ok, true, 'duplicate placeholder-only fields are not credential material');
});

test('W639-F4/F6 fixed — bare "tokens" containers and numeric/version/plural key variants are flagged while counters and tokenPolicy remain clean', () => {
  for (const [label, value, path] of [
    ['tokens array', { tokens: [OPAQUE_3] }, '$.tokens[0]'],
    ['tokens object', { tokens: { access: OPAQUE_4 } }, '$.tokens.access'],
    ['qualified accessTokens', { accessTokens: [OPAQUE_5] }, '$.accessTokens[0]'],
  ]) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, false, `w639 F4: ${label} is flagged`);
    assert.ok(scan.findings.some((finding) => finding.path === path
      && finding.kind === 'json-secret-key-value'), `${label} path ${path}`);
  }
  for (const key of [
    'apiKey2', 'api_key_v2', 'password1', 'clientSecret2', 'token2', 'apiKeys', 'tokens_v2',
    'password_hash_v2', 'accessKey_1', 'refreshToken2',
  ]) {
    const scan = scanSingleText(JSON.stringify({ [key]: OPAQUE_6 }));
    assert.equal(scan.ok, false, `w639 F6/F4: ${key} is flagged`);
    assert.ok(scan.findings.some((finding) => finding.kind === 'json-secret-key-value'));
    assert.equal(JSON.stringify(scan).includes(OPAQUE_6), false);
  }
  // Usage counters (numeric or string), tokenPolicy and metadata keys stay clean.
  const clean = scanSingleText(JSON.stringify({
    maxTokens: 1200,
    promptTokens: 42,
    maxTokensLabel: 'unlimited',
    tokenCount: 3,
    tokenType: 'bearer',
    tokenPolicy: OPAQUE_6,
    accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
    tokenPolicyVersion: 'v2',
  }));
  assert.equal(clean.ok, true, `counters/tokenPolicy/metadata must not be flagged: ${JSON.stringify(clean.findings)}`);
});

test('W639-F5 fixed — benign authorization/cookie policy values are not flagged; credential values and shapes under those keys still are', () => {
  for (const value of [
    { authorization: 'required' },
    { authorization: 'optional' },
    { authorization: 'none' },
    { authorization: 'allow' },
    { cookie: 'sameSite=lax' },
    { cookies: 'sameSite=lax' },
    { cookies: 'secure; httponly; sameSite=strict' },
  ]) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, true, `${JSON.stringify(value)} is policy metadata, not credential material`);
    assert.equal(scan.findingCount, 0);
  }
  for (const [label, value] of [
    ['Bearer scheme', { authorization: `Bearer ${BEARER_TOKEN}` }],
    ['Basic scheme', { authorization: `Basic ${Buffer.from('W639 synthetic user:password').toString('base64')}` }],
    ['opaque authorization', { authorization: OPAQUE_7 }],
    ['session cookie', { cookies: `sessionid=${OPAQUE_8}; Path=/; HttpOnly` }],
    ['cookie shape', { cookies: GITHUB_TOKEN }],
  ]) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, false, `w639 F5: ${label} is still flagged`);
    assert.ok(scan.findings.some((finding) => finding.kind === 'json-secret-key-value'
      || finding.kind === 'bearer-token' || finding.kind === 'github-token'), label);
    assert.equal(JSON.stringify(scan).includes(OPAQUE_7), false);
    assert.equal(JSON.stringify(scan).includes(OPAQUE_8), false);
    assert.equal(JSON.stringify(scan).includes(GITHUB_TOKEN), false);
    assert.equal(JSON.stringify(scan).includes(BEARER_TOKEN), false);
  }
});

// ---------------------------------------------------------------------------
// TEST 11 — the sealed manifest requires credentialScan and the verifier
//           re-scans the target DB: a re-sealed manifest with a wrong scanned
//           count (or without the field) is refused as tampered.
// ---------------------------------------------------------------------------
test('W637 independent validation — verifyRestoreRuntimeManifest re-scans the target: a re-sealed manifest with a wrong credentialScan scanned count, and one missing credentialScan, are both rejected', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const restored = restore(fixture);
  assert.equal(restored.ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);

  // A. Re-seal the manifest after changing a scanned count. The audit chain
  // and manifest seal are made self-consistent; the fresh scan must still win.
  resealReport(fixture.targetDir, (report) => {
    report.runtimeManifest.restoredState.credentialScan.scanned.textValues += 1;
  });
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true, 'recomputed audit chain is internally consistent');
  const mismatched = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir }));
  assert.equal(mismatched.threw, true);
  assert.equal(mismatched.code, E.RUNTIME_MANIFEST_TAMPERED);
  assert.match(mismatched.message, /credential value scan no longer matches the restored DB/);

  // B. Drop credentialScan entirely and re-seal; the required-field check
  // fails closed.
  resealReport(fixture.targetDir, (report) => {
    delete report.runtimeManifest.restoredState.credentialScan;
  });
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  const missing = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir }));
  assert.equal(missing.threw, true);
  assert.equal(missing.code, E.RUNTIME_MANIFEST_TAMPERED);
  assert.match(missing.message, /does not declare a completed zero-finding credential value scan/);
});

// ---------------------------------------------------------------------------
// TEST 12 — documented exclusions: a token in an excluded table is removed by
//           the backup policy before the scan and never reaches the target;
//           an allow-listed evidence column is skipped by the value scan.
// ---------------------------------------------------------------------------
test('W637 independent validation — a token in an excluded table is emptied by the backup policy (not scanned/never restored), and the documented allow-listed evidence column is exempt from the value scan', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('INSERT INTO sessions(id, user_id, expires_at, device_info) VALUES (?,?,?,?)')
      .run('s_w637_excluded', 'u_w637', '2030-01-01T00:00:00.000Z', `device ${GITHUB_TOKEN}`);
  });
  const sourceDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const sourceScan = scanRestoreCredentialValues(sourceDb);
    assert.equal(sourceScan.ok, true, 'excluded table rows are outside the value scan');
  } finally { sourceDb.close(); }

  backup(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.credentialScan.ok, true, 'excluded rows are not in the archive scan');
  const restored = restore(fixture);
  assert.equal(restored.ok, true, 'restore succeeds because the excluded row was emptied from the archive');

  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 0, 'excluded table is empty in the restored DB');
  } finally { targetDb.close(); }

  // Documented allow-list exemption (policy characterisation): a value scan on
  // a database with the allow-listed evidence column does not flag its value.
  const db = memoryDb();
  db.exec('CREATE TABLE task_leases(id INTEGER PRIMARY KEY, fencing_token TEXT)');
  db.prepare('INSERT INTO task_leases(id, fencing_token) VALUES (?, ?)').run(1, GITHUB_TOKEN);
  const allowed = scanRestoreCredentialValues(db);
  assert.equal(allowed.ok, true, 'task_leases.fencing_token is a documented non-credential evidence column');
  assert.equal(allowed.scanned.columns, 1, 'only the id column, not the allow-listed column, is counted');
  db.close();
});

// ---------------------------------------------------------------------------
// TEST 13 — W637-F7 fixed by w639: the wiring guard no longer treats a missing
//           credentialScan as safe. A missing, non-object or non-ok scan via
//           the coordinator service seam fails closed in BOTH preview and
//           apply (the shipped verifyFullDatabaseBackup always returns the
//           scan; this closes the defense-in-depth seam only).
// ---------------------------------------------------------------------------
test('W639-F7 fixed — preview and apply fail closed when the verify seam returns a missing, non-object or non-ok credentialScan (409 restore/credential-shaped-value, no previewDigest, no target)', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w639.f7.missing_scan': JSON.stringify({ api_key: OPAQUE }) });
  });
  backup(fixture);
  const real = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(real.credentialScan.ok, false, 'the real service reports the credential');

  const missing = { ...real };
  delete missing.credentialScan;
  const cleanSeam = {
    ...real,
    credentialScan: { ...real.credentialScan, ok: true, complete: true, findingCount: 0, findings: [], findingsTruncated: false },
  };
  const variants = [
    ['missing', missing],
    ['non-object', { ...real, credentialScan: 'not-an-object' }],
    ['not-ok', { ...real, credentialScan: { ...real.credentialScan, ok: false } }],
    ['truthy-non-boolean-ok', { ...real, credentialScan: { ...real.credentialScan, ok: 'true' } }],
  ];

  for (const [label, invalid] of variants) {
    const co = createV7RestoreCoordinator({
      liveDataDir: fixture.live, databasePath: fixture.dbPath, now: () => NOW,
      service: { verifyFullDatabaseBackup: () => invalid },
    });
    const preview = captureThrow(() => co.preview(previewBody(fixture)));
    assert.equal(preview.threw, true, `${label}: preview must fail closed`);
    assert.equal(preview.code, 'restore/credential-shaped-value');
    assert.equal(preview.status, 409);
    assert.equal(preview.extra.previewDigest, undefined, `${label}: no previewDigest is issued`);
    assert.equal(Object.prototype.hasOwnProperty.call(preview.extra, 'previewDigest'), false);
    assert.equal(preview.extra.credentialScan.ok, false);
    assert.ok(Number.isFinite(preview.extra.credentialScan.findingCount));
    assert.ok(preview.extra.credentialScan.findingCount >= 0);
    assert.ok(Array.isArray(preview.extra.credentialScan.findings));
    assert.equal(existsSync(fixture.targetDir), false, `${label}: refused preview creates no target`);
  }

  // Apply: the seam returns a clean scan for the preview call (a digest is
  // issued) and an invalid scan for the apply call. Apply must re-verify and
  // refuse with the credential-shaped-value error BEFORE any service restore.
  for (const [label, invalid] of variants) {
    let verifyCalls = 0;
    const co = createV7RestoreCoordinator({
      liveDataDir: fixture.live, databasePath: fixture.dbPath, now: () => NOW,
      service: {
        verifyFullDatabaseBackup: () => {
          verifyCalls += 1;
          return verifyCalls === 1 ? cleanSeam : invalid;
        },
      },
    });
    const issued = co.preview(previewBody(fixture));
    assert.equal(issued.ok, true, `${label}: seam-issued preview before the invalid verify`);
    assert.equal(typeof issued.previewDigest, 'string');
    const applied = captureThrow(() => co.apply(applyBody(fixture, issued)));
    assert.equal(applied.threw, true, `${label}: apply must fail closed on an invalid scan`);
    assert.equal(applied.code, 'restore/credential-shaped-value');
    assert.equal(applied.status, 409);
    assert.equal(existsSync(fixture.targetDir), false, `${label}: refused apply creates no target`);
  }

  // The shipped service (no override) refuses the same archive at preview (TEST 3).
});

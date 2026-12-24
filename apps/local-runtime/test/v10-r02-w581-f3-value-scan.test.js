// V10 R02 / W581-F3 — content-aware credential value scan for isolated restore.
//
// Targeted, keychain-free only. Synthetic temp SQLite fixtures and synthetic
// marker values only; no Keychain/SecureStore/credentials module, real
// account/device, network, deployment or the full test suite is used.
//
// Coverage:
//   - high-confidence token shapes in ordinary text columns are detected;
//   - secret-like JSON keys with non-placeholder string values are detected
//     (including nested secret containers and already-JSON-encoded values);
//   - placeholders, URLs, SHA-256 hex, prose and policy/counter keys are not
//     flagged;
//   - preview reports the refusal by table/column/JSON path/kind and never
//     echoes the secret value; no target DB is published;
//   - direct restore fails closed with ERR_RESTORE_CREDENTIAL_VALUE_DETECTED,
//     cleans the target and leaves the live source unchanged;
//   - after removing the credential the restore passes and the report,
//     receipts and sealed runtime manifest record a completed zero-finding
//     content scan;
//   - the fixed scan bounds fail closed on overflow.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA,
  RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  scanRestoreCredentialValues,
  verifyFullDatabaseBackup,
  verifyRestoreAuditChain,
  verifyRestoreRuntimeManifest,
} from '../src/isolatedRestoreService.js';
import { createV7RestoreCoordinator } from '../src/v7RestoreWiring.js';

const PASSPHRASE = 'synthetic-only-w636-f3-value-scan-passphrase';
const AT = '2026-12-23T12:00:00.000Z';
const BACKUP_ISO = '2026-12-23T13:00:00.000Z';
const RESTORE_ISO = '2026-12-23T14:00:00.000Z';
const NOW = Date.parse('2026-12-23T15:00:00.000Z');

// Token-shaped fixture literals are split at runtime so the repository's
// tracked-tree secret scanner sees no literal credential-shaped value.
const GITHUB_TOKEN = ['ghp', '_W636f3ValueScanProbe0123456789AbCdEf'].join('');
const SLACK_TOKEN = ['xoxb', '-W636f3ValueScanSlackToken0123456789'].join('');
const BEARER_TOKEN = 'W636f3BearerValueScanToken0123456789AbCd';
const JSON_API_KEY_SECRET = 'W636_F3_JSON_API_KEY_VALUE_000000000000000000000000';
const JSON_NESTED_PASSWORD = 'W636_F3_NESTED_PASSWORD_VALUE_0000000000000000000000';
const JSON_ACCESS_TOKEN = 'W636_F3_ACCESS_TOKEN_VALUE_000000000000000000000000000';
const AWS_SECRET = 'W636_F3_AWS_SECRET_ACCESS_KEY_VALUE_0000000000000000';
const AWS_ACCESS_KEY_ID = ['AKIA', 'W636F3VALUE00001'].join('');
const AWS_CONTEXT = `aws_access_key_id=${AWS_ACCESS_KEY_ID} aws_secret_access_key=${AWS_SECRET}`;
const PEM_BLOCK = ['-----BEGIN ', 'PRIVATE KEY-----\\nW636f3PemValueScanProbe0123456789\\n-----END PRIVATE KEY-----'].join('');

const NORMAL_DESCRIPTION = [
  'Ordinary project description.',
  'Reference https://example.invalid/docs/prompt?mode=read only.',
  'Integrity digest e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855.',
  'Bearer authentication is documented in prose but no credential is present.',
].join(' ');

const PLACEHOLDER_JSON = JSON.stringify({
  api_key: '<redacted>',
  token: 'your_token_here',
  password: 'changeme',
  secret: 'placeholder',
  clientSecret: 'example-client-secret',
  nested: { password: '${DB_PASSWORD}' },
  credentials: { password: '********' },
});

const NORMAL_JSON = JSON.stringify({
  theme: 'dark',
  endpoint: 'https://example.invalid/api?mode=read',
  secretExposure: 'prohibited',
  maxTokens: 1200,
  promptTokens: 42,
  accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
  tokenType: 'bearer',
  tokenCount: 3,
  secretName: 'workspace-setting',
  sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  note: 'synthetic normal settings; no credential material',
});

const SECRET_SETTING_KEY = 'w636.f3.json.api_key';
const NESTED_SETTING_KEY = 'w636.f3.json.nested_credentials';
const ACCESS_TOKEN_SETTING_KEY = 'w636.f3.json.access_token';
const PLACEHOLDER_SETTING_KEY = 'w636.f3.json.placeholders';
const NORMAL_SETTING_KEY = 'w636.f3.json.normal';
const BEARER_SETTING_KEY = 'w636.f3.json.bearer_header';

function seedBasics(db) {
  db.exec('BEGIN');
  try {
    const insert = (sql, ...params) => db.prepare(sql).run(...params);
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't_w636', 'w636-f3', 'W636 F3 Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o_w636', 't_w636', 'W636 F3 Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w_w636', 'o_w636', 'W636 F3 Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u_w636', 't_w636', 'owner@w636.invalid', 'W636 F3 Owner', 'org_owner', 'active');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status,description) VALUES (?,?,?,?,?,?)',
      'p_w636', 'w_w636', 'W636 F3 normal project', 'existing', 'active', NORMAL_DESCRIPTION);
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a_w636_normal', AT, 't_w636', 'u_w636', 'w636.f3.normal', JSON.stringify({ n: 1, action: 'normal' }));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w636-f3-'));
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
  writeFileSync(join(live, 'brand.json'), '{"name":"W636 F3 value-scan fixture"}\n');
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

function restore(fixture) {
  return restoreFullDatabaseBackup({
    archivePath: fixture.archivePath, passphrase: PASSPHRASE, targetDir: fixture.targetDir,
    liveDataDir: fixture.live, confirm: true, now: new Date(RESTORE_ISO),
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

/** Logical content fingerprint of every user table (source-unchanged proof). */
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

test('W636-F3 scan — content-aware scan flags high-confidence token shapes and secret-like JSON keys, never placeholders/normal text, and never records matched values', (t) => {
  const fixture = createFixture(t);
  // First prove the scanner is quiet for placeholder and normal values.
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, {
      [PLACEHOLDER_SETTING_KEY]: PLACEHOLDER_JSON,
      [NORMAL_SETTING_KEY]: NORMAL_JSON,
    });
  });
  const cleanDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const clean = scanRestoreCredentialValues(cleanDb);
    assert.equal(clean.schema, ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA);
    assert.equal(clean.ok, true);
    assert.equal(clean.complete, true);
    assert.equal(clean.findingCount, 0);
    assert.deepEqual(clean.findings, []);
    assert.ok(clean.scanned.tables > 0 && clean.scanned.columns > 0);
    assert.ok(clean.scanned.textValues > 0 && clean.scanned.chars > 0);
    assert.ok(clean.scanned.jsonDocuments >= 2, 'the JSON settings rows were parsed as JSON documents');
  } finally { cleanDb.close(); }

  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, {
      [SECRET_SETTING_KEY]: JSON.stringify({ api_key: JSON_API_KEY_SECRET }),
      [NESTED_SETTING_KEY]: JSON.stringify({ credentials: { password: JSON_NESTED_PASSWORD } }),
      [ACCESS_TOKEN_SETTING_KEY]: JSON.stringify({ auth: { accessToken: JSON_ACCESS_TOKEN } }),
      [BEARER_SETTING_KEY]: JSON.stringify({ header: `Bearer ${BEARER_TOKEN}` }),
    });
    db.prepare('UPDATE projects SET description = ? WHERE id = ?')
      .run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN} ${AWS_CONTEXT} ${PEM_BLOCK}`, 'p_w636');
    db.prepare('UPDATE audit_events SET action = ?, payload_json = ? WHERE id = ?')
      .run(`slack ${SLACK_TOKEN}`, JSON.stringify({ note: 'normal event payload' }), 'a_w636_normal');
  });

  const db = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    const scan = scanRestoreCredentialValues(db);
    assert.equal(scan.ok, false);
    assert.equal(scan.complete, true);
    assert.ok(scan.findingCount >= 6, `expected the structured JSON/plain-text findings, got ${scan.findingCount}`);
    const kinds = new Set(scan.findings.map((finding) => finding.kind));
    for (const expected of [
      'github-token', 'slack-token', 'bearer-token', 'aws-access-key-id-with-secret-context',
      'pem-private-key-block', 'json-secret-key-value',
    ]) {
      assert.ok(kinds.has(expected), `expected a ${expected} finding`);
    }
    const jsonPaths = scan.findings
      .filter((finding) => finding.column === 'value_json')
      .map((finding) => `${finding.table}.${finding.column}${finding.path}`)
      .sort();
    assert.deepEqual(jsonPaths, [
      'workforce_settings.value_json$.api_key',
      'workforce_settings.value_json$.auth.accessToken',
      'workforce_settings.value_json$.credentials.password',
      'workforce_settings.value_json$.header',
    ]);
    const textFinding = scan.findings.find((finding) => finding.kind === 'github-token');
    assert.equal(textFinding.table, 'projects');
    assert.equal(textFinding.column, 'description');
    assert.equal(textFinding.path, null);
    assert.equal(scan.findings.some((finding) => finding.table === 'workforce_settings' && finding.path === '$.theme'), false);
    assert.equal(scan.findings.some((finding) => finding.path === '$.secretExposure'), false,
      'a policy key named secretExposure is not a secret key');
    const serialized = JSON.stringify(scan);
    for (const secretValue of [
      GITHUB_TOKEN, SLACK_TOKEN, BEARER_TOKEN, JSON_API_KEY_SECRET, JSON_NESTED_PASSWORD,
      JSON_ACCESS_TOKEN, AWS_SECRET,
    ]) {
      assert.equal(serialized.includes(secretValue), false, 'the scan never records the matched value');
    }
    assert.ok(scan.findings.every((finding) => finding.kind && finding.table && finding.column));
  } finally { db.close(); }
});

test('W636-F3 scan — placeholders, normal text, URLs, SHA-256 hex and policy/counter JSON keys restore unchanged with a zero-finding report', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, {
      [PLACEHOLDER_SETTING_KEY]: PLACEHOLDER_JSON,
      [NORMAL_SETTING_KEY]: NORMAL_JSON,
    });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);
  const restored = restore(fixture);
  assert.equal(restored.ok, true);
  assert.equal(restored.complete, true);
  const scan = restored.hardening.credentialScan.valueScan;
  assert.equal(scan.ok, true);
  assert.equal(scan.complete, true);
  assert.equal(scan.findingCount, 0);
  assert.ok(scan.scanned.jsonDocuments >= 2);
  assert.equal(restored.hardening.totals.credentialValuesFound, 0);
  assert.match(restored.hardening.credentialScan.heuristic, /content-aware value scan/);
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source rows unchanged');

  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(PLACEHOLDER_SETTING_KEY).value_json,
      PLACEHOLDER_JSON, 'placeholder secret-like values survive verbatim without being flagged');
    assert.equal(targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(NORMAL_SETTING_KEY).value_json,
      NORMAL_JSON);
    assert.equal(targetDb.prepare('SELECT description FROM projects WHERE id = ?').get('p_w636').description,
      NORMAL_DESCRIPTION);
  } finally { targetDb.close(); }
  const reportRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const receiptRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  assert.equal(reportRaw.includes(JSON_API_KEY_SECRET), false);
  assert.equal(receiptRaw.includes(JSON_API_KEY_SECRET), false);
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
});

test('W636-F3 scan — a high-confidence token in an ordinary text column fails preview and restore closed, publishes no target DB, and is never echoed', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?')
      .run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w636');
    insertSettings(db, { [SECRET_SETTING_KEY]: JSON.stringify({ api_key: JSON_API_KEY_SECRET }) });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);

  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true, 'archive authenticity still verifies');
  assert.equal(verified.credentialScan.ok, false);
  assert.equal(verified.credentialScan.findingCount, 2);
  const verifiedKinds = verified.credentialScan.findings.map((finding) => finding.kind).sort();
  assert.deepEqual(verifiedKinds, ['github-token', 'json-secret-key-value']);

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true, 'preview must not present a credential-bearing archive as safe');
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.match(preview.message, /projects\.description/);
  assert.match(preview.message, /workforce_settings\.value_json/);
  assert.match(preview.message, /\$\.api_key/);
  assert.equal(preview.message.includes(GITHUB_TOKEN), false, 'preview refusal never echoes the token');
  assert.equal(preview.message.includes(JSON_API_KEY_SECRET), false, 'preview refusal never echoes the JSON secret');
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(JSON_API_KEY_SECRET), false);
  assert.equal(preview.extra.credentialScan.findingCount, 2);
  assert.equal(preview.extra.credentialScan.findings.length, 2);
  assert.equal(preview.extra.credentialScan.findings.some((finding) => finding.table === 'projects' && finding.column === 'description'),
    true);
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(direct.message, /projects\.description/);
  assert.equal(direct.message.includes(GITHUB_TOKEN), false, 'service refusal never echoes the token');
  assert.equal(JSON.stringify(direct.details ?? {}).includes(GITHUB_TOKEN), false,
    'structured service refusal never echoes the token (details included)');
  assert.equal(JSON.stringify(direct.details ?? {}).includes(JSON_API_KEY_SECRET), false,
    'structured service refusal never echoes the JSON secret (details included)');
  assert.equal(direct.details.credentialScan.ok, false);
  assert.equal(direct.details.credentialScan.findings.length, 2);
  assert.equal(existsSync(fixture.targetDir), false,
    'fail-closed restore publishes no target directory or DB containing the credential');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source rows unchanged');
  assert.equal(existsSync(join(fixture.targetDir, 'shall-control-center.db')), false);

  // Remove the credential-bearing values; the clean archive must restore and
  // record the completed zero-finding content scan in report, receipts and
  // sealed manifest without any secret value.
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(NORMAL_DESCRIPTION, 'p_w636');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(SECRET_SETTING_KEY);
  });
  const liveAfterCleanup = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);
  const retryPreview = co.preview(previewBody(fixture));
  assert.equal(retryPreview.ok, true);
  const applied = co.apply(applyBody(fixture, retryPreview));
  assert.equal(applied.restored, true);
  // This fixture intentionally carries no account-security ledger, so the
  // restoreDrill verdict stays honestly blocked with the two account-manifest
  // blockers; the restore itself and the content-scan evidence are verified.
  assert.ok(applied.blockers.every((blocker) => String(blocker.code).startsWith('restoreDrill/account_manifest_missing')),
    JSON.stringify(applied.blockers));
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveAfterCleanup, 'clean restore leaves live source unchanged');

  const reportRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const report = JSON.parse(reportRaw);
  const receiptRaw = readFileSync(join(fixture.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  const receipts = receiptRaw.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
  assert.ok(report.hardening.credentialScan.valueScan.scanned.textValues > 0);
  assert.match(report.hardening.credentialScan.heuristic, /content-aware value scan/);
  assert.equal(report.hardening.credentialScan.heuristic.includes('not credential-scanned'), false);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.ok, true);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.findingCount, 0);
  assert.equal(receipts[1].hardening.credentialScan.valueScan.ok, true);
  assert.equal(receipts[1].hardening.credentialScan.valueScan.findingCount, 0);
  for (const [label, raw] of [['report', reportRaw], ['receipts', receiptRaw], ['manifest', JSON.stringify(report.runtimeManifest)]]) {
    assert.equal(raw.includes(GITHUB_TOKEN), false, `${label} must not contain the token value`);
    assert.equal(raw.includes(JSON_API_KEY_SECRET), false, `${label} must not contain the JSON secret value`);
  }
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
});

test('W636-F3 scan — exceeding the fixed field-length bound fails closed with ERR_RESTORE_CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED before any target is created', (t) => {
  const fixture = createFixture(t);
  const oversized = 'a'.repeat(RESTORE_CREDENTIAL_VALUE_SCAN_LIMITS.maxFieldChars + 1);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(oversized, 'p_w636');
  });
  backup(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);

  const verifyError = captureThrow(() => verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE }));
  assert.equal(verifyError.threw, true);
  assert.equal(verifyError.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.match(verifyError.message, /maxFieldChars/);
  assert.match(verifyError.message, /projects\.description/);
  assert.equal(verifyError.message.includes(oversized), false, 'limit error does not echo the oversized value');

  const restored = captureThrow(() => restore(fixture));
  assert.equal(restored.threw, true);
  assert.equal(restored.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.match(restored.message, /refusing to restore without a complete scan/);
  assert.equal(existsSync(fixture.targetDir), false, 'a bounded-scan overflow publishes no target');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged after scan-limit refusal');
});

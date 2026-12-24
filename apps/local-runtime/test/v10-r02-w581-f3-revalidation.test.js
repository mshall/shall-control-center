// V10 R02 / W581-F3 — INDEPENDENT re-validation of the w639 fixes for
// W637-F1..F7 (subject commit f2f00631; includes the w637 audit 1e03d73b and
// the w636 value scan 65605ea0).
//
// NEW validation file only. No product source, existing test (incl. w639's
// fixes test), ledger/CP/README/R01 or existing evidence payload is edited.
//
// Targeted, keychain-free: temporary synthetic SQLite DBs and synthetic
// archives only. No Keychain/SecureStore/credentials import, no real account,
// device or network, no deployment or spend, no full test suite.
//
// AI evidence-level validation, NOT R02/C4 acceptance or qualification and NOT
// a release GO. W637-F1..F7 are re-verified as FIXED. The two Low regressions
// found by this re-validation (W639-R1, W639-R2) were fixed by follow-up
// R02-W581-F3-R12-FIXES; TEST 7 and TEST 17 below were re-pinned in place to
// the fixed expectations, with focused coverage in the new
// v10-r02-w581-f3-r12-fixes.test.js.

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

const PASSPHRASE = 'synthetic-only-w637-revalidation-passphrase';
const AT = '2026-12-23T12:00:00.000Z';
const BACKUP_ISO = '2026-12-23T13:00:00.000Z';
const RESTORE_ISO = '2026-12-23T14:00:00.000Z';
const NOW = Date.parse('2026-12-23T15:00:00.000Z');

// ---------------------------------------------------------------------------
// Synthetic token-shaped literals assembled at runtime (no literal secret in
// the tracked tree). All are obviously synthetic ("W637Reaudit...").
// ---------------------------------------------------------------------------
const pad = (text, length) => text.padEnd(length, 'A').slice(0, length);
const GITHUB_TOKEN = ['ghp', '_', pad('W637ReauditGithub', 36)].join('');
const GITLAB_TOKEN = ['glpat', '-', pad('W637ReauditGitlab', 24)].join('');
const SLACK_TOKEN = ['xoxb', '-', pad('W637ReauditSlack', 24)].join('');
const NPM_TOKEN = ['npm', '_', pad('W637ReauditNpm', 36)].join('');
const GOOGLE_API_KEY = ['AIza', pad('W637ReauditGoogle', 35)].join('');
const SENDGRID_API_KEY = ['SG', '.', pad('W637ReauditSendgrid', 22), '.', pad('W637ReauditSendgridSecret', 43)].join('');
const OPENAI_API_KEY = ['sk', '-proj-', pad('W637ReauditOpenAI', 24)].join('');
const BEARER_TOKEN = 'W637ReauditBearerToken0123456789AbCd';
const PEM_BLOCK = ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----', '\nW637ReauditPemProbe\n', '-----END OPENSSH PRIVATE KEY-----'].join('');
const AWS_ACCESS_KEY_ID = ['AKIA', pad('W637REAUDITPROBE', 16)].join('');
const AWS_SECRET = 'W637ReauditAwsSecretAccessKeyValue00000000';
const AWS_CONTEXT = `aws_access_key_id=${AWS_ACCESS_KEY_ID} aws_secret_access_key=${AWS_SECRET}`;

// Unprefixed opaque values: NOT token shapes; they exercise only the JSON
// secret-like-key layer.
const OPAQUE = 'W637ReauditOpaqueCredentialValue000000000000000000';
const OPAQUE_2 = 'W637ReauditOpaqueCredentialValueTwo0000000000000000';
const OPAQUE_3 = 'W637ReauditOpaqueCredentialValueThree00000000000000';
const OPAQUE_4 = 'W637ReauditOpaqueCredentialValueFour000000000000000';
const OPAQUE_5 = 'W637ReauditOpaqueCredentialValueFive000000000000000';
const OPAQUE_6 = 'W637ReauditOpaqueCredentialValueSix0000000000000000';
const OPAQUE_7 = 'W637ReauditOpaqueCredentialValueSeven00000000000000';
const OPAQUE_8 = 'W637ReauditOpaqueCredentialValueEight00000000000000';
const OPAQUE_9 = 'W637ReauditOpaqueCredentialValueNine000000000000000';
const OPAQUE_10 = 'W637ReauditOpaqueCredentialValueTen0000000000000000';
const OPAQUE_11 = 'W637ReauditOpaqueCredentialValueEleven00000000000000';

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
// Fixture helpers (fresh copies; nothing imported from other test files).
// ---------------------------------------------------------------------------
function seedBasics(db) {
  db.exec('BEGIN');
  try {
    const insert = (sql, ...params) => db.prepare(sql).run(...params);
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't_w637r', 'w637r-audit', 'W637R Revalidation Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o_w637r', 't_w637r', 'W637R Revalidation Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w_w637r', 'o_w637r', 'W637R Revalidation Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u_w637r', 't_w637r', 'owner@w637r.invalid', 'W637R Revalidation Owner', 'org_owner', 'active');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status,description) VALUES (?,?,?,?,?,?)',
      'p_w637r', 'w_w637r', 'W637R revalidation normal project', 'existing', 'active', NORMAL_DESCRIPTION);
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a_w637r_normal', AT, 't_w637r', 'u_w637r', 'w637r.audit.normal', JSON.stringify({ n: 1, action: 'normal' }));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w637r-f3-'));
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
  writeFileSync(join(live, 'brand.json'), '{"name":"W637R revalidation fixture"}\n');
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

function captureScanDb(db) {
  try {
    const scan = scanRestoreCredentialValues(db);
    return { scan, code: null, details: null, message: null };
  } catch (error) {
    return { scan: null, code: error?.code ?? null, details: error?.details ?? null, message: String(error?.message ?? error) };
  }
}

function nestedJson(depth, leaf) {
  let value = leaf;
  for (let index = 0; index < depth; index += 1) value = { a: value };
  return JSON.stringify(value);
}

function encodedJson(value, layers) {
  let text = JSON.stringify(value);
  for (let index = 0; index < layers; index += 1) text = JSON.stringify(text);
  return text;
}

function wrapObjects(text, layers) {
  return `${'{"a":'.repeat(layers)}${text}${'}'.repeat(layers)}`;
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
// TEST 1 — W637-F1 FIXED: token-shaped JSON object keys (plain, nested, in
//          arrays, escaped, prefixed) are findings at the fixed redacted path.
// ---------------------------------------------------------------------------
test('W637R-F1 fixed — high-confidence token shapes in JSON object keys are now findings at the fixed redacted path and the key is never echoed', () => {
  const cases = [
    [JSON.stringify({ [GITHUB_TOKEN]: 'placeholder-only' }), 'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ nested: { [OPENAI_API_KEY]: 'ok' } }), 'openai-api-key', '$.nested[<redacted-key>]'],
    [JSON.stringify([{ [SLACK_TOKEN]: 'ok' }]), 'slack-token', '$[0][<redacted-key>]'],
    [`{"ghp\\u005f${GITHUB_TOKEN.slice(4)}":"placeholder-only"}`, 'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ ['prefix-' + GITHUB_TOKEN + '-suffix']: 'placeholder-only' }), 'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ nested: { [GITLAB_TOKEN]: 'ok' } }), 'gitlab-token', '$.nested[<redacted-key>]'],
  ];
  for (const [doc, kind, path] of cases) {
    const scan = scanSingleText(doc);
    assert.equal(scan.ok, false, `token-shaped key must be found: ${doc.slice(0, 50)}`);
    assert.ok(scan.findings.some((finding) => finding.kind === kind && finding.path === path),
      `expected ${kind} at ${path}, got ${JSON.stringify(scan.findings.map((finding) => [finding.kind, finding.path]))}`);
    for (const token of [GITHUB_TOKEN, OPENAI_API_KEY, SLACK_TOKEN, GITLAB_TOKEN]) {
      assert.equal(JSON.stringify(scan).includes(token), false, 'the token-shaped key is never echoed');
    }
    assert.equal(JSON.stringify(scan).includes('<redacted-key>'), true, 'the redacted path marker is present');
  }
  // A secret-LIKE key name stays a normal path segment; placeholder under it is clean.
  const namedKey = scanSingleText(JSON.stringify({ api_key: 'changeme', tokenPolicy: OPAQUE }));
  assert.equal(namedKey.ok, true);
  assert.equal(namedKey.findingCount, 0);
});

// ---------------------------------------------------------------------------
// TEST 2 — W637-F1 FIXED end to end: the exact old bypass input is refused at
//          archive verify/preview/direct restore, with no target and no echo.
// ---------------------------------------------------------------------------
test('W637R-F1 fixed end-to-end — a token-shaped JSON key is refused by archive verify, preview (409, no previewDigest) and direct restore (no target); live source unchanged', (t) => {
  const fixture = createFixture(t);
  const tokenKeyDoc = JSON.stringify({ [GITHUB_TOKEN]: 'placeholder-only' });
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r.f1.token_key': tokenKeyDoc });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);

  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true, 'archive authenticity still verifies');
  assert.equal(verified.credentialScan.ok, false, 'the token-shaped key now makes the archive scan unsafe');
  assert.equal(verified.credentialScan.findingCount, 1);
  assert.equal(verified.credentialScan.findings[0].kind, 'github-token');
  assert.equal(verified.credentialScan.findings[0].path, '$[<redacted-key>]');
  assert.equal(JSON.stringify(verified).includes(GITHUB_TOKEN), false, 'verify result never echoes the token-shaped key');

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(preview.extra.previewDigest, undefined, 'no previewDigest is issued');
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra, 'previewDigest'), false);
  assert.ok(preview.extra.blockers.length > 0);
  assert.equal(preview.message.includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(direct.message, /workforce_settings\.value_json/);
  assert.match(direct.message, /\[<redacted-key>\]/);
  assert.equal(direct.message.includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(existsSync(fixture.targetDir), false, 'no target DB is published');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');
});

// ---------------------------------------------------------------------------
// TEST 3 — W637-F2 FIXED: duplicate JSON keys are all walked (both orders,
//          shadowed shapes, nested JSON-in-string, escaped aliases, object
//          values); placeholder-only duplicates stay clean.
// ---------------------------------------------------------------------------
test('W637R-F2 fixed — duplicate JSON keys are all walked regardless of order, nesting, escaped aliases or shadowed shapes', () => {
  const flagged = [
    [`{"api_key":"${OPAQUE}","api_key":"changeme"}`, '$.api_key'],
    [`{"api_key":"changeme","api_key":"${OPAQUE}"}`, '$.api_key'],
    [`{"note":"${GITHUB_TOKEN}","note":"ordinary"}`, '$.note'],
    [`{"wrap":{"api_key":"${OPAQUE_2}","api_key":"changeme"}}`, '$.wrap.api_key'],
    [`{"api_key":"${OPAQUE_3}","api\\u005fkey":"changeme"}`, '$.api_key'],
    [`{"api_key":{"inner":"${OPAQUE_4}"},"api_key":"changeme"}`, '$.api_key.inner'],
    [`{"credentials":{"api_key":"${OPAQUE_5}","api_key":"changeme"}}`, '$.credentials.api_key'],
  ];
  for (const [doc, path] of flagged) {
    const scan = scanSingleText(doc);
    assert.equal(scan.ok, false, `duplicate keys must not hide a credential: ${doc.slice(0, 60)}`);
    assert.ok(scan.findings.some((finding) => finding.path === path),
      `expected a finding at ${path}, got ${JSON.stringify(scan.findings.map((finding) => finding.path))}`);
    for (const secret of [OPAQUE, OPAQUE_2, OPAQUE_3, OPAQUE_4, OPAQUE_5, GITHUB_TOKEN]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, 'duplicate walk never echoes a value');
    }
  }
  const nestedDup = scanSingleText(JSON.stringify({
    payload: `{"password":"${OPAQUE_6}","password":"changeme"}`,
  }));
  assert.equal(nestedDup.ok, false);
  assert.ok(nestedDup.findings.some((finding) => finding.path === '$.payload.password'
    && finding.kind === 'json-secret-key-value'));

  const placeholdersOnly = scanSingleText('{"api_key":"changeme","api_key":"placeholder"}');
  assert.equal(placeholdersOnly.ok, true, 'duplicate placeholder-only fields carry no credential material');
  assert.equal(placeholdersOnly.findingCount, 0);

  // Ordinary array/object paths keep their deterministic shape.
  const regular = scanSingleText(JSON.stringify({ arr: [{ name: 'ok' }, { api_key: OPAQUE_7 }], tail: 'normal' }));
  assert.equal(regular.ok, false);
  assert.ok(regular.findings.some((finding) => finding.path === '$.arr[1].api_key'));
});

// ---------------------------------------------------------------------------
// TEST 4 — W637-F3 FIXED: JSON string scalars and double/triple-encoded JSON
//          objects are recursed; encoded layers consume maxJsonDepth and
//          excessive nesting fails closed; raw depth cap preserved.
// ---------------------------------------------------------------------------
test('W637R-F3 fixed — single/double/triple-encoded JSON string scalars are recursed, encoded+object depth is capped at 32, and deep raw JSON fails closed', () => {
  const single = scanSingleText(JSON.stringify('{"password":"' + OPAQUE + '"}'));
  assert.equal(single.ok, false);
  assert.ok(single.findings.some((finding) => finding.path === '$.password'
    && finding.kind === 'json-secret-key-value'));
  const double = scanSingleText(JSON.stringify(JSON.stringify({ password: OPAQUE_2 })));
  assert.equal(double.ok, false);
  assert.ok(double.findings.some((finding) => finding.path === '$.password'));
  const triple = scanSingleText(JSON.stringify(JSON.stringify(JSON.stringify({ password: OPAQUE_3 }))));
  assert.equal(triple.ok, false);
  assert.ok(triple.findings.some((finding) => finding.path === '$.password'));

  const inArray = scanSingleText(JSON.stringify([JSON.stringify('{"token":"' + OPAQUE_4 + '"}')]));
  assert.equal(inArray.ok, false);
  assert.ok(inArray.findings.some((finding) => finding.path === '$[0].token'));
  const nestedScalar = scanSingleText(JSON.stringify({
    wrapper: JSON.stringify('{"password":"' + OPAQUE_5 + '"}'),
  }));
  assert.equal(nestedScalar.ok, false);
  assert.ok(nestedScalar.findings.some((finding) => finding.path === '$.wrapper.password'));

  // Plain JSON scalar text without a secret and primitive documents are clean.
  assert.equal(scanSingleText(JSON.stringify('ordinary text about tokens but no credential')).ok, true);
  for (const doc of ['123', 'true', 'null', '"just text"']) {
    assert.equal(scanSingleText(doc).ok, true, `primitive JSON ${doc} is not a secret`);
  }

  // Encoded + object depth boundary: 21 wrappers + 10 encoded layers + leaf = 32
  // allowed (the secret is still found); 22 wrappers = 33 refused.
  const atLimit = scanSingleText(wrapObjects(encodedJson({ password: OPAQUE_6 }, 10), 21));
  assert.equal(atLimit.ok, false, 'encoded nesting at the depth cap is still scanned');
  assert.ok(atLimit.findings.some((finding) => finding.path.endsWith('.password')));
  const overLimit = captureScan(wrapObjects(encodedJson({ password: OPAQUE_6 }, 10), 22));
  assert.equal(overLimit.scan, null);
  assert.equal(overLimit.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(overLimit.details.limit, 'maxJsonDepth');
  assert.equal(JSON.stringify(overLimit.details ?? {}).includes(OPAQUE_6), false);

  // Raw JSON depth cap unchanged.
  assert.equal(scanSingleText(nestedJson(LIMITS.maxJsonDepth, 'leaf')).ok, true);
  const rawOver = captureScan(nestedJson(LIMITS.maxJsonDepth + 1, 'leaf'));
  assert.equal(rawOver.scan, null);
  assert.equal(rawOver.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(rawOver.details.limit, 'maxJsonDepth');

  // Deep raw JSON that exceeds the engine's recursive parse is a depth overflow,
  // not "malformed" (must fail closed, not fall through to a shape-only scan).
  const deep = '['.repeat(20000) + ']'.repeat(20000);
  const deepError = captureScan(deep);
  assert.equal(deepError.scan, null);
  assert.equal(deepError.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(deepError.details.limit, 'maxJsonDepth');

  // Valid JSON parser matrix: whitespace, escapes, unicode and numbers must not
  // make the duplicate-preserving walker silently fall back to shape-only.
  const rich = {
    s: 'quote" back\\ tab\t newline\n unicode é 😀',
    nums: [1, -0, 1.25e-7, 1e30, 0.0],
    flags: [true, false, null],
    empty: {},
    list: [],
    api_key: OPAQUE_7,
  };
  for (const text of [
    JSON.stringify(rich),
    JSON.stringify(rich, null, 2),
    JSON.stringify(rich, null, '\t\r\n'),
    '\uFEFF' + JSON.stringify(rich),
  ]) {
    const scan = scanSingleText(text);
    assert.equal(scan.ok, false, 'valid JSON with api_key must always be walked');
    assert.ok(scan.findings.some((finding) => finding.path === '$.api_key'));
  }
  const escapedKeyDoc = '{"api\\u005fkey":"' + OPAQUE_8 + '","n":-0.0e+0}';
  const escapedKey = scanSingleText(escapedKeyDoc);
  assert.equal(escapedKey.ok, false);
  assert.ok(escapedKey.findings.some((finding) => finding.path === '$.api_key'));
});

// ---------------------------------------------------------------------------
// TEST 5 — W637-F4/F6 FIXED: bare tokens containers, qualified plurals and
//          numeric/version/case suffixes are strong secret keys; counters and
//          metadata stay clean.
// ---------------------------------------------------------------------------
test('W637R-F4/F6 fixed — bare "tokens" containers, qualified plurals and suffixed key variants are flagged; counters, tokenPolicy and metadata stay clean', () => {
  const positives = [
    ['tokens array', { tokens: [OPAQUE] }, '$.tokens[0]'],
    ['tokens object', { tokens: { access: OPAQUE_2 } }, '$.tokens.access'],
    ['accessTokens', { accessTokens: [OPAQUE_3] }, '$.accessTokens[0]'],
    ['auth_tokens', { auth_tokens: [OPAQUE_4] }, '$.auth_tokens[0]'],
    ['apiKeys plural', { apiKeys: [OPAQUE_5] }, '$.apiKeys[0]'],
    ['apiKeys2 plural+digit', { apiKeys2: [OPAQUE_6] }, '$.apiKeys2[0]'],
    ['apiKey2', { apiKey2: OPAQUE_7 }, '$.apiKey2'],
    ['API_KEY_V2 casing', { API_KEY_V2: OPAQUE_7 }, '$.API_KEY_V2'],
    ['api_key_v2', { api_key_v2: OPAQUE_7 }, '$.api_key_v2'],
    ['password1', { password1: OPAQUE_7 }, '$.password1'],
    ['clientSecret2', { clientSecret2: OPAQUE_7 }, '$.clientSecret2'],
    ['client_secret_v10', { client_secret_v10: OPAQUE_7 }, '$.client_secret_v10'],
    ['token2', { token2: OPAQUE_7 }, '$.token2'],
    ['refreshToken2', { refreshToken2: OPAQUE_7 }, '$.refreshToken2'],
    ['tokens_v2', { tokens_v2: [OPAQUE_8] }, '$.tokens_v2[0]'],
    ['password_hash_v2', { password_hash_v2: OPAQUE_8 }, '$.password_hash_v2'],
    ['accessKey_1', { accessKey_1: OPAQUE_8 }, '$.accessKey_1'],
  ];
  for (const [label, value, path] of positives) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, false, `w639 F4/F6: ${label} must be a strong secret key`);
    assert.ok(scan.findings.some((finding) => finding.path === path
      && finding.kind === 'json-secret-key-value'), `${label} expected at ${path}`);
    for (const secret of [OPAQUE, OPAQUE_2, OPAQUE_3, OPAQUE_4, OPAQUE_5, OPAQUE_6, OPAQUE_7, OPAQUE_8]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, `${label} never echoes the value`);
    }
  }
  const clean = scanSingleText(JSON.stringify({
    maxTokens: 1200,
    promptTokens: 42,
    maxTokensLabel: 'unlimited',
    max_tokens: '2048',
    tokenCount: 3,
    token_count: '5',
    tokenType: 'bearer',
    tokenPolicy: OPAQUE,
    tokenPolicyVersion: 'v2',
    tokenBudget: 8192,
    tokens: 1200,
    tokenization: 'whitespace',
    accessTokenExpiresAt: '2030-01-01T00:00:00.000Z',
    secretExposure: 'prohibited',
    secretName: 'workspace-setting',
  }));
  assert.equal(clean.ok, true, `counters/tokenPolicy/metadata must stay clean: ${JSON.stringify(clean.findings)}`);
  assert.equal(clean.findingCount, 0);
});

// ---------------------------------------------------------------------------
// TEST 6 — W637-F5 FIXED: authorization/cookie(s) benign policy values stay
//          clean, credential-looking values are still flagged, no echo.
// ---------------------------------------------------------------------------
test('W637R-F5 fixed — benign authorization/cookie policy values are not flagged; credential values and shapes under those keys still are', () => {
  const benign = [
    { authorization: 'required' },
    { authorization: 'optional' },
    { authorization: 'none' },
    { authorization: 'allow' },
    { authorization: 'deny' },
    { authorization: 'Bearer' },
    { cookie: 'sameSite=lax' },
    { cookies: 'sameSite=lax' },
    { cookies: 'secure; httponly; sameSite=strict' },
    { headers: { authorization: 'required', cookies: 'sameSite=lax' } },
    { authorization: { scheme: 'bearer', required: false } },
    { cookies: 'theme=dark' },
  ];
  for (const value of benign) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, true, `${JSON.stringify(value)} is policy metadata, not credential material`);
    assert.equal(scan.findingCount, 0);
  }
  const basic = 'Basic ' + Buffer.from('W637R synthetic user:password').toString('base64');
  const credentials = [
    ['Bearer scheme', { authorization: `Bearer ${BEARER_TOKEN}` }],
    ['Basic scheme', { authorization: basic }],
    ['opaque authorization', { authorization: OPAQUE_9 }],
    ['session cookie', { cookies: `sessionid=${OPAQUE_10}; Path=/; HttpOnly` }],
    ['cookie shape', { cookies: GITHUB_TOKEN }],
    ['JSON string token under authorization', { authorization: JSON.stringify({ token: OPAQUE_11 }) }],
    ['plural authorizations', { authorizations: [OPAQUE_9] }],
    ['nested opaque authorization', { authorization: { value: OPAQUE_10 } }],
  ];
  for (const [label, value] of credentials) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, false, `w639 F5: ${label} must still be flagged`);
    for (const secret of [BEARER_TOKEN, GITHUB_TOKEN, OPAQUE_9, OPAQUE_10, OPAQUE_11, basic]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, `${label} never echoes the value`);
    }
  }
});

// ---------------------------------------------------------------------------
// TEST 7 — W639-R1 FIXED (R12): a contextual authorization/cookie child key
//          inside a strong secret container no longer downgrades inherited
//          strong classification. credentials.authorization, credentials.cookies
//          and password.cookie short opaque values are findings again, while
//          bare authorization/cookies policy values stay clean.
// ---------------------------------------------------------------------------
test('W639-R1 fixed — a strong secret container dominates a contextual authorization/cookie child key (credentials.authorization, credentials.cookies, password.cookie flag; bare policy values stay clean)', (t) => {
  const direct = scanSingleText(JSON.stringify({ credentials: { authorization: 'hunter2-prod' } }));
  assert.equal(direct.ok, false, 'W639-R1: credentials.authorization short opaque value is flagged');
  assert.equal(direct.findingCount, 1);
  assert.ok(direct.findings.some((finding) => finding.path === '$.credentials.authorization'
    && finding.kind === 'json-secret-key-value'), 'the finding is at the strong-container child path');
  assert.equal(JSON.stringify(direct).includes('hunter2-prod'), false, 'the credential value is never echoed');
  const directCookie = scanSingleText(JSON.stringify({ credentials: { cookies: 'sameSite=lax' } }));
  assert.equal(directCookie.ok, false, 'W639-R1: credentials.cookies inherits strong, not contextual');
  assert.equal(directCookie.findingCount, 1);
  const passwordCookie = scanSingleText(JSON.stringify({ password: { cookie: 's3cr3t' } }));
  assert.equal(passwordCookie.ok, false, 'W639-R1: password.cookie short value is flagged');
  assert.equal(passwordCookie.findingCount, 1);

  // Direction check: bare contextual policy values are still clean (F5 not regressed).
  for (const benign of [
    { authorization: 'required' }, { authorization: 'optional' }, { cookie: 'sameSite=lax' },
    { cookies: 'sameSite=lax' }, { cookies: 'secure; httponly; sameSite=strict' },
    { headers: { authorization: 'required', cookies: 'sameSite=lax' } },
    { authorization: { scheme: 'bearer', required: false } }, { cookies: 'theme=dark' },
  ]) {
    const scan = scanSingleText(JSON.stringify(benign));
    assert.equal(scan.ok, true, `bare policy value stays clean: ${JSON.stringify(benign)}`);
    assert.equal(scan.findingCount, 0);
  }

  // Contrasts: the strong key alone still flags; a credential-looking
  // contextual value outside a strong container still flags.
  assert.equal(scanSingleText(JSON.stringify({ credentials: { password: 'hunter2-prod' } })).ok, false,
    'contrast: credentials.password is still strong');
  assert.equal(scanSingleText(JSON.stringify({ authorization: `Bearer ${BEARER_TOKEN}` })).ok, false,
    'contrast: credential-looking authorization is still flagged');

  // End-to-end: the archive is refused at verify, preview, and direct restore.
  const fixture = createFixture(t);
  const doc = JSON.stringify({ credentials: { authorization: 'hunter2-prod' } });
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r.r1.authorization': doc });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, false, 'W639-R1: archive scan refuses the short opaque credential');
  assert.equal(verified.credentialScan.findingCount, 1);
  assert.equal(JSON.stringify(verified).includes('hunter2-prod'), false, 'the verify result never echoes the credential');
  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra ?? {}, 'previewDigest'), false,
    'no previewDigest is issued');
  assert.equal(JSON.stringify(preview).includes('hunter2-prod'), false, 'the preview result never echoes the credential');
  const restored = captureThrow(() => restore(fixture));
  assert.equal(restored.threw, true, 'W639-R1: restore no longer proceeds');
  assert.equal(restored.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(existsSync(fixture.targetDir), false, 'no target DB is published');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');
});

// ---------------------------------------------------------------------------
// TEST 8 — W637-F7 FIXED: preview and apply fail closed when the verify seam
//          returns a missing, non-object, not-ok or truthy-non-boolean scan.
// ---------------------------------------------------------------------------
test('W637R-F7 fixed — preview and apply fail closed on a missing, non-object, ok:false or truthy-non-boolean credentialScan seam (409, no previewDigest, no target)', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r.f7.missing_scan': JSON.stringify({ api_key: OPAQUE }) });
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
    const coPreview = createV7RestoreCoordinator({
      liveDataDir: fixture.live, databasePath: fixture.dbPath, now: () => NOW,
      service: { verifyFullDatabaseBackup: () => invalid },
    });
    const preview = captureThrow(() => coPreview.preview(previewBody(fixture)));
    assert.equal(preview.threw, true, `${label}: preview must fail closed`);
    assert.equal(preview.code, 'restore/credential-shaped-value');
    assert.equal(preview.status, 409);
    assert.equal(preview.extra.previewDigest, undefined, `${label}: no previewDigest is issued`);
    assert.equal(Object.prototype.hasOwnProperty.call(preview.extra, 'previewDigest'), false);
    assert.equal(preview.extra.credentialScan.ok, false);
    assert.equal(existsSync(fixture.targetDir), false, `${label}: refused preview creates no target`);
  }
  for (const [label, invalid] of variants) {
    let verifyCalls = 0;
    const coApply = createV7RestoreCoordinator({
      liveDataDir: fixture.live, databasePath: fixture.dbPath, now: () => NOW,
      service: {
        verifyFullDatabaseBackup: () => {
          verifyCalls += 1;
          return verifyCalls === 1 ? cleanSeam : invalid;
        },
      },
    });
    const issued = coApply.preview(previewBody(fixture));
    assert.equal(issued.ok, true, `${label}: seam-issued preview before the invalid verify`);
    assert.equal(typeof issued.previewDigest, 'string');
    const applied = captureThrow(() => coApply.apply(applyBody(fixture, issued)));
    assert.equal(applied.threw, true, `${label}: apply must fail closed on an invalid scan`);
    assert.equal(applied.code, 'restore/credential-shaped-value');
    assert.equal(applied.status, 409);
    assert.equal(existsSync(fixture.targetDir), false, `${label}: refused apply creates no target`);
  }
});

// ---------------------------------------------------------------------------
// TEST 9 — original W581-F3 vector re-run and clean negative controls: the
//          value_json api_key secret is refused, negative controls restore
//          verbatim with a zero-finding, sealed scan and no token echo.
// ---------------------------------------------------------------------------
test('W637R re-run — original W581-F3 vector (value_json api_key) is still refused with no echo; placeholder/normal controls restore verbatim with zero-finding sealed evidence and epoch-2 receipts', (t) => {
  // A. Negative controls restore unchanged.
  const clean = createFixture(t);
  mutateDb(clean.dbPath, (db) => {
    insertSettings(db, {
      'w637r.negative.placeholders': PLACEHOLDER_JSON,
      'w637r.negative.normal': NORMAL_JSON,
    });
    db.prepare('UPDATE audit_events SET payload_json = ? WHERE id = ?')
      .run(JSON.stringify({ note: NORMAL_DESCRIPTION, items: [1, 2, 3], flag: true }), 'a_w637r_normal');
  });
  const cleanBefore = logicalDbFingerprint(clean.dbPath);
  backup(clean);
  const cleanVerified = verifyFullDatabaseBackup({ archivePath: clean.archivePath, passphrase: PASSPHRASE });
  assert.equal(cleanVerified.credentialScan.ok, true);
  const cleanRestored = restore(clean);
  assert.equal(cleanRestored.ok, true);
  const valueScan = cleanRestored.hardening.credentialScan.valueScan;
  assert.equal(valueScan.ok, true);
  assert.equal(valueScan.findingCount, 0);
  assert.equal(valueScan.complete, true);
  assert.ok(valueScan.scanned.textValues > 0);
  assert.ok(valueScan.scanned.jsonDocuments >= 2);
  assert.equal(cleanRestored.hardening.totals.credentialValuesFound, 0);
  assert.match(valueScan.heuristic, /content-aware value scan/);
  assert.deepEqual(valueScan.limits, { ...LIMITS });
  const cleanTargetDb = new DatabaseSync(join(clean.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(cleanTargetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w637r.negative.placeholders').value_json,
      PLACEHOLDER_JSON);
    assert.equal(cleanTargetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w637r.negative.normal').value_json,
      NORMAL_JSON);
    assert.equal(cleanTargetDb.prepare('SELECT description FROM projects WHERE id = ?').get('p_w637r').description, NORMAL_DESCRIPTION);
  } finally { cleanTargetDb.close(); }
  const cleanReportRaw = readFileSync(join(clean.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const cleanReceiptRaw = readFileSync(join(clean.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  const cleanReport = JSON.parse(cleanReportRaw);
  const cleanReceipts = cleanReceiptRaw.trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(cleanReport.hardening.credentialScan.valueScan.ok, true);
  assert.equal(cleanReport.runtimeManifest.restoredState.credentialScan.ok, true);
  assert.equal(cleanReceipts.length, 2);
  assert.equal(cleanReceipts[1].chainEpoch, 2);
  assert.equal(cleanReceipts[1].hardening.credentialScan.valueScan.ok, true);
  assert.equal(cleanReceipts[1].hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(verifyRestoreAuditChain({ targetDir: clean.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: clean.targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(logicalDbFingerprint(clean.dbPath), cleanBefore);

  // B. Original W581-F3 vector: value_json api_key secret + plain-text token.
  const blocked = createFixture(t);
  mutateDb(blocked.dbPath, (db) => {
    insertSettings(db, { 'w637r.original.vector': JSON.stringify({ api_key: OPAQUE_2 }) });
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637r');
  });
  const blockedBefore = logicalDbFingerprint(blocked.dbPath);
  backup(blocked);
  const verified = verifyFullDatabaseBackup({ archivePath: blocked.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, false);
  assert.equal(verified.credentialScan.findingCount, 2);
  assert.equal(JSON.stringify(verified).includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(verified).includes(OPAQUE_2), false);

  const co = coordinatorFor(blocked);
  const preview = captureThrow(() => co.preview(previewBody(blocked)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.match(preview.message, /workforce_settings\.value_json/);
  assert.match(preview.message, /\$\.api_key/);
  assert.equal(preview.message.includes(GITHUB_TOKEN), false);
  assert.equal(preview.message.includes(OPAQUE_2), false);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(OPAQUE_2), false);
  assert.equal(preview.extra.previewDigest, undefined);
  assert.equal(existsSync(blocked.targetDir), false);

  const direct = captureThrow(() => restore(blocked));
  assert.equal(direct.threw, true);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(direct.message, /projects\.description/);
  assert.equal(direct.message.includes(GITHUB_TOKEN), false);
  assert.equal(direct.message.includes(OPAQUE_2), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(OPAQUE_2), false);
  assert.equal(direct.details.credentialScan.ok, false);
  assert.equal(direct.details.credentialScan.findingCount, 2);
  assert.equal(existsSync(blocked.targetDir), false);
  assert.equal(logicalDbFingerprint(blocked.dbPath), blockedBefore);

  // C. Clean retry after removing the credential-bearing values.
  mutateDb(blocked.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(NORMAL_DESCRIPTION, 'p_w637r');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run('w637r.original.vector');
  });
  const afterCleanup = logicalDbFingerprint(blocked.dbPath);
  backup(blocked);
  const secondPreview = co.preview(previewBody(blocked));
  assert.equal(secondPreview.ok, true);
  const applied = co.apply(applyBody(blocked, secondPreview));
  assert.equal(applied.restored, true);
  const reportRaw = readFileSync(join(blocked.targetDir, 'restore-audit', 'recovery-report.json'), 'utf8');
  const receiptRaw = readFileSync(join(blocked.targetDir, 'restore-audit', 'receipts.jsonl'), 'utf8');
  const report = JSON.parse(reportRaw);
  const receipts = receiptRaw.trim().split('\n').map((line) => JSON.parse(line));
  for (const [label, raw] of [['report', reportRaw], ['receipts', receiptRaw], ['manifest', JSON.stringify(report.runtimeManifest)]]) {
    assert.equal(raw.includes(GITHUB_TOKEN), false, `${label} must not contain the old token`);
    assert.equal(raw.includes(OPAQUE_2), false, `${label} must not contain the old JSON secret`);
  }
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(receipts[1].hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.ok, true);
  for (const finding of verified.credentialScan.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ['column', 'kind', 'matchLength', 'path', 'rowRef', 'table']);
  }
  assert.equal(verifyRestoreAuditChain({ targetDir: blocked.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: blocked.targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(logicalDbFingerprint(blocked.dbPath), afterCleanup);
});

// ---------------------------------------------------------------------------
// TEST 10 — fixed caps at exact boundary and fail closed one past it.
// ---------------------------------------------------------------------------
test('W637R caps — fixed limits hold exactly at the boundary and fail closed one past it (tables/columns/rows/field chars/total chars)', () => {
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

// ---------------------------------------------------------------------------
// TEST 11 — findings cap / truncation honesty (maxFindings unchanged).
// ---------------------------------------------------------------------------
test('W637R findings cap — storage truncates at 100 while findingCount keeps counting (105 findings)', () => {
  const db = memoryDb();
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    const obj = {};
    for (let index = 0; index < LIMITS.maxFindings + 5; index += 1) obj[`k${index}`] = { api_key: `W637ReauditTruncationValue${index}` };
    db.prepare('INSERT INTO t(v) VALUES (?)').run(JSON.stringify(obj));
    const scan = scanRestoreCredentialValues(db);
    assert.equal(scan.ok, false);
    assert.equal(scan.complete, true);
    assert.equal(scan.findingCount, LIMITS.maxFindings + 5);
    assert.equal(scan.findings.length, LIMITS.maxFindings);
    assert.equal(scan.findingsTruncated, true);
  } finally {
    db.close();
  }
});

// ---------------------------------------------------------------------------
// TEST 12 — post-migration in-transaction scan + rollback path re-run.
// ---------------------------------------------------------------------------
test('W637R rollback — a clean archive that gains a credential during migration is still refused in-transaction; target removed and clean retry succeeds', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const archiveVerified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(archiveVerified.credentialScan.ok, true, 'the archive is clean; the credential is migration-added');

  let migrationSawCredential = false;
  const migrationsWithInjectedCredential = (db) => {
    const applied = migrate(db);
    db.prepare('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)')
      .run('w637r.migration.injected', JSON.stringify({ api_key: OPAQUE_3 }), AT);
    migrationSawCredential = true;
    return applied;
  };
  const refused = captureThrow(() => restore(fixture, { migrations: migrationsWithInjectedCredential }));
  assert.equal(migrationSawCredential, true);
  assert.equal(refused.threw, true);
  assert.equal(refused.code, E.CREDENTIAL_VALUE_DETECTED, 'the post-migration scan refuses the migration-added credential');
  assert.match(refused.message, /workforce_settings\.value_json/);
  assert.match(refused.message, /\$\.api_key/);
  assert.equal(refused.message.includes(OPAQUE_3), false);
  assert.equal(JSON.stringify(refused.details ?? {}).includes(OPAQUE_3), false);
  assert.equal(existsSync(fixture.targetDir), false, 'the failed target is rolled back and removed');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore);

  const clean = restore(fixture);
  assert.equal(clean.ok, true);
  assert.equal(clean.hardening.credentialScan.valueScan.ok, true);
  assert.equal(clean.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(existsSync(join(fixture.targetDir, 'shall-control-center.db')), true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
});

// ---------------------------------------------------------------------------
// TEST 13 — a clean previewDigest cannot apply a credential archive swapped in
//           at the same path (apply re-verifies and refuses 409, no target).
// ---------------------------------------------------------------------------
test('W637R apply re-verify — a clean previewDigest cannot apply a credential-bearing archive swapped in at the same path; 409 and no target', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const cleanArchivePath = fixture.archivePath;
  const cleanBytes = readFileSync(cleanArchivePath);
  const co = coordinatorFor(fixture);
  const cleanPreview = co.preview(previewBody(fixture));
  assert.equal(cleanPreview.ok, true);

  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637r');
  });
  backup(fixture);
  const credentialArchivePath = fixture.archivePath;
  assert.notEqual(credentialArchivePath, cleanArchivePath);
  writeFileSync(cleanArchivePath, readFileSync(credentialArchivePath));
  assert.notEqual(sha256Hex(readFileSync(cleanArchivePath)), sha256Hex(cleanBytes));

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
// TEST 14 — ordering re-run: archive scan precedes target preflight/creation;
//           a pre-existing target is untouched; fresh parent gains no entries.
// ---------------------------------------------------------------------------
test('W637R ordering — archive credential scan runs before target preflight: pre-existing target untouched, no new entries in a fresh parent', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637r');
  });
  backup(fixture);

  mkdirSync(fixture.targetDir, { mode: 0o700 });
  writeFileSync(join(fixture.targetDir, 'sentinel.txt'), 'pre-existing target must survive\n');
  const preexisting = captureThrow(() => restore(fixture));
  assert.equal(preexisting.threw, true);
  assert.equal(preexisting.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.notEqual(preexisting.code, E.TARGET_EXISTS, 'credential scan precedes target preflight');
  assert.equal(readFileSync(join(fixture.targetDir, 'sentinel.txt'), 'utf8'), 'pre-existing target must survive\n');
  assert.deepEqual(readdirSync(fixture.targetDir), ['sentinel.txt']);
  rmSync(fixture.targetDir, { recursive: true, force: true });

  const entriesBefore = readdirSync(fixture.root).sort();
  const fresh = captureThrow(() => restore(fixture));
  assert.equal(fresh.threw, true);
  assert.equal(fresh.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(existsSync(fixture.targetDir), false, 'no target directory is created');
  assert.deepEqual(readdirSync(fixture.root).sort(), entriesBefore, 'the refused restore leaves the parent unchanged');
});

// ---------------------------------------------------------------------------
// TEST 15 — exclusions/allow-list and malformed JSON residual re-run.
// ---------------------------------------------------------------------------
test('W637R residual controls — excluded-table token is emptied by backup policy; allow-listed column skipped; malformed JSON shape scan and unprefixed residual unchanged', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('INSERT INTO sessions(id, user_id, expires_at, device_info) VALUES (?,?,?,?)')
      .run('s_w637r_excluded', 'u_w637r', '2030-01-01T00:00:00.000Z', `device ${GITHUB_TOKEN}`);
  });
  const sourceDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    assert.equal(scanRestoreCredentialValues(sourceDb).ok, true, 'excluded table rows are outside the value scan');
  } finally { sourceDb.close(); }
  backup(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE }).credentialScan.ok, true);
  const restored = restore(fixture);
  assert.equal(restored.ok, true);
  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 0, 'excluded table is empty in the restored DB');
  } finally { targetDb.close(); }

  const db = memoryDb();
  try {
    db.exec('CREATE TABLE task_leases(id INTEGER PRIMARY KEY, fencing_token TEXT)');
    db.prepare('INSERT INTO task_leases(id, fencing_token) VALUES (?, ?)').run(1, GITHUB_TOKEN);
    const allowed = scanRestoreCredentialValues(db);
    assert.equal(allowed.ok, true, 'task_leases.fencing_token is a documented non-credential evidence column');
    assert.equal(allowed.scanned.columns, 1, 'only the id column, not the allow-listed column, is counted');
  } finally { db.close(); }

  // Malformed JSON: token shape found by the raw shape scan; an unprefixed
  // secret under a secret-like key is still the documented residual.
  const malformedShape = captureScan(`{"api_key": "${GITHUB_TOKEN}"`);
  assert.equal(malformedShape.scan.ok, false);
  assert.ok(malformedShape.scan.findings.some((finding) => finding.kind === 'github-token' && finding.path === null));
  const malformedUnprefixed = captureScan(`{"api_key":"${OPAQUE_4}"`);
  assert.equal(malformedUnprefixed.scan.ok, true);
  assert.equal(malformedUnprefixed.scan.findingCount, 0);
});

// ---------------------------------------------------------------------------
// TEST 16 — verifyRestoreRuntimeManifest re-scan (re-sealed wrong count and
//           missing credentialScan are both tampered). Re-run of the w637 pin.
// ---------------------------------------------------------------------------
test('W637R manifest verifier — a re-sealed manifest with a wrong credentialScan scanned count, and one missing credentialScan, are both rejected as tampered', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const restored = restore(fixture);
  assert.equal(restored.ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);

  resealReport(fixture.targetDir, (report) => {
    report.runtimeManifest.restoredState.credentialScan.scanned.textValues += 1;
  });
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true, 'recomputed audit chain is internally consistent');
  const mismatched = captureThrow(() => verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir }));
  assert.equal(mismatched.threw, true);
  assert.equal(mismatched.code, E.RUNTIME_MANIFEST_TAMPERED);
  assert.match(mismatched.message, /credential value scan no longer matches the restored DB/);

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
// TEST 17 — W639-R2 FIXED (R12): the suffix-qualified authorization/cookie(s)
//           key family (authorizationValue, cookieValue, cookiesJson, ...) is
//           classified strong again; short Bearer and session cookie values
//           are flagged, exact authorization/cookies policy keys stay clean.
// ---------------------------------------------------------------------------
test('W639-R2 fixed — suffix-qualified authorization/cookie keys (authorizationValue, cookieValue, cookiesJson, ...) are classified again, short Bearer and session cookie values flag, end-to-end restore is refused', (t) => {
  const keys = ['authorizationValue', 'authorization_value', 'cookieValue', 'cookiesValue',
    'cookiesJson', 'authorizationHash', 'cookieData', 'cookiesString', 'authorizationPem', 'cookiesHash'];
  for (const key of keys) {
    const scan = scanSingleText(JSON.stringify({ [key]: 'hunter2-prod' }));
    assert.equal(scan.ok, false, `W639-R2: ${key} is classified again`);
    assert.equal(scan.findingCount, 1);
    assert.ok(scan.findings.some((finding) => finding.path === `$.${key}`
      && finding.kind === 'json-secret-key-value'), `${key}: finding at the scalar leaf path`);
    assert.equal(JSON.stringify(scan).includes('hunter2-prod'), false, `${key}: the value is never echoed`);
  }
  // A short unshaped Bearer value (under 20 chars after the scheme, so the
  // shape layer does not catch it) and a single session cookie pair are
  // non-placeholder opaque values in the strongly classified suffix family.
  const SHORT_BEARER = 'Bearer shortbearer12345';
  const bearer = scanSingleText(JSON.stringify({ authorizationValue: SHORT_BEARER }));
  assert.equal(bearer.ok, false, 'W639-R2: authorizationValue with short Bearer is flagged');
  assert.equal(bearer.findingCount, 1);
  assert.equal(JSON.stringify(bearer).includes(SHORT_BEARER), false, 'the short Bearer value is never echoed');
  const cookiePair = scanSingleText(JSON.stringify({ cookieValue: 'sessionid=abcdefghijkl' }));
  assert.equal(cookiePair.ok, false, 'W639-R2: cookieValue with a session pair is flagged');
  assert.equal(cookiePair.findingCount, 1);
  // Placeholders stay clean under the suffix family (strong does not mean every string).
  for (const placeholder of ['changeme', '{{ authorizationValue }}', 'env:AUTH_VALUE']) {
    const scan = scanSingleText(JSON.stringify({ authorizationValue: placeholder }));
    assert.equal(scan.ok, true, `placeholder under authorizationValue stays clean: ${placeholder}`);
  }
  // Direction check: the exact authorization/cookies keys keep the benign
  // contextual policy predicate.
  for (const benign of [
    { authorization: 'required' }, { authorization: 'optional' }, { cookie: 'sameSite=lax' },
    { cookies: 'sameSite=lax' }, { cookies: 'secure; httponly; sameSite=strict' },
    { headers: { authorization: 'required', cookies: 'sameSite=lax' } },
    { authorization: { scheme: 'bearer', required: false } }, { cookies: 'theme=dark' },
  ]) {
    const scan = scanSingleText(JSON.stringify(benign));
    assert.equal(scan.ok, true, `exact authorization/cookies policy value stays clean: ${JSON.stringify(benign)}`);
    assert.equal(scan.findingCount, 0);
  }
  // Contrasts: the bare contextual key still applies its contextual predicate.
  assert.equal(scanSingleText(JSON.stringify({ authorization: SHORT_BEARER })).ok, false,
    'contrast: authorization with short Bearer is still flagged');
  assert.equal(scanSingleText(JSON.stringify({ cookies: 'sessionid=abcdefghijkl' })).ok, false,
    'contrast: cookies with a session pair is still flagged');
  assert.equal(scanSingleText(JSON.stringify({ authorizationValue: JSON.stringify({ token: 'hunter2-prod' }) })).ok, false,
    'contrast: an embedded strong token key is still found through scalar recursion');

  // End-to-end: the archive is refused at verify, preview, and direct restore.
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r.r2.authorizationValue': JSON.stringify({ authorizationValue: SHORT_BEARER }) });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, false, 'W639-R2: archive scan refuses the short Bearer value');
  assert.equal(verified.credentialScan.findingCount, 1);
  assert.equal(JSON.stringify(verified).includes(SHORT_BEARER), false, 'the verify result never echoes the credential');
  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra ?? {}, 'previewDigest'), false,
    'no previewDigest is issued');
  assert.equal(JSON.stringify(preview).includes(SHORT_BEARER), false, 'the preview result never echoes the credential');
  const restored = captureThrow(() => restore(fixture));
  assert.equal(restored.threw, true, 'W639-R2: restore no longer proceeds');
  assert.equal(restored.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(existsSync(fixture.targetDir), false, 'no target DB is published');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');
});

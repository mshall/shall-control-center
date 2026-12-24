// V10 R02 / W581-F3 — ROUND 133 INDEPENDENT re-validation of the w641 fixes
// for W639-R1 and W639-R2 (subject 1ce3cfe5), and re-run of W637-F1..F7 plus
// the benign-policy negative controls (subject chain 65605ea0 -> 1e03d73b ->
// f2f00631 -> 84ffc334 -> 1ce3cfe5).
//
// NEW validation file only. No product source, no existing test (w641 fix
// tests, updated re-validation test, w639 fixes, w636 test, w637 audits) and no
// ledger/CP/README/R01 or existing evidence payload is edited.
//
// Targeted, keychain-free: temporary synthetic SQLite DBs and synthetic
// archives only. No Keychain/SecureStore/credentials import, no real account,
// device or network, no deployment or spend, no full test suite.
//
// AI evidence-level validation only: NOT R02/C4 acceptance or qualification
// and NOT a release GO. W581-F2 and W581-F4 remain OPEN.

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

const PASSPHRASE = 'synthetic-only-w637r12-revalidation-passphrase';
const AT = '2026-12-23T12:00:00.000Z';
const BACKUP_ISO = '2026-12-23T13:00:00.000Z';
const RESTORE_ISO = '2026-12-23T14:00:00.000Z';
const NOW = Date.parse('2026-12-23T15:00:00.000Z');

// ---------------------------------------------------------------------------
// Synthetic token-shaped literals assembled at runtime (no literal secret in
// the tracked tree). All are obviously synthetic ("W637R12...").
// ---------------------------------------------------------------------------
const pad = (text, length) => text.padEnd(length, 'A').slice(0, length);
const GITHUB_TOKEN = ['ghp', '_', pad('W637R12AuditGithub', 36)].join('');
const GITLAB_TOKEN = ['glpat', '-', pad('W637R12AuditGitlab', 24)].join('');
const SLACK_TOKEN = ['xoxb', '-', pad('W637R12AuditSlack', 24)].join('');
const NPM_TOKEN = ['npm', '_', pad('W637R12AuditNpm', 36)].join('');
const GOOGLE_API_KEY = ['AIza', pad('W637R12AuditGoogle', 35)].join('');
const OPENAI_API_KEY = ['sk', '-proj-', pad('W637R12AuditOpenAI', 24)].join('');
const BEARER_TOKEN = 'W637R12AuditBearerToken0123456789AbCd';
const PEM_BLOCK = ['-----BEGIN ', 'OPENSSH PRIVATE KEY-----', '\nW637R12AuditPemProbe\n', '-----END OPENSSH PRIVATE KEY-----'].join('');
const AWS_ACCESS_KEY_ID = ['AKIA', pad('W637R12AUDITPROBE', 16)].join('');
const AWS_SECRET = 'W637R12AuditAwsSecretAccessKeyValue00000000';
const AWS_CONTEXT = `aws_access_key_id=${AWS_ACCESS_KEY_ID} aws_secret_access_key=${AWS_SECRET}`;

const SHORT_BEARER = 'Bearer shortbearer12345';

// Unprefixed opaque values: NOT token shapes; they exercise only the JSON
// secret-like-key layer.
const OPAQUE = 'W637R12OpaqueCredentialValue000000000000000000';
const OPAQUE_2 = 'W637R12OpaqueCredentialValueTwo0000000000000000';
const OPAQUE_3 = 'W637R12OpaqueCredentialValueThree00000000000000';
const OPAQUE_4 = 'W637R12OpaqueCredentialValueFour000000000000000';
const OPAQUE_5 = 'W637R12OpaqueCredentialValueFive000000000000000';
const OPAQUE_6 = 'W637R12OpaqueCredentialValueSix0000000000000000';
const OPAQUE_7 = 'W637R12OpaqueCredentialValueSeven00000000000000';
const OPAQUE_8 = 'W637R12OpaqueCredentialValueEight00000000000000';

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

const BENIGN_CONTEXTUAL = [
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

// ---------------------------------------------------------------------------
// Fixture helpers (fresh copies; nothing imported from other test files).
// ---------------------------------------------------------------------------
function seedBasics(db) {
  db.exec('BEGIN');
  try {
    const insert = (sql, ...params) => db.prepare(sql).run(...params);
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't_w637r12', 'w637r12-audit', 'W637R12 Revalidation Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o_w637r12', 't_w637r12', 'W637R12 Revalidation Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w_w637r12', 'o_w637r12', 'W637R12 Revalidation Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u_w637r12', 't_w637r12', 'owner@w637r12.invalid', 'W637R12 Revalidation Owner', 'org_owner', 'active');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status,description) VALUES (?,?,?,?,?,?)',
      'p_w637r12', 'w_w637r12', 'W637R12 revalidation normal project', 'existing', 'active', NORMAL_DESCRIPTION);
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a_w637r12_normal', AT, 't_w637r12', 'u_w637r12', 'w637r12.audit.normal', JSON.stringify({ n: 1, action: 'normal' }));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w637r12-'));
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
  writeFileSync(join(live, 'brand.json'), '{"name":"W637R12 revalidation fixture"}\n');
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

function assertRefusedEndToEnd(fixture, { label, valueText, path }) {
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true, `${label}: archive authenticity still verifies`);
  assert.equal(verified.credentialScan.ok, false, `${label}: archive scan is unsafe`);
  assert.ok(verified.credentialScan.findingCount >= 1, `${label}: at least one finding`);
  assert.ok(verified.credentialScan.findings.some((finding) => finding.path === path), `${label}: finding at ${path}`);
  assert.equal(JSON.stringify(verified).includes(valueText), false, `${label}: verify result never echoes the value`);

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true, `${label}: preview refuses`);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(preview.extra.previewDigest, undefined, `${label}: no previewDigest`);
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra, 'previewDigest'), false);
  assert.equal(preview.message.includes(valueText), false, `${label}: preview message no echo`);
  assert.equal(JSON.stringify(preview.extra ?? {}).includes(valueText), false, `${label}: preview extra no echo`);
  assert.equal(existsSync(fixture.targetDir), false, `${label}: refused preview creates no target`);

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true, `${label}: direct restore refuses`);
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(direct.message.includes(valueText), false, `${label}: direct error message no echo`);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(valueText), false, `${label}: direct error details no echo`);
  assert.equal(existsSync(fixture.targetDir), false, `${label}: no target DB is published`);
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, `${label}: live source unchanged`);
}

// ---------------------------------------------------------------------------
// TEST 1 — W639-R1 FIXED: strong secret container dominates a contextual
//          authorization/cookie child key (direct scan matrix).
// ---------------------------------------------------------------------------
test('W637R12-R1 fixed — a strong secret container dominates a contextual authorization/cookie child key (direct scan: credentials.authorization, credentials.cookies, password.cookie, arrays, neutral nesting, JSON-in-string)', () => {
  const flagged = [
    [JSON.stringify({ credentials: { authorization: 'hunter2-prod' } }), '$.credentials.authorization'],
    [JSON.stringify({ credentials: { cookies: 'sameSite=lax' } }), '$.credentials.cookies'],
    [JSON.stringify({ password: { cookie: 's3cr3t' } }), '$.password.cookie'],
    [JSON.stringify({ credentials: { authorization: { note: 'hunter2-prod' } } }), '$.credentials.authorization.note'],
    [JSON.stringify({ credentials: [{ authorization: 'hunter2-prod' }] }), '$.credentials[0].authorization'],
    [JSON.stringify({ secret: { headers: { cookie: 's3cr3t-long' } } }), '$.secret.headers.cookie'],
    [JSON.stringify({ api_key: { nested: { authorization: 'hunter2-prod' } } }), '$.api_key.nested.authorization'],
  ];
  for (const [doc, path] of flagged) {
    const scan = scanSingleText(doc);
    assert.equal(scan.ok, false, `W639-R1: strong container must dominate contextual key: ${doc.slice(0, 60)}`);
    assert.ok(scan.findings.some((finding) => finding.path === path && finding.kind === 'json-secret-key-value'),
      `W639-R1: expected a finding at ${path}, got ${JSON.stringify(scan.findings.map((finding) => finding.path))}`);
    assert.equal(JSON.stringify(scan).includes('hunter2-prod'), false, 'the short opaque value is never echoed');
    assert.equal(JSON.stringify(scan).includes('s3cr3t'), false, 'the short cookie value is never echoed');
  }
  // Nested JSON-in-string inside a strong container is walked as strong too.
  const nestedString = scanSingleText(JSON.stringify({
    credentials: JSON.stringify({ authorization: 'hunter2-prod' }),
  }));
  assert.equal(nestedString.ok, false);

  // Placeholder values stay clean even under a strong container.
  for (const placeholder of ['changeme', '{{ token }}', 'env:COOKIE_VALUE']) {
    const scan = scanSingleText(JSON.stringify({ credentials: { authorization: placeholder } }));
    assert.equal(scan.ok, true, `placeholder ${placeholder} under credentials.authorization stays clean`);
  }

  // Direction check: exact (bare) contextual keys keep the w639 predicate.
  for (const benign of BENIGN_CONTEXTUAL) {
    const scan = scanSingleText(JSON.stringify(benign));
    assert.equal(scan.ok, true, `bare policy value stays clean: ${JSON.stringify(benign)}`);
    assert.equal(scan.findingCount, 0);
  }
  assert.equal(scanSingleText(JSON.stringify({ authorization: SHORT_BEARER })).ok, false,
    'contrast: credential-looking bare authorization is still flagged');
  assert.equal(scanSingleText(JSON.stringify({ credentials: { password: 'hunter2-prod' } })).ok, false,
    'contrast: credentials.password was always strong');
});

// ---------------------------------------------------------------------------
// TEST 2 — W639-R1 FIXED end to end.
// ---------------------------------------------------------------------------
test('W637R12-R1 fixed end-to-end — credentials.authorization short opaque value is refused at verify/preview/direct restore with no previewDigest, no target, no echo, live source unchanged', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r12.r1.authorization': JSON.stringify({ credentials: { authorization: 'hunter2-prod' } }) });
  });
  backup(fixture);
  assertRefusedEndToEnd(fixture, {
    label: 'W639-R1', valueText: 'hunter2-prod', path: '$.credentials.authorization',
  });
});

// ---------------------------------------------------------------------------
// TEST 3 — W639-R2 FIXED: suffix-qualified authorization/cookie keys are
//          strong again; exact policy keys stay contextual.
// ---------------------------------------------------------------------------
test('W637R12-R2 fixed — suffix-qualified authorization/cookie/cookies keys (camel/snake/UPPER/version/stacked suffix) are strong again; exact policy keys stay contextual; placeholders and lookalike non-suffix keys stay clean', () => {
  const keys = [
    'authorizationValue', 'authorization_value', 'cookieValue', 'cookiesValue',
    'cookiesJson', 'authorizationHash', 'cookieData', 'cookiesString',
    'authorizationPem', 'cookiesHash', 'authorizationText', 'cookiesDigest',
    'cookieRaw', 'authorizationValues', 'cookies_hash_v2', 'API_COOKIES_JSON',
    'authorizationValueHash', 'cookiesValueV2',
  ];
  for (const key of keys) {
    const scan = scanSingleText(JSON.stringify({ [key]: 'hunter2-prod' }));
    assert.equal(scan.ok, false, `W639-R2: ${key} must be classified strong again`);
    assert.ok(scan.findings.some((finding) => finding.path === `$.${key}`
      && finding.kind === 'json-secret-key-value'), `${key}: finding at $.${key}`);
    assert.equal(JSON.stringify(scan).includes('hunter2-prod'), false, `${key}: value never echoed`);
  }
  // Non-placeholder, non-shape values under the suffix family are findings.
  const bearer = scanSingleText(JSON.stringify({ authorizationValue: SHORT_BEARER }));
  assert.equal(bearer.ok, false, 'authorizationValue with a short unshaped Bearer is flagged');
  assert.equal(bearer.findingCount, 1);
  assert.equal(JSON.stringify(bearer).includes(SHORT_BEARER), false);
  const cookiePair = scanSingleText(JSON.stringify({ cookieValue: 'sessionid=abcdefghijkl' }));
  assert.equal(cookiePair.ok, false, 'cookieValue with a session pair is flagged');

  // Placeholders under the suffix family stay clean (strong != every string).
  for (const placeholder of ['changeme', '{{ authorizationValue }}', 'env:AUTH_VALUE', 'test-only']) {
    const scan = scanSingleText(JSON.stringify({ authorizationValue: placeholder }));
    assert.equal(scan.ok, true, `placeholder under authorizationValue stays clean: ${placeholder}`);
  }

  // Exact authorization/cookie/cookies keys keep the benign contextual predicate.
  for (const benign of BENIGN_CONTEXTUAL) {
    const scan = scanSingleText(JSON.stringify(benign));
    assert.equal(scan.ok, true, `exact contextual policy value stays clean: ${JSON.stringify(benign)}`);
    assert.equal(scan.findingCount, 0);
  }
  assert.equal(scanSingleText(JSON.stringify({ authorization: SHORT_BEARER })).ok, false,
    'contrast: bare authorization short Bearer is still flagged');
  assert.equal(scanSingleText(JSON.stringify({ cookies: 'sessionid=abcdefghijkl' })).ok, false,
    'contrast: bare cookies session pair is still flagged');

  // Non-suffix lookalike policy keys are not secret-classified.
  for (const [key, value] of [
    ['authorizationPolicy', 'optional'], ['cookieConsent', 'granted'], ['cookiesCount', 3],
    ['authorizationMode', 'required'], ['tokenPolicy', OPAQUE],
  ]) {
    const scan = scanSingleText(JSON.stringify({ [key]: value }));
    assert.equal(scan.ok, true, `${key} lookalike/policy key stays clean`);
  }
});

// ---------------------------------------------------------------------------
// TEST 4 — W639-R2 FIXED end to end.
// ---------------------------------------------------------------------------
test('W637R12-R2 fixed end-to-end — authorizationValue with a short unshaped Bearer is refused at verify/preview/direct restore with no previewDigest, no target, no echo, live source unchanged', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r12.r2.authorizationValue': JSON.stringify({ authorizationValue: SHORT_BEARER }) });
  });
  backup(fixture);
  assertRefusedEndToEnd(fixture, {
    label: 'W639-R2', valueText: SHORT_BEARER, path: '$.authorizationValue',
  });
});

// ---------------------------------------------------------------------------
// TEST 5 — W637-F1 still fixed: token-shaped JSON object key.
// ---------------------------------------------------------------------------
test('W637R12-F1 still fixed — token-shaped JSON object keys are flagged at the fixed redacted path, never echoed, and refused end to end', (t) => {
  const cases = [
    [JSON.stringify({ [GITHUB_TOKEN]: 'placeholder-only' }), 'github-token', '$[<redacted-key>]'],
    [JSON.stringify({ nested: { [OPENAI_API_KEY]: 'ok' } }), 'openai-api-key', '$.nested[<redacted-key>]'],
    [JSON.stringify([{ [SLACK_TOKEN]: 'ok' }]), 'slack-token', '$[0][<redacted-key>]'],
    [`{"ghp\\u005f${GITHUB_TOKEN.slice(4)}":"placeholder-only"}`, 'github-token', '$[<redacted-key>]'],
  ];
  for (const [doc, kind, path] of cases) {
    const scan = scanSingleText(doc);
    assert.equal(scan.ok, false);
    assert.ok(scan.findings.some((finding) => finding.kind === kind && finding.path === path));
    assert.equal(JSON.stringify(scan).includes(GITHUB_TOKEN), false, 'the token-shaped key is never echoed');
  }
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r12.f1.token_key': JSON.stringify({ [GITHUB_TOKEN]: 'placeholder-only' }) });
  });
  backup(fixture);
  assertRefusedEndToEnd(fixture, {
    label: 'W637-F1', valueText: GITHUB_TOKEN, path: '$[<redacted-key>]',
  });
});

// ---------------------------------------------------------------------------
// TEST 6 — W637-F2 still fixed: duplicate JSON keys are all walked.
// ---------------------------------------------------------------------------
test('W637R12-F2 still fixed — duplicate JSON keys both orders, shadowed shapes, nested JSON-in-string duplicates and escaped aliases are walked; placeholder-only duplicates clean', () => {
  const flagged = [
    [`{"api_key":"${OPAQUE}","api_key":"changeme"}`, '$.api_key'],
    [`{"api_key":"changeme","api_key":"${OPAQUE}"}`, '$.api_key'],
    [`{"note":"${GITHUB_TOKEN}","note":"ordinary"}`, '$.note'],
    [`{"wrap":{"api_key":"${OPAQUE_2}","api_key":"changeme"}}`, '$.wrap.api_key'],
    [`{"api_key":"${OPAQUE_3}","api\\u005fkey":"changeme"}`, '$.api_key'],
    [`{"api_key":{"inner":"${OPAQUE_4}"},"api_key":"changeme"}`, '$.api_key.inner'],
  ];
  for (const [doc, path] of flagged) {
    const scan = scanSingleText(doc);
    assert.equal(scan.ok, false, `duplicate keys must not hide a credential: ${doc.slice(0, 60)}`);
    assert.ok(scan.findings.some((finding) => finding.path === path), `expected a finding at ${path}`);
    assert.equal(JSON.stringify(scan).includes(OPAQUE), false);
  }
  const nestedDup = scanSingleText(JSON.stringify({ payload: `{"password":"${OPAQUE_5}","password":"changeme"}` }));
  assert.equal(nestedDup.ok, false);
  assert.ok(nestedDup.findings.some((finding) => finding.path === '$.payload.password'));
  assert.equal(scanSingleText('{"api_key":"changeme","api_key":"placeholder"}').ok, true);
  const regular = scanSingleText(JSON.stringify({ arr: [{ name: 'ok' }, { api_key: OPAQUE_6 }], tail: 'normal' }));
  assert.ok(regular.findings.some((finding) => finding.path === '$.arr[1].api_key'));
});

// ---------------------------------------------------------------------------
// TEST 7 — W637-F3 still fixed: JSON string scalars and depth boundary.
// ---------------------------------------------------------------------------
test('W637R12-F3 still fixed — single/double/triple JSON string scalars recurse, encoded+object depth 32/33 boundary and raw depth cap hold, deep raw JSON fails closed', () => {
  const single = scanSingleText(JSON.stringify('{"password":"' + OPAQUE + '"}'));
  assert.ok(single.ok === false && single.findings.some((finding) => finding.path === '$.password'));
  const double = scanSingleText(JSON.stringify(JSON.stringify({ password: OPAQUE_2 })));
  assert.ok(double.ok === false && double.findings.some((finding) => finding.path === '$.password'));
  const triple = scanSingleText(JSON.stringify(JSON.stringify(JSON.stringify({ password: OPAQUE_3 }))));
  assert.ok(triple.ok === false && triple.findings.some((finding) => finding.path === '$.password'));
  const inArray = scanSingleText(JSON.stringify([JSON.stringify('{"token":"' + OPAQUE_4 + '"}')]));
  assert.ok(inArray.ok === false && inArray.findings.some((finding) => finding.path === '$[0].token'));

  assert.equal(scanSingleText(JSON.stringify('ordinary text about tokens but no credential')).ok, true);
  for (const doc of ['123', 'true', 'null', '"just text"']) assert.equal(scanSingleText(doc).ok, true);

  const atLimit = scanSingleText(wrapObjects(encodedJson({ password: OPAQUE_5 }, 10), 21));
  assert.equal(atLimit.ok, false, 'encoded nesting at the depth cap is still scanned');
  assert.ok(atLimit.findings.some((finding) => finding.path.endsWith('.password')));
  const overLimit = captureScan(wrapObjects(encodedJson({ password: OPAQUE_5 }, 10), 22));
  assert.equal(overLimit.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(overLimit.details.limit, 'maxJsonDepth');
  assert.equal(JSON.stringify(overLimit.details ?? {}).includes(OPAQUE_5), false);

  assert.equal(scanSingleText(nestedJson(LIMITS.maxJsonDepth, 'leaf')).ok, true);
  const rawOver = captureScan(nestedJson(LIMITS.maxJsonDepth + 1, 'leaf'));
  assert.equal(rawOver.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(rawOver.details.limit, 'maxJsonDepth');

  const deepError = captureScan('['.repeat(20000) + ']'.repeat(20000));
  assert.equal(deepError.scan, null);
  assert.equal(deepError.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
  assert.equal(deepError.details.limit, 'maxJsonDepth');

  // Valid JSON parser matrix keeps walking (whitespace, escapes, unicode, numbers).
  const rich = {
    s: 'quote" back\\ tab\t newline\n unicode é 😀',
    nums: [1, -0, 1.25e-7, 1e30, 0.0],
    flags: [true, false, null],
    empty: {},
    list: [],
    api_key: OPAQUE_7,
  };
  for (const text of [JSON.stringify(rich), JSON.stringify(rich, null, 2), '\uFEFF' + JSON.stringify(rich)]) {
    const scan = scanSingleText(text);
    assert.equal(scan.ok, false);
    assert.ok(scan.findings.some((finding) => finding.path === '$.api_key'));
  }
});

// ---------------------------------------------------------------------------
// TEST 8 — W637-F4/F6 still fixed: bare tokens, suffixes, counters clean.
// ---------------------------------------------------------------------------
test('W637R12-F4/F6 still fixed — bare tokens containers, qualified plurals and suffixed keys flag; counters/tokenPolicy/metadata stay clean', () => {
  const positives = [
    ['tokens array', { tokens: [OPAQUE] }, '$.tokens[0]'],
    ['tokens object', { tokens: { access: OPAQUE_2 } }, '$.tokens.access'],
    ['accessTokens', { accessTokens: [OPAQUE_3] }, '$.accessTokens[0]'],
    ['auth_tokens', { auth_tokens: [OPAQUE_4] }, '$.auth_tokens[0]'],
    ['apiKeys2', { apiKeys2: [OPAQUE_5] }, '$.apiKeys2[0]'],
    ['apiKey2', { apiKey2: OPAQUE_6 }, '$.apiKey2'],
    ['api_key_v2', { api_key_v2: OPAQUE_6 }, '$.api_key_v2'],
    ['API_KEY_V2', { API_KEY_V2: OPAQUE_6 }, '$.API_KEY_V2'],
    ['password1', { password1: OPAQUE_6 }, '$.password1'],
    ['clientSecret2', { clientSecret2: OPAQUE_6 }, '$.clientSecret2'],
    ['token2', { token2: OPAQUE_6 }, '$.token2'],
    ['refreshToken2', { refreshToken2: OPAQUE_6 }, '$.refreshToken2'],
    ['tokens_v2', { tokens_v2: [OPAQUE_7] }, '$.tokens_v2[0]'],
    ['password_hash_v2', { password_hash_v2: OPAQUE_7 }, '$.password_hash_v2'],
    ['accessKey_1', { accessKey_1: OPAQUE_7 }, '$.accessKey_1'],
  ];
  for (const [label, value, path] of positives) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, false, `${label} must be a strong secret key`);
    assert.ok(scan.findings.some((finding) => finding.path === path
      && finding.kind === 'json-secret-key-value'), `${label} expected at ${path}`);
    for (const secret of [OPAQUE, OPAQUE_2, OPAQUE_3, OPAQUE_4, OPAQUE_5, OPAQUE_6, OPAQUE_7]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, `${label} never echoes the value`);
    }
  }
  const clean = scanSingleText(JSON.stringify({
    maxTokens: 1200, promptTokens: 42, maxTokensLabel: 'unlimited', max_tokens: '2048',
    tokenCount: 3, token_count: '5', tokenType: 'bearer', tokenPolicy: OPAQUE,
    tokenPolicyVersion: 'v2', tokenBudget: 8192, tokens: 1200, tokenization: 'whitespace',
    accessTokenExpiresAt: '2030-01-01T00:00:00.000Z', secretExposure: 'prohibited',
    secretName: 'workspace-setting',
  }));
  assert.equal(clean.ok, true, `counters/tokenPolicy/metadata must stay clean: ${JSON.stringify(clean.findings)}`);
  assert.equal(clean.findingCount, 0);
});

// ---------------------------------------------------------------------------
// TEST 9 — W637-F5 still fixed: benign authorization/cookie policy clean.
// ---------------------------------------------------------------------------
test('W637R12-F5 still fixed — benign exact authorization/cookies policy values stay clean; Bearer/Basic scheme, opaque, session pair and shapes still flag', () => {
  for (const benign of BENIGN_CONTEXTUAL) {
    const scan = scanSingleText(JSON.stringify(benign));
    assert.equal(scan.ok, true, `${JSON.stringify(benign)} is policy metadata, not credential material`);
    assert.equal(scan.findingCount, 0);
  }
  const basic = 'Basic ' + Buffer.from('W637R12 synthetic user:password').toString('base64');
  const credentials = [
    ['Bearer scheme', { authorization: `Bearer ${BEARER_TOKEN}` }],
    ['Basic scheme', { authorization: basic }],
    ['opaque authorization', { authorization: OPAQUE_8 }],
    ['session cookie', { cookies: `sessionid=${OPAQUE_8}; Path=/; HttpOnly` }],
    ['cookie shape', { cookies: GITHUB_TOKEN }],
    ['JSON string token under authorization', { authorization: JSON.stringify({ token: OPAQUE_8 }) }],
    ['plural authorizations', { authorizations: [OPAQUE_8] }],
  ];
  for (const [label, value] of credentials) {
    const scan = scanSingleText(JSON.stringify(value));
    assert.equal(scan.ok, false, `${label} must still be flagged`);
    for (const secret of [BEARER_TOKEN, GITHUB_TOKEN, OPAQUE_8, basic]) {
      assert.equal(JSON.stringify(scan).includes(secret), false, `${label} never echoes the value`);
    }
  }
});

// ---------------------------------------------------------------------------
// TEST 10 — W637-F7 still fixed: wiring guard seam.
// ---------------------------------------------------------------------------
test('W637R12-F7 still fixed — missing, non-object, ok:false and truthy non-boolean credentialScan seam fail closed in preview and apply (409, no previewDigest, no target)', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w637r12.f7.missing_scan': JSON.stringify({ api_key: OPAQUE }) });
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
    assert.equal(preview.extra.previewDigest, undefined);
    assert.equal(preview.extra.credentialScan.ok, false);
    assert.equal(existsSync(fixture.targetDir), false, `${label}: no target`);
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
    const applied = captureThrow(() => coApply.apply(applyBody(fixture, issued)));
    assert.equal(applied.threw, true, `${label}: apply must fail closed`);
    assert.equal(applied.code, 'restore/credential-shaped-value');
    assert.equal(applied.status, 409);
    assert.equal(existsSync(fixture.targetDir), false, `${label}: refused apply creates no target`);
  }
});

// ---------------------------------------------------------------------------
// TEST 11 — original W581-F3 vector + negative controls + evidence chain.
// ---------------------------------------------------------------------------
test('W637R12 re-run — original W581-F3 vector is still refused with no echo and a clean retry; placeholder/normal controls restore verbatim with zero-finding sealed evidence and epoch-2 receipts', (t) => {
  // A. Negative controls restore unchanged with a zero-finding report.
  const clean = createFixture(t);
  mutateDb(clean.dbPath, (db) => {
    insertSettings(db, {
      'w637r12.negative.placeholders': PLACEHOLDER_JSON,
      'w637r12.negative.normal': NORMAL_JSON,
    });
    db.prepare('UPDATE audit_events SET payload_json = ? WHERE id = ?')
      .run(JSON.stringify({ note: NORMAL_DESCRIPTION, items: [1, 2, 3], flag: true }), 'a_w637r12_normal');
  });
  const cleanBefore = logicalDbFingerprint(clean.dbPath);
  backup(clean);
  assert.equal(verifyFullDatabaseBackup({ archivePath: clean.archivePath, passphrase: PASSPHRASE }).credentialScan.ok, true);
  const cleanRestored = restore(clean);
  assert.equal(cleanRestored.ok, true);
  const valueScan = cleanRestored.hardening.credentialScan.valueScan;
  assert.equal(valueScan.schema, ISOLATED_RESTORE_CREDENTIAL_VALUE_SCAN_SCHEMA);
  assert.equal(valueScan.ok, true);
  assert.equal(valueScan.findingCount, 0);
  assert.equal(valueScan.complete, true);
  assert.ok(valueScan.scanned.textValues > 0);
  assert.ok(valueScan.scanned.jsonDocuments >= 2);
  assert.deepEqual(valueScan.limits, { ...LIMITS });
  assert.match(valueScan.heuristic, /content-aware value scan/);
  assert.equal(cleanRestored.hardening.totals.credentialValuesFound, 0);
  const targetDb = new DatabaseSync(join(clean.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w637r12.negative.placeholders').value_json,
      PLACEHOLDER_JSON);
    assert.equal(targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w637r12.negative.normal').value_json,
      NORMAL_JSON);
    assert.equal(targetDb.prepare('SELECT description FROM projects WHERE id = ?').get('p_w637r12').description, NORMAL_DESCRIPTION);
  } finally { targetDb.close(); }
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
    insertSettings(db, { 'w637r12.original.vector': JSON.stringify({ api_key: OPAQUE_2 }) });
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637r12');
  });
  const blockedBefore = logicalDbFingerprint(blocked.dbPath);
  backup(blocked);
  const verified = verifyFullDatabaseBackup({ archivePath: blocked.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, false);
  assert.equal(verified.credentialScan.findingCount, 2);
  assert.equal(JSON.stringify(verified).includes(GITHUB_TOKEN), false);
  assert.equal(JSON.stringify(verified).includes(OPAQUE_2), false);
  for (const finding of verified.credentialScan.findings) {
    assert.deepEqual(Object.keys(finding).sort(), ['column', 'kind', 'matchLength', 'path', 'rowRef', 'table']);
  }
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
  assert.equal(direct.message.includes(GITHUB_TOKEN), false);
  assert.equal(direct.message.includes(OPAQUE_2), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(OPAQUE_2), false);
  assert.equal(direct.details.credentialScan.ok, false);
  assert.equal(direct.details.credentialScan.findingCount, 2);
  assert.equal(existsSync(blocked.targetDir), false);
  assert.equal(logicalDbFingerprint(blocked.dbPath), blockedBefore);

  // C. Clean retry.
  mutateDb(blocked.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(NORMAL_DESCRIPTION, 'p_w637r12');
    db.prepare('DELETE FROM workforce_settings WHERE key = ?').run('w637r12.original.vector');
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
  for (const [label, raw] of [['report', reportRaw], ['receipts', receiptRaw], ['manifest', JSON.stringify(report.runtimeManifest)]]) {
    assert.equal(raw.includes(GITHUB_TOKEN), false, `${label} must not contain the old token`);
    assert.equal(raw.includes(OPAQUE_2), false, `${label} must not contain the old JSON secret`);
  }
  assert.equal(report.hardening.credentialScan.valueScan.ok, true);
  assert.equal(report.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(report.runtimeManifest.restoredState.credentialScan.ok, true);
  assert.equal(verifyRestoreAuditChain({ targetDir: blocked.targetDir }).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: blocked.targetDir, passphrase: PASSPHRASE }).ok, true);
  assert.equal(logicalDbFingerprint(blocked.dbPath), afterCleanup);
});

// ---------------------------------------------------------------------------
// TEST 12 — fixed caps at exact boundary and fail closed one past it.
// ---------------------------------------------------------------------------
test('W637R12 caps — maxTables/maxColumnsPerTable/maxRowsPerTable/maxFieldChars/maxTotalChars hold exactly at the boundary and fail closed one past it', () => {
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
    assert.equal(scanRestoreCredentialValues(dbAt).scanned.columns, LIMITS.maxColumnsPerTable);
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
    assert.equal(scanRestoreCredentialValues(db).scanned.rows, LIMITS.maxRowsPerTable);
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
    assert.equal(scanRestoreCredentialValues(db).scanned.chars, LIMITS.maxFieldChars);
    db.prepare('UPDATE t SET v = ?').run('a'.repeat(LIMITS.maxFieldChars + 1));
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxFieldChars');
    assert.equal(over.message.includes('a'.repeat(100)), false);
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
    assert.equal(scanRestoreCredentialValues(db).scanned.chars, LIMITS.maxTotalChars);
    insert.run(LIMITS.maxTotalChars / LIMITS.maxFieldChars, one);
    const over = captureScanDb(db);
    assert.equal(over.code, E.CREDENTIAL_VALUE_SCAN_LIMIT_EXCEEDED);
    assert.equal(over.details.limit, 'maxTotalChars');
    db.close();
  }
});

// ---------------------------------------------------------------------------
// TEST 13 — findings cap / truncation honesty.
// ---------------------------------------------------------------------------
test('W637R12 findings cap — storage truncates at 100 while findingCount keeps counting (105 findings)', () => {
  const db = memoryDb();
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    const obj = {};
    for (let index = 0; index < LIMITS.maxFindings + 5; index += 1) obj[`k${index}`] = { api_key: `W637R12TruncationValue${index}` };
    db.prepare('INSERT INTO t(v) VALUES (?)').run(JSON.stringify(obj));
    const scan = scanRestoreCredentialValues(db);
    assert.equal(scan.ok, false);
    assert.equal(scan.complete, true);
    assert.equal(scan.findingCount, LIMITS.maxFindings + 5);
    assert.equal(scan.findings.length, LIMITS.maxFindings);
    assert.equal(scan.findingsTruncated, true);
  } finally { db.close(); }
});

// ---------------------------------------------------------------------------
// TEST 14 — post-migration in-transaction scan + rollback path.
// ---------------------------------------------------------------------------
test('W637R12 rollback — a clean archive gaining a credential during migration is refused in-transaction; target removed and clean retry succeeds', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  assert.equal(verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE }).credentialScan.ok, true);
  const migrationsWithInjectedCredential = (db) => {
    const applied = migrate(db);
    db.prepare('INSERT INTO workforce_settings(key,value_json,updated_at) VALUES (?,?,?)')
      .run('w637r12.migration.injected', JSON.stringify({ api_key: OPAQUE_3 }), AT);
    return applied;
  };
  const refused = captureThrow(() => restore(fixture, { migrations: migrationsWithInjectedCredential }));
  assert.equal(refused.threw, true);
  assert.equal(refused.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(refused.message, /\$\.api_key/);
  assert.equal(refused.message.includes(OPAQUE_3), false);
  assert.equal(JSON.stringify(refused.details ?? {}).includes(OPAQUE_3), false);
  assert.equal(existsSync(fixture.targetDir), false);
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore);
  const clean = restore(fixture);
  assert.equal(clean.ok, true);
  assert.equal(clean.hardening.credentialScan.valueScan.ok, true);
  assert.equal(clean.hardening.credentialScan.valueScan.findingCount, 0);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
});

// ---------------------------------------------------------------------------
// TEST 15 — apply re-verify with a swapped archive after a clean preview.
// ---------------------------------------------------------------------------
test('W637R12 apply re-verify — a clean previewDigest cannot apply a credential archive swapped in at the same path (409, no target)', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  const cleanArchivePath = fixture.archivePath;
  const cleanBytes = readFileSync(cleanArchivePath);
  const co = coordinatorFor(fixture);
  const cleanPreview = co.preview(previewBody(fixture));
  assert.equal(cleanPreview.ok, true);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637r12');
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
  assert.equal(existsSync(fixture.targetDir), false);
});

// ---------------------------------------------------------------------------
// TEST 16 — ordering: archive scan precedes target preflight/creation.
// ---------------------------------------------------------------------------
test('W637R12 ordering — archive credential scan precedes target preflight: pre-existing target untouched, no new entries in a fresh parent', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('UPDATE projects SET description = ? WHERE id = ?').run(`${NORMAL_DESCRIPTION} ${GITHUB_TOKEN}`, 'p_w637r12');
  });
  backup(fixture);
  mkdirSync(fixture.targetDir, { mode: 0o700 });
  writeFileSync(join(fixture.targetDir, 'sentinel.txt'), 'pre-existing target must survive\n');
  const preexisting = captureThrow(() => restore(fixture));
  assert.equal(preexisting.threw, true);
  assert.equal(preexisting.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.notEqual(preexisting.code, E.TARGET_EXISTS);
  assert.equal(readFileSync(join(fixture.targetDir, 'sentinel.txt'), 'utf8'), 'pre-existing target must survive\n');
  assert.deepEqual(readdirSync(fixture.targetDir), ['sentinel.txt']);
  rmSync(fixture.targetDir, { recursive: true, force: true });
  const entriesBefore = readdirSync(fixture.root).sort();
  const fresh = captureThrow(() => restore(fixture));
  assert.equal(fresh.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.equal(existsSync(fixture.targetDir), false);
  assert.deepEqual(readdirSync(fixture.root).sort(), entriesBefore);
});

// ---------------------------------------------------------------------------
// TEST 17 — manifest verifier re-scan.
// ---------------------------------------------------------------------------
test('W637R12 manifest verifier — a re-sealed manifest with a wrong credentialScan scanned count, and one missing credentialScan, are both rejected as tampered', (t) => {
  const fixture = createFixture(t);
  backup(fixture);
  assert.equal(restore(fixture).ok, true);
  assert.equal(verifyRestoreRuntimeManifest({ targetDir: fixture.targetDir, passphrase: PASSPHRASE }).ok, true);
  resealReport(fixture.targetDir, (report) => {
    report.runtimeManifest.restoredState.credentialScan.scanned.textValues += 1;
  });
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);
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
// TEST 18 — exclusions/allow-list and malformed-JSON residual re-run.
// ---------------------------------------------------------------------------
test('W637R12 residual controls — excluded-table token emptied by backup policy, allow-listed column skipped, malformed JSON shape scan and unprefixed residual unchanged', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    db.prepare('INSERT INTO sessions(id, user_id, expires_at, device_info) VALUES (?,?,?,?)')
      .run('s_w637r12_excluded', 'u_w637r12', '2030-01-01T00:00:00.000Z', `device ${GITHUB_TOKEN}`);
  });
  const sourceDb = new DatabaseSync(fixture.dbPath, { readOnly: true });
  try {
    assert.equal(scanRestoreCredentialValues(sourceDb).ok, true, 'excluded table rows are outside the value scan');
  } finally { sourceDb.close(); }
  backup(fixture);
  assert.equal(verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE }).credentialScan.ok, true);
  assert.equal(restore(fixture).ok, true);
  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    assert.equal(targetDb.prepare('SELECT COUNT(*) AS c FROM sessions').get().c, 0);
  } finally { targetDb.close(); }

  const db = memoryDb();
  try {
    db.exec('CREATE TABLE task_leases(id INTEGER PRIMARY KEY, fencing_token TEXT)');
    db.prepare('INSERT INTO task_leases(id, fencing_token) VALUES (?, ?)').run(1, GITHUB_TOKEN);
    const allowed = scanRestoreCredentialValues(db);
    assert.equal(allowed.ok, true, 'task_leases.fencing_token is a documented non-credential evidence column');
    assert.equal(allowed.scanned.columns, 1);
  } finally { db.close(); }

  const malformedShape = captureScan(`{"api_key": "${GITHUB_TOKEN}"`);
  assert.equal(malformedShape.scan.ok, false);
  assert.ok(malformedShape.scan.findings.some((finding) => finding.kind === 'github-token' && finding.path === null));
  const malformedUnprefixed = captureScan(`{"api_key":"${OPAQUE_4}"`);
  assert.equal(malformedUnprefixed.scan.ok, true);
  assert.equal(malformedUnprefixed.scan.findingCount, 0);
});

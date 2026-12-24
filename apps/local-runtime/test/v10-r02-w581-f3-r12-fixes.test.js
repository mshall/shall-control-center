// V10 R02 / W581-F3 — focused regression coverage for the two Low regressions
// found by the w637 re-validation of the w639 fixes:
//
//   W639-R1  a contextual authorization/cookie child key inside a strong secret
//            container must not downgrade inherited 'strong' classification;
//   W639-R2  the suffix-qualified authorization/cookie(s) family
//            (authorizationValue, cookieValue, cookiesJson, authorizationHash,
//            cookieData, cookiesString, authorizationPem, cookiesHash, ...)
//            must stay classified: non-placeholder opaque values flag.
//
// Exact authorization/cookie(s) keys keep the w639 contextual predicate so
// benign policy values (required, sameSite=lax, ...) remain clean.
//
// Targeted and keychain-free: temporary synthetic SQLite DBs and synthetic
// archives only. No Keychain/SecureStore, no real credential/account/device,
// no network, no deployment or spend, no full test suite. Matched values are
// never echoed by the scan, verify result, preview result or service error.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ISOLATED_RESTORE_ERROR_CODES as E,
  createFullDatabaseBackup,
  restoreFullDatabaseBackup,
  scanRestoreCredentialValues,
  verifyFullDatabaseBackup,
} from '../src/isolatedRestoreService.js';
import { createV7RestoreCoordinator } from '../src/v7RestoreWiring.js';

const PASSPHRASE = 'synthetic-only-w641-r12-passphrase';
const AT = '2026-12-23T12:00:00.000Z';
const BACKUP_ISO = '2026-12-23T13:00:00.000Z';
const RESTORE_ISO = '2026-12-23T14:00:00.000Z';
const NOW = Date.parse('2026-12-23T15:00:00.000Z');

// Synthetic values only. The short opaque value is the exact reported
// reproduction; the short Bearer and the session pair stay under the shape /
// long-opaque thresholds so they exercise the JSON key classifier alone.
const SHORT_OPAQUE = 'hunter2-prod';
const SHORT_BEARER = 'Bearer shortbearer12345';
const SESSION_PAIR = 'sessionid=abcdefghijkl';

const CONTEXTUAL_NOUNS = ['authorization', 'authorizations', 'cookie', 'cookies'];
const VALUE_SUFFIXES = ['value', 'values', 'text', 'string', 'data', 'hash', 'hashes', 'digest', 'pem', 'raw', 'json'];

function camelCase(prefix, suffix) {
  return `${prefix}${suffix[0].toUpperCase()}${suffix.slice(1)}`;
}

// ---------------------------------------------------------------------------
// Fixture helpers (fresh copies, nothing imported from another test file).
// ---------------------------------------------------------------------------
function seedBasics(db) {
  db.exec('BEGIN');
  try {
    const insert = (sql, ...params) => db.prepare(sql).run(...params);
    insert('INSERT INTO tenants(id,slug,name) VALUES (?,?,?)', 't_w641', 'w641-r12', 'W641 R12 Tenant');
    insert('INSERT INTO organizations(id,tenant_id,name) VALUES (?,?,?)', 'o_w641', 't_w641', 'W641 R12 Org');
    insert('INSERT INTO workspaces(id,org_id,name) VALUES (?,?,?)', 'w_w641', 'o_w641', 'W641 R12 Workspace');
    insert('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)',
      'u_w641', 't_w641', 'owner@w641.invalid', 'W641 R12 Owner', 'org_owner', 'active');
    insert('INSERT INTO projects(id,workspace_id,name,kind,status,description) VALUES (?,?,?,?,?,?)',
      'p_w641', 'w_w641', 'W641 R12 normal project', 'existing', 'active', 'Ordinary synthetic project description.');
    insert('INSERT INTO audit_events(id,ts,tenant_id,user_id,action,payload_json) VALUES (?,?,?,?,?,?)',
      'a_w641_normal', AT, 't_w641', 'u_w641', 'w641.r12.audit.normal', JSON.stringify({ n: 1 }));
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function createFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w641-r12-'));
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
  writeFileSync(join(live, 'brand.json'), '{"name":"W641 R12 fixture"}\n');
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

function scanSingleText(text) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, v TEXT)');
    db.prepare('INSERT INTO t(v) VALUES (?)').run(text);
    return scanRestoreCredentialValues(db);
  } finally {
    db.close();
  }
}

const BENIGN_POLICY_DOCS = [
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
// TEST 1 — W639-R1 FIXED: strong inherited kind dominates a contextual
//          authorization/cookie child key at every walker depth; bare
//          contextual policy keys stay clean.
// ---------------------------------------------------------------------------
test('W639-R1 fixed — a strong container dominates contextual authorization/cookie child keys through objects, arrays and neutral keys; placeholders and bare policy values stay clean', () => {
  const flagged = [
    [{ credentials: { authorization: SHORT_OPAQUE } }, '$.credentials.authorization'],
    [{ credentials: { cookies: 'sameSite=lax' } }, '$.credentials.cookies'],
    [{ password: { cookie: 's3cr3t' } }, '$.password.cookie'],
    [{ secret: { authorization: [SHORT_OPAQUE] } }, '$.secret.authorization[0]'],
    [{ credentials: { authorization: { value: SHORT_OPAQUE } } }, '$.credentials.authorization.value'],
    [{ credentials: { headers: { cookie: 's3cr3t' } } }, '$.credentials.headers.cookie'],
    [{ apiKey: { authorizationValue: SHORT_OPAQUE } }, '$.apiKey.authorizationValue'],
    [{ credentials: { cookie: { hash: SHORT_OPAQUE } } }, '$.credentials.cookie.hash'],
  ];
  for (const [doc, path] of flagged) {
    const scan = scanSingleText(JSON.stringify(doc));
    assert.equal(scan.ok, false, `W639-R1: strong container child must be flagged: ${path}`);
    assert.ok(scan.findings.some((finding) => finding.path === path && finding.kind === 'json-secret-key-value'),
      `expected json-secret-key-value at ${path}, got ${JSON.stringify(scan.findings.map((finding) => finding.path))}`);
    assert.equal(JSON.stringify(scan).includes(SHORT_OPAQUE), false, 'the credential value is never echoed');
    assert.equal(JSON.stringify(scan).includes('s3cr3t'), false, 'the credential value is never echoed');
  }

  // Placeholders in a strong container remain clean (strong != every string).
  for (const doc of [
    { credentials: { authorization: 'changeme' } },
    { credentials: { cookies: '{{ cookies }}' } },
    { password: { cookie: 'env:COOKIE' } },
    { credentials: { authorization: '***' } },
    { credentials: { cookies: '<cookie-value>' } },
  ]) {
    const scan = scanSingleText(JSON.stringify(doc));
    assert.equal(scan.ok, true, `placeholder stays clean: ${JSON.stringify(doc)}`);
    assert.equal(scan.findingCount, 0);
  }

  // Direction check: bare exact authorization/cookie keys keep the w639
  // contextual predicate — benign policy values stay clean.
  for (const doc of BENIGN_POLICY_DOCS) {
    const scan = scanSingleText(JSON.stringify(doc));
    assert.equal(scan.ok, true, `bare contextual policy value stays clean: ${JSON.stringify(doc)}`);
    assert.equal(scan.findingCount, 0);
  }

  // Direction check: credential-looking values under bare contextual keys
  // are still flagged, and a strong key alone still flags.
  assert.equal(scanSingleText(JSON.stringify({ authorization: SHORT_BEARER })).ok, false,
    'bare authorization with a short Bearer value is a contextual finding');
  assert.equal(scanSingleText(JSON.stringify({ cookies: SESSION_PAIR })).ok, false,
    'bare cookies with a session pair is a contextual finding');
  assert.equal(scanSingleText(JSON.stringify({ credentials: { password: SHORT_OPAQUE } })).ok, false,
    'credentials.password is still strong');
});

// ---------------------------------------------------------------------------
// TEST 2 — W639-R2 FIXED: the full authorization/cookie(s) x value/hash/json/
//          data/string/pem suffix matrix is strong again (camelCase, snake_case,
//          UPPER_SNAKE, version suffix, stacked suffix), exact policy keys stay
//          clean, and no more than the suffix family is matched.
// ---------------------------------------------------------------------------
test('W639-R2 fixed — the authorization/cookie(s) x value/hash/json/data/string/pem suffix matrix is strong again (opaque, short Bearer, session pair); exact policy keys stay clean', () => {
  const camelDoc = {};
  const snakeDoc = {};
  const camelPaths = [];
  const snakePaths = [];
  for (const noun of CONTEXTUAL_NOUNS) {
    for (const suffix of VALUE_SUFFIXES) {
      const key = camelCase(noun, suffix);
      camelDoc[key] = SHORT_OPAQUE;
      camelPaths.push(`$.${key}`);
      const snake = `${noun}_${suffix}`;
      snakeDoc[snake] = SHORT_OPAQUE;
      snakePaths.push(`$.${snake}`);
    }
  }
  for (const key of [
    'AUTHORIZATION_VALUE', 'AUTHORIZATION_HASH', 'AUTHORIZATION_JSON', 'AUTHORIZATION_DATA',
    'AUTHORIZATION_STRING', 'AUTHORIZATION_PEM', 'COOKIE_VALUE', 'COOKIES_JSON',
    'authorizationValue2', 'cookiesValue_v2', 'authorizationValueHash', 'cookieDataPem', 'cookiesHashJson',
  ]) {
    snakeDoc[key] = SHORT_OPAQUE;
    snakePaths.push(`$.${key}`);
  }
  for (const [label, doc, expectedPaths] of [
    ['camelCase', camelDoc, camelPaths],
    ['snake_case/UPPER_SNAKE/version-suffix/stacked-suffix', snakeDoc, snakePaths],
  ]) {
    const matrixScan = scanSingleText(JSON.stringify(doc));
    assert.equal(matrixScan.ok, false, `W639-R2: ${label} suffix matrix must be flagged`);
    assert.equal(matrixScan.findingCount, expectedPaths.length,
      `${label}: each suffix variant is one finding (expected ${expectedPaths.length})`);
    const seenPaths = new Set(matrixScan.findings.map((finding) => finding.path));
    for (const path of expectedPaths) {
      assert.equal(seenPaths.has(path), true, `missing suffix-family finding at ${path}`);
    }
    for (const finding of matrixScan.findings) {
      assert.equal(finding.kind, 'json-secret-key-value');
      assert.deepEqual(Object.keys(finding).sort(),
        ['column', 'kind', 'matchLength', 'path', 'rowRef', 'table'].sort(),
        'findings carry only the location/path/kind/matchLength, never the matched value');
    }
    assert.equal(JSON.stringify(matrixScan).includes(SHORT_OPAQUE), false,
      `${label}: the matrix result never echoes the value`);
  }

  // Non-placeholder opaque / short Bearer / session pair under the reported
  // W639-R2 keys are all findings again.
  for (const key of ['authorizationValue', 'cookieValue', 'cookiesJson', 'authorizationHash',
    'cookieData', 'cookiesString', 'authorizationPem', 'cookiesHash']) {
    const scan = scanSingleText(JSON.stringify({ [key]: SHORT_OPAQUE }));
    assert.equal(scan.ok, false, `W639-R2: ${key} with opaque value is flagged`);
    assert.equal(scan.findingCount, 1);
    assert.equal(scan.findings[0].path, `$.${key}`);
  }
  const bearer = scanSingleText(JSON.stringify({ authorizationValue: SHORT_BEARER }));
  assert.equal(bearer.ok, false, 'W639-R2: authorizationValue with a short Bearer value is flagged');
  assert.equal(bearer.findingCount, 1);
  assert.equal(JSON.stringify(bearer).includes(SHORT_BEARER), false, 'the short Bearer value is never echoed');
  const sessionPair = scanSingleText(JSON.stringify({ cookieValue: SESSION_PAIR }));
  assert.equal(sessionPair.ok, false, 'W639-R2: cookieValue with a session pair is flagged');
  assert.equal(sessionPair.findingCount, 1);
  const cookiesJsonBearer = scanSingleText(JSON.stringify({ cookiesJson: SHORT_BEARER }));
  assert.equal(cookiesJsonBearer.ok, false, 'W639-R2: cookiesJson with a short Bearer value is flagged');
  assert.equal(cookiesJsonBearer.findingCount, 1);

  // placeholders under the suffix family stay clean
  for (const key of ['authorizationValue', 'cookieValue', 'cookiesJson']) {
    for (const placeholder of ['changeme', '{{ token }}', '<cookie>', 'env:AUTH_VALUE', '***', 'redacted']) {
      const scan = scanSingleText(JSON.stringify({ [key]: placeholder }));
      assert.equal(scan.ok, true, `placeholder under ${key} stays clean: ${placeholder}`);
      assert.equal(scan.findingCount, 0);
    }
  }

  // Direction check: exact authorization/cookie(s) policy keys stay benign.
  for (const doc of BENIGN_POLICY_DOCS) {
    const scan = scanSingleText(JSON.stringify(doc));
    assert.equal(scan.ok, true, `exact authorization/cookies policy value stays clean: ${JSON.stringify(doc)}`);
    assert.equal(scan.findingCount, 0);
  }
  // Direction check: exact contextual keys still flag credential-looking values.
  assert.equal(scanSingleText(JSON.stringify({ authorization: SHORT_BEARER })).ok, false);
  assert.equal(scanSingleText(JSON.stringify({ cookies: SESSION_PAIR })).ok, false);

  // No over-broad matching: keys that mention authorization/cookie but carry
  // no value/hash/json/data/string/pem suffix (and no strong noun) stay clean.
  for (const doc of [
    { authorizationPolicy: 'required' }, { authorizationHeader: 'required' },
    { authorizationMode: 'optional' }, { cookieConsent: 'granted' },
    { cookieEnabled: true }, { cookiesCount: 0 }, { authorizationRequired: true },
    { cookiePolicy: 'sameSite=lax' },
  ]) {
    const scan = scanSingleText(JSON.stringify(doc));
    assert.equal(scan.ok, true, `non-suffix lookalike key stays clean: ${JSON.stringify(doc)}`);
    assert.equal(scan.findingCount, 0);
  }
});

// ---------------------------------------------------------------------------
// TEST 3 — W639-R1 FIXED end-to-end: verify / preview / direct restore refuse
//          credentials.authorization short opaque value; no target, no echo,
//          live source unchanged.
// ---------------------------------------------------------------------------
test('W639-R1 fixed end-to-end — credentials.authorization short opaque value is refused at verify, preview and direct restore; no target, no echo, live unchanged', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w641.r12.r1': JSON.stringify({ credentials: { authorization: SHORT_OPAQUE } }) });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);

  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true, 'archive authenticity still verifies');
  assert.equal(verified.credentialScan.ok, false, 'W639-R1: archive scan refuses the short opaque credential');
  assert.ok(verified.credentialScan.findingCount >= 1);
  assert.ok(verified.credentialScan.findings.some((finding) => finding.path === '$.credentials.authorization'),
    'finding path is the strong-container child');
  assert.equal(JSON.stringify(verified).includes(SHORT_OPAQUE), false, 'verify result never echoes the credential');

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra ?? {}, 'previewDigest'), false,
    'no previewDigest is issued');
  assert.equal(JSON.stringify(preview).includes(SHORT_OPAQUE), false, 'preview result never echoes the credential');
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true, 'W639-R1: direct restore is refused');
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(direct.message, /workforce_settings\.value_json/);
  assert.equal(direct.message.includes(SHORT_OPAQUE), false, 'service error never echoes the credential');
  assert.equal(JSON.stringify(direct.details ?? {}).includes(SHORT_OPAQUE), false,
    'service error details never echo the credential');
  assert.equal(existsSync(fixture.targetDir), false, 'no target DB is published');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');
});

// ---------------------------------------------------------------------------
// TEST 4 — W639-R2 FIXED end-to-end: suffix-qualified authorization/cookie
//          keys with a short Bearer value and a session cookie pair are refused;
//          no target, no echo, live source unchanged.
// ---------------------------------------------------------------------------
test('W639-R2 fixed end-to-end — suffix-qualified authorization/cookie keys with a short Bearer value or session pair are refused at verify, preview and direct restore', (t) => {
  const fixture = createFixture(t);
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, {
      'w641.r12.r2.a': JSON.stringify({ authorizationValue: SHORT_BEARER }),
      'w641.r12.r2.b': JSON.stringify({ cookiesJson: SESSION_PAIR }),
    });
  });
  const liveBefore = logicalDbFingerprint(fixture.dbPath);
  backup(fixture);

  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, false, 'W639-R2: archive scan refuses both suffix-family values');
  assert.equal(verified.credentialScan.findingCount, 2);
  const paths = verified.credentialScan.findings.map((finding) => finding.path).sort();
  assert.deepEqual(paths, ['$.authorizationValue', '$.cookiesJson']);
  assert.equal(JSON.stringify(verified).includes(SHORT_BEARER), false, 'verify result never echoes the Bearer value');
  assert.equal(JSON.stringify(verified).includes(SESSION_PAIR), false, 'verify result never echoes the session pair');

  const co = coordinatorFor(fixture);
  const preview = captureThrow(() => co.preview(previewBody(fixture)));
  assert.equal(preview.threw, true);
  assert.equal(preview.code, 'restore/credential-shaped-value');
  assert.equal(preview.status, 409);
  assert.equal(Object.prototype.hasOwnProperty.call(preview.extra ?? {}, 'previewDigest'), false,
    'no previewDigest is issued');
  assert.equal(JSON.stringify(preview).includes(SHORT_BEARER), false, 'preview result never echoes the Bearer value');
  assert.equal(JSON.stringify(preview).includes(SESSION_PAIR), false, 'preview result never echoes the session pair');
  assert.equal(existsSync(fixture.targetDir), false, 'refused preview creates no target');

  const direct = captureThrow(() => restore(fixture));
  assert.equal(direct.threw, true, 'W639-R2: direct restore is refused');
  assert.equal(direct.code, E.CREDENTIAL_VALUE_DETECTED);
  assert.match(direct.message, /workforce_settings\.value_json/);
  assert.equal(direct.message.includes(SHORT_BEARER), false, 'service error never echoes the Bearer value');
  assert.equal(direct.message.includes(SESSION_PAIR), false, 'service error never echoes the session pair');
  assert.equal(JSON.stringify(direct.details ?? {}).includes(SHORT_BEARER), false);
  assert.equal(JSON.stringify(direct.details ?? {}).includes(SESSION_PAIR), false);
  assert.equal(existsSync(fixture.targetDir), false, 'no target DB is published');
  assert.equal(logicalDbFingerprint(fixture.dbPath), liveBefore, 'live source unchanged');
});

// ---------------------------------------------------------------------------
// TEST 5 — both directions end-to-end: benign exact authorization/cookies
//          policy values still verify clean and restore verbatim.
// ---------------------------------------------------------------------------
test('both directions — benign exact authorization/cookies policy values verify clean (zero findings) and restore verbatim', (t) => {
  const fixture = createFixture(t);
  const policyDoc = JSON.stringify({
    headers: { authorization: 'required', cookies: 'sameSite=lax' },
    cookie: 'sameSite=lax',
    cookies: 'secure; httponly; sameSite=strict',
    authorization: { scheme: 'bearer', required: false },
  });
  mutateDb(fixture.dbPath, (db) => {
    insertSettings(db, { 'w641.r12.policy': policyDoc });
  });
  backup(fixture);

  const verified = verifyFullDatabaseBackup({ archivePath: fixture.archivePath, passphrase: PASSPHRASE });
  assert.equal(verified.ok, true);
  assert.equal(verified.credentialScan.ok, true, 'benign authorization/cookies policy is not a finding');
  assert.equal(verified.credentialScan.findingCount, 0);
  assert.ok(verified.credentialScan.scanned.textValues > 0, 'the policy document was actually scanned');

  const restored = restore(fixture);
  assert.equal(restored.ok, true, 'clean archive restores');
  const targetDb = new DatabaseSync(join(fixture.targetDir, 'shall-control-center.db'), { readOnly: true });
  try {
    const row = targetDb.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get('w641.r12.policy');
    assert.equal(row.value_json, policyDoc, 'the benign policy value is restored verbatim');
  } finally {
    targetDb.close();
  }
});

// ---------------------------------------------------------------------------
// TEST 6 — caps preserved: the suffix-family findings still honour the fixed
//          maxFindings storage cap while findingCount counts every finding.
// ---------------------------------------------------------------------------
test('W639-R2 cap preserved — suffix-family findings truncate at 100 stored while findingCount counts all 105', () => {
  const doc = {};
  for (let index = 0; index < 105; index += 1) doc[`authorizationValue${index + 1}`] = SHORT_OPAQUE;
  const scan = scanSingleText(JSON.stringify(doc));
  assert.equal(scan.ok, false);
  assert.equal(scan.findingCount, 105);
  assert.equal(scan.findings.length, 100, 'stored findings are capped at maxFindings=100');
  assert.equal(scan.findingsTruncated, true);
  assert.equal(scan.limits.maxFindings, 100);
  assert.equal(JSON.stringify(scan).includes(SHORT_OPAQUE), false, 'the truncated result never echoes the value');
});

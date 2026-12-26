// V10 R02 / SW-575 — owner-only isolated restore readiness/preview/apply wiring.
//
// Targeted, keychain-free tests. No full suite; no Keychain/SecureStore/
// credentials test is imported or run. Synthetic temp dirs only.
//
// Covers:
//   - the coordinator's read-only readiness, preview, preview-digest gate,
//     fail-closed input/target/passphrase errors, and honest restoreDrill verdict
//     (legacy no-ledger = blocked with account_manifest_missing x2; genuine
//     granted ledger = pass with 0 blockers)
//   - the framework-free owner/auth/method/spoof-resistant route handler
//   - a REAL temp createApp runtime API path (temp SQLite file + temp dataDir +
//     gated loopback test IdP): 401/403/200/405, explicit confirm + preview
//     digest, isolated target creation, live-data untouched, restored runtime
//     not started, live WAL checkpoint + source-drill isolation check
//   - static wiring contract: app.js stays 16332 lines, helper has no logging,
//     child process, timer, fetch or server start.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createApp } from '../src/app.js';
import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import { createFullDatabaseBackup, verifyRestoreAuditChain } from '../src/isolatedRestoreService.js';
import {
  V7_RESTORE_APPLY_PATH,
  V7_RESTORE_ERROR_CODES as R,
  V7_RESTORE_LIMITATIONS,
  V7_RESTORE_PREVIEW_PATH,
  V7_RESTORE_READINESS_PATH,
  V7_RESTORE_SCHEMA,
  V7RestoreWiringError,
  createV7RestoreCoordinator,
  createV7RestoreRouteHandler,
} from '../src/v7RestoreWiring.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { ensureAccountSecurityState, grantAccountConsent } from '../../../packages/shall-product/src/accountSecurity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_PATH = resolve(HERE, '../src/app.js');
const HELPER_PATH = resolve(HERE, '../src/v7RestoreWiring.js');
const CLIENT_PATH = resolve(HERE, '../src/v3-client.js');

const PASSPHRASE = 'synthetic-w575-passphrase-2026';
const AT = '2026-12-23T00:00:00.000Z';
const NOW = Date.parse('2026-12-23T12:00:00.000Z');

function sha256(bytes) { return createHash('sha256').update(bytes).digest('hex'); }
function lineCount(source) { return source.split('\n').length - (source.endsWith('\n') ? 1 : 0); }

function treeFingerprint(root) {
  const out = [];
  const walk = (abs, rel) => {
    for (const name of [...readdirSync(abs)].sort()) {
      const childAbs = join(abs, name);
      const childRel = rel ? `${rel}/${name}` : name;
      const stat = statSync(childAbs);
      if (stat.isDirectory()) { out.push({ path: childRel, type: 'dir' }); walk(childAbs, childRel); }
      else out.push({ path: childRel, type: 'file', size: stat.size, sha256: sha256(readFileSync(childAbs)), mode: stat.mode & 0o777 });
    }
  };
  walk(root, '');
  return out;
}

function makeFixture(t, { ledger = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w575-unit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const live = join(root, 'live');
  mkdirSync(live, { mode: 0o700 });
  const dbPath = join(live, 'shall-control-center.db');
  const db = openStore(dbPath);
  migrate(db);
  db.exec(`INSERT INTO tenants(id,slug,name) VALUES ('t1','w575-tenants','W575 Tenant');
    INSERT INTO organizations(id,tenant_id,name) VALUES ('o1','t1','W575 Org');
    INSERT INTO workspaces(id,org_id,name) VALUES ('w1','o1','W575 Workspace');
    INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES ('u1','t1','owner@w575.invalid','W575 Owner','org_owner','active');
    INSERT INTO projects(id,workspace_id,name,kind,status) VALUES ('p1','w1','W575 Project','existing','active');`);
  if (ledger) {
    db.exec(`INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at) VALUES ('acc_w575','u1','active','${AT}','${AT}')`);
    ensureAccountSecurityState(db, { accountId: 'acc_w575', at: AT });
    grantAccountConsent(db, { accountId: 'acc_w575', actor: 'owner:w575', at: '2026-12-23T00:01:00.000Z' });
  }
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  writeFileSync(join(live, 'brand.json'), '{"name":"Synthetic W575 Brand"}');
  chmodSync(join(live, 'brand.json'), 0o600);
  const archivePath = join(root, 'archives');
  const created = createFullDatabaseBackup({
    dbPath, dataDir: live, outDir: archivePath, passphrase: PASSPHRASE,
    now: new Date('2026-12-23T01:02:03.000Z'),
  });
  return {
    root, live, dbPath, ledger,
    archivePath: created.archivePath,
    outDir: archivePath,
    targetDir: join(root, 'isolated-target'),
    passphrase: PASSPHRASE,
  };
}

function coordinatorFor(fixture, overrides = {}) {
  return createV7RestoreCoordinator({
    liveDataDir: fixture.live,
    databasePath: fixture.dbPath,
    now: () => NOW,
    ...overrides,
  });
}
function previewBody(fixture, extra = {}) {
  return { archivePath: fixture.archivePath, passphrase: fixture.passphrase, targetDir: fixture.targetDir, ...extra };
}
function applyBody(fixture, preview, extra = {}) {
  return {
    archivePath: fixture.archivePath, passphrase: fixture.passphrase,
    targetDir: fixture.targetDir, confirm: true, previewDigest: preview.previewDigest, ...extra,
  };
}
function expectWiring(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof V7RestoreWiringError, `expected V7RestoreWiringError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}
function assertNoSecretsOrPaths(value, fixture, label) {
  const text = JSON.stringify(value);
  for (const needle of [fixture.passphrase, fixture.live, fixture.archivePath, fixture.targetDir, fixture.root]) {
    assert.equal(text.includes(needle), false, `${label} leaked secret/path substring ${needle}`);
  }
  for (const key of ['archivePath', 'targetDir', 'liveDataDir', 'canonicalPath', 'passphrase']) {
    assert.equal(text.includes(`"${key}"`), false, `${label} leaked path/secret key ${key}`);
  }
}
const OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: Object.freeze({ userId: 'u_w575_owner', accountId: 'acct_w575_owner', status: 'active' }),
  session: Object.freeze({ accountId: 'acct_w575_owner' }),
});
const OTHER_AUTH = Object.freeze({
  kind: 'session',
  principal: Object.freeze({ userId: 'u_w575_other', accountId: 'acct_w575_other', status: 'active' }),
  session: Object.freeze({ accountId: 'acct_w575_other' }),
});
const isOwner = async (auth) => Boolean(auth && auth.principal && auth.principal.accountId === OWNER_AUTH.principal.accountId);

// ---------------------------------------------------------------------------
// Coordinator: readiness + preview + apply gates
// ---------------------------------------------------------------------------

test('W575 readiness is read-only, reports honest blockers, and never auto-runs', (t) => {
  const fixture = makeFixture(t);
  const before = treeFingerprint(fixture.live);
  const co = coordinatorFor(fixture);
  const ready = co.readiness();
  assert.equal(ready.schema, V7_RESTORE_SCHEMA);
  assert.equal(ready.operation, 'readiness');
  assert.equal(ready.ok, true);
  assert.equal(ready.ready, true);
  assert.deepEqual(ready.blockers, []);
  assert.equal(ready.autoRun, false);
  assert.equal(ready.ownerOnly, true);
  assert.equal(ready.restoredRuntimeStarted, false);
  assert.equal(ready.lastOutcome, null);
  assert.equal(ready.requirements.explicitConfirmField, 'confirm');
  assert.equal(ready.requirements.previewDigestRequired, true);
  assert.ok(V7_RESTORE_LIMITATIONS.some((line) => /not started|nothing is started/i.test(line)));
  assert.deepEqual(treeFingerprint(fixture.live), before, 'readiness must not touch the live data');
  assert.equal(existsSync(fixture.targetDir), false, 'readiness must not create a target');

  const missing = createV7RestoreCoordinator({ liveDataDir: join(fixture.root, 'missing-dir'), databasePath: join(fixture.root, 'missing-dir', 'shall-control-center.db') }).readiness();
  assert.equal(missing.ready, false);
  assert.equal(missing.ok, false);
  assert.ok(missing.blockers.some((item) => item.code === 'restore/live-data-dir-unavailable'));

  const inMemory = createV7RestoreCoordinator({ liveDataDir: fixture.live, databasePath: null }).readiness();
  assert.equal(inMemory.ready, false);
  assert.ok(inMemory.blockers.some((item) => item.code === 'restore/source-database-unavailable'));

  const outside = createV7RestoreCoordinator({ liveDataDir: fixture.live, databasePath: join(fixture.root, 'elsewhere.db') }).readiness();
  assert.equal(outside.ready, false);
  assert.ok(outside.blockers.some((item) => item.code === 'restore/source-database-not-in-live-data'));
});

test('W575 preview authenticates the archive, preflights a NEW isolated target, writes nothing, and returns no secrets/paths', (t) => {
  const fixture = makeFixture(t);
  const before = treeFingerprint(fixture.live);
  const co = coordinatorFor(fixture);
  const preview = co.preview(previewBody(fixture), OWNER_AUTH);
  assert.equal(preview.schema, V7_RESTORE_SCHEMA);
  assert.equal(preview.operation, 'preview');
  assert.equal(preview.ok, true);
  assert.equal(preview.readOnly, true);
  assert.equal(preview.autoRun, false);
  assert.equal(preview.restoredRuntimeStarted, false);
  assert.match(preview.previewDigest, /^[0-9a-f]{64}$/);
  assert.equal(preview.target.isNew, true);
  assert.equal(preview.target.exists, false);
  assert.equal(preview.recoveryTime.status, 'not_measured');
  assert.equal(preview.accountEvidence.status, 'not_evaluated');
  assert.equal(preview.dataLoss.unintended, 'measured_only_by_apply');
  assert.deepEqual(preview.blockers, []);
  assert.equal(preview.confirmRequired, true);
  assert.equal(preview.confirmField, 'confirm');
  assert.equal(preview.previewDidNotCreateTarget, true);
  assertNoSecretsOrPaths(preview, fixture, 'preview');
  assert.deepEqual(treeFingerprint(fixture.live), before, 'preview must not modify live data');
  assert.equal(existsSync(fixture.targetDir), false, 'preview must not create the target');

  // Target inside live data (nonexistent leaf) is refused by the service preflight.
  expectWiring(() => co.preview({ ...previewBody(fixture), targetDir: join(fixture.live, 'nested-target') }), 'ERR_RESTORE_TARGET_NOT_ISOLATED', 400);
  // Existing target is refused.
  const existing = join(fixture.root, 'already-exists');
  mkdirSync(existing);
  expectWiring(() => co.preview({ ...previewBody(fixture), targetDir: existing }), 'ERR_RESTORE_TARGET_EXISTS', 409);
  // Missing parent is refused.
  expectWiring(() => co.preview({ ...previewBody(fixture), targetDir: join(fixture.root, 'no-parent', 'target') }), 'ERR_RESTORE_TARGET_PARENT_INVALID', 400);
  // Wrong passphrase and malformed inputs are refused without echoing secrets/paths.
  try {
    co.preview({ ...previewBody(fixture), passphrase: 'wrong-synthetic-passphrase-2026' });
    assert.fail('wrong passphrase must throw');
  } catch (error) {
    assert.equal(error.code, 'ERR_BACKUP_AUTH_FAILED');
    assert.equal(error.status, 400);
    assert.equal(error.message.includes('wrong-synthetic-passphrase-2026'), false);
    assert.equal(error.message.includes(fixture.root), false);
  }
  expectWiring(() => co.preview({ archivePath: fixture.archivePath, targetDir: fixture.targetDir }), R.invalidInput, 400);
  expectWiring(() => co.preview({ ...previewBody(fixture), passphrase: 'short' }), 'ERR_BACKUP_WEAK_KEY', 400);
  expectWiring(() => co.preview({ ...previewBody(fixture), ownerId: 'spoof' }), R.invalidInput, 400);
  expectWiring(() => co.preview({ ...previewBody(fixture), confirm: true }), R.invalidInput, 400);
});

test('W575 apply requires confirm:true + the single-use previewDigest and fails closed on replay/expiry/mismatch', (t) => {
  const fixture = makeFixture(t);
  const co = coordinatorFor(fixture);
  const preview = co.preview(previewBody(fixture));
  assert.equal(existsSync(fixture.targetDir), false);

  expectWiring(() => co.apply(applyBody(fixture, preview, { confirm: false })), R.confirmationRequired, 409);
  expectWiring(() => co.apply(applyBody(fixture, preview, { confirm: 'true' })), R.confirmationRequired, 409);
  expectWiring(() => co.apply({ ...applyBody(fixture, preview), previewDigest: undefined }), R.previewRequired, 409);
  expectWiring(() => co.apply(applyBody(fixture, preview, { previewDigest: 'a'.repeat(64) })), R.previewRequired, 409);
  expectWiring(() => co.apply(applyBody(fixture, preview, { targetDir: join(fixture.root, 'other-target') })), R.previewMismatch, 409);
  expectWiring(() => co.apply(applyBody(fixture, preview, { accountId: 'acc_w575' })), R.previewMismatch, 409);
  assert.equal(existsSync(fixture.targetDir), false, 'refused applies must not create the target');
  assert.equal(co.readiness().lastOutcome, null, 'refused applies must not record an outcome');

  // The same preview still works after input-only refusals (mismatches do not consume it).
  const applied = co.apply(applyBody(fixture, preview));
  assert.equal(applied.operation, 'apply');
  assert.equal(applied.restored, true);
  assert.equal(applied.restoredRuntimeStarted, false);
  assert.equal(applied.autoRun, false);
  assert.equal(existsSync(fixture.targetDir), true, 'apply created the isolated target');
  assert.equal(existsSync(fixture.dbPath), true, 'live database still exists');
  assertNoSecretsOrPaths(applied, fixture, 'apply');
  assert.equal(verifyRestoreAuditChain({ targetDir: fixture.targetDir }).ok, true);

  // Replay of the consumed preview is refused.
  expectWiring(() => co.apply(applyBody(fixture, preview)), R.previewRequired, 409);

  // Expired preview is refused.
  const fixture2 = makeFixture(t);
  let clock = NOW;
  const co2 = createV7RestoreCoordinator({
    liveDataDir: fixture2.live, databasePath: fixture2.dbPath, now: () => clock, previewTtlMs: 100,
  });
  const p2 = co2.preview(previewBody(fixture2));
  clock += 101;
  expectWiring(() => co2.apply(applyBody(fixture2, p2)), R.previewStale, 409);

  // A target created after preview is refused by the apply-time preflight.
  const fixture3 = makeFixture(t);
  const co3 = coordinatorFor(fixture3);
  const p3 = co3.preview(previewBody(fixture3));
  mkdirSync(fixture3.targetDir);
  expectWiring(() => co3.apply(applyBody(fixture3, p3)), 'ERR_RESTORE_TARGET_EXISTS', 409);
});

test('W575 legacy no-ledger restore succeeds but the API never claims pass: restoreDrill blocked with account_manifest_missing x2', (t) => {
  const fixture = makeFixture(t, { ledger: false });
  const co = coordinatorFor(fixture);
  const preview = co.preview(previewBody(fixture));
  const applied = co.apply(applyBody(fixture, preview));
  assert.equal(applied.restored, true);
  assert.equal(applied.ok, false, 'blocked must never be reported as ok/pass');
  assert.equal(applied.verdict, 'blocked');
  assert.equal(applied.verification.verdict, 'blocked');
  assert.equal(applied.verification.ok, false);
  assert.equal(applied.blockers.length, 2, `expected exactly two honest account blockers, got ${JSON.stringify(applied.blockers)}`);
  assert.deepEqual(applied.blockers.map((item) => item.code.replace(/^restoreDrill\//, '')), ['account_manifest_missing', 'account_manifest_missing']);
  assert.equal(applied.accountEvidence.status, 'missing');
  assert.equal(applied.accountEvidence.verified, false);
  assert.equal(applied.verification.checks.security, false);
  assert.equal(applied.verification.checks.isolation, true);
  assert.equal(applied.verification.checks.data, true);
  assert.equal(applied.verification.checks.runtime, true);
  assert.equal(applied.verification.checks.audit, true);
  assert.equal(applied.verification.checks.measured, true);
  assert.equal(applied.report.restoreComplete, true);
  assert.equal(applied.report.schemaResult.verified, true);
  assert.equal(applied.recoveryTime.status, 'measured');
  assert.ok(applied.recoveryTime.elapsedMs >= 0);
  assert.equal(applied.dataLoss.status, 'measured');
  assert.equal(applied.dataLoss.unintendedRows, 0);
  assert.equal(applied.dataLoss.unintendedBytes, 0);
  assert.equal(applied.receipts.ok, true);
  assert.equal(applied.receipts.count, 2);
  assert.equal(applied.receipts.tipEpoch, 2);
  assert.equal(applied.runtimeManifest.ok, true);
  assert.equal(applied.runImmediatelyStarted ?? false, false);
  assert.equal(applied.restoredRuntimeStarted, false);

  const last = co.readiness().lastOutcome;
  assert.equal(last.verdict, 'blocked');
  assert.equal(last.ok, false);
  assert.equal(last.blockers.length, 2);
  assertNoSecretsOrPaths(applied, fixture, 'blocked apply');
});

test('W575 genuine granted account ledger gives restoreDrill pass with 0 blockers (never pass when blocked)', (t) => {
  const fixture = makeFixture(t, { ledger: true });
  const co = coordinatorFor(fixture);
  const preview = co.preview(previewBody(fixture));
  const applied = co.apply(applyBody(fixture, preview));
  assert.equal(applied.restored, true);
  assert.equal(applied.ok, true);
  assert.equal(applied.verdict, 'pass');
  assert.equal(applied.verification.verdict, 'pass');
  assert.equal(applied.verification.ok, true);
  assert.deepEqual(applied.blockers, []);
  assert.equal(applied.verification.diff.identical, true);
  assert.equal(applied.verification.checks.security, true);
  assert.equal(applied.verification.checks.runtime, true);
  assert.equal(applied.accountEvidence.status, 'verified');
  assert.equal(applied.accountEvidence.verified, true);
  assert.equal(applied.accountEvidence.accountId, 'acc_w575');
  assert.equal(applied.accountEvidence.provenance.evidenceSource, 'product-db');
  assert.equal(applied.accountEvidence.provenance.productModel, 'present');
  assert.equal(applied.restoredRuntimeStarted, false);
  assert.equal(applied.report.restoreComplete, true);
  assert.equal(applied.receipts.ok, true);
  assertNoSecretsOrPaths(applied, fixture, 'pass apply');
});

// ---------------------------------------------------------------------------
// Framework-free route handler: owner only + methods + no query/header spoof
// ---------------------------------------------------------------------------

test('W575 route handler is owner-only, method-explicit, rejects invalid bodies, and ignores query/header spoof fields', async (t) => {
  const fixture = makeFixture(t);
  const coordinator = coordinatorFor(fixture);
  const handler = createV7RestoreRouteHandler({ coordinator, isOwner });

  for (const [label, authContext] of [
    ['missing session', null],
    ['non-session context', { kind: 'api' }],
    ['revoked session', { ...OWNER_AUTH, session: { ...OWNER_AUTH.session, revokedAt: '2026-12-23T00:00:00.000Z' } }],
    ['mismatched account', { ...OWNER_AUTH, session: { accountId: 'other' } }],
  ]) {
    const res = await handler({ operation: 'readiness', method: 'GET', authContext });
    assert.equal(res.status, 401, `${label} must be 401`);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.code.startsWith('auth/'), true);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
  const denied = await handler({ operation: 'readiness', method: 'GET', authContext: OTHER_AUTH });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, R.notOwner);
  const readiness = await handler({ operation: 'readiness', method: 'GET', authContext: OWNER_AUTH });
  assert.equal(readiness.status, 200);
  assert.equal(readiness.body.operation, 'readiness');
  assert.equal(readiness.body.ready, true);
  assert.deepEqual(readiness.body.actor, { source: 'verified_session', userId: OWNER_AUTH.principal.userId, accountId: OWNER_AUTH.principal.accountId });
  assert.equal(readiness.headers['cache-control'], 'no-store');

  const wrongReadiness = await handler({ operation: 'readiness', method: 'POST', authContext: OWNER_AUTH, body: {} });
  assert.equal(wrongReadiness.status, 405);
  assert.equal(wrongReadiness.body.allow, 'GET');
  assert.equal(wrongReadiness.body.code, R.methodNotAllowed);
  const wrongPreview = await handler({ operation: 'preview', method: 'GET', authContext: OWNER_AUTH });
  assert.equal(wrongPreview.status, 405);
  assert.equal(wrongPreview.body.allow, 'POST');
  const wrongApply = await handler({ operation: 'apply', method: 'GET', authContext: OWNER_AUTH });
  assert.equal(wrongApply.status, 405);
  assert.equal(wrongApply.body.allow, 'POST');

  const badBody = await handler({ operation: 'preview', method: 'POST', authContext: OWNER_AUTH, body: null, bodyValid: false });
  assert.equal(badBody.status, 400);
  assert.equal(badBody.body.code, R.invalidBody);
  const unknownOperation = await handler({ operation: 'restore-everything', method: 'POST', authContext: OWNER_AUTH, body: {} });
  assert.equal(unknownOperation.status, 400);

  // Spoof fields are not part of the handler contract: arbitrary top-level
  // query/header/owner fields cannot change the archive/target/passphrase.
  const spoofed = await handler({
    operation: 'preview', method: 'POST', authContext: OWNER_AUTH,
    body: previewBody(fixture),
    query: { targetDir: join(fixture.live, 'spoof-target'), archivePath: '/spoof', owner: 'yes' },
    headers: { 'x-owner': 'spoof', 'x-target-dir': join(fixture.live, 'spoof-target') },
    user: { id: 'spoof-owner' }, actor: { accountId: 'spoof' },
  });
  assert.equal(spoofed.status, 200, JSON.stringify(spoofed.body).slice(0, 300));
  assert.equal(spoofed.body.ok, true);
  assert.equal(existsSync(fixture.targetDir), false);
  assert.equal(existsSync(join(fixture.live, 'spoof-target')), false);
  assertNoSecretsOrPaths(spoofed.body, fixture, 'spoofed preview');

  // The preview digest only authorizes the exact previewed body.
  const failed = await handler({
    operation: 'apply', method: 'POST', authContext: OWNER_AUTH,
    body: { ...applyBody(fixture, spoofed.body), targetDir: join(fixture.root, 'other-target') },
  });
  assert.equal(failed.status, 409);
  assert.equal(failed.body.code, R.previewMismatch);
  const applied = await handler({
    operation: 'apply', method: 'POST', authContext: OWNER_AUTH,
    body: applyBody(fixture, spoofed.body),
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.operation, 'apply');
  assert.equal(applied.body.restored, true);
});

// ---------------------------------------------------------------------------
// REAL temp createApp runtime API (temp SQLite file + temp dataDir + loopback test IdP)
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w575test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w575', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43175/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5751', email: 'w575-owner@example.invalid', email_verified: true,
  name: 'W575 Owner', picture: 'https://example.invalid/w575-owner.png',
});
const NONOWNER_USER = Object.freeze({
  sub: 'google-sub-nonowner-5752', email: 'w575-nonowner@example.invalid', email_verified: true,
  name: 'W575 Nonowner', picture: 'https://example.invalid/w575-nonowner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}
async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}
async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w575-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w575-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w575-synthetic-test-identity' },
  });
}
function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) { headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    get: (path, headers) => call('GET', path, undefined, headers),
    post: (path, body, headers) => call('POST', path, body === undefined ? {} : body, headers),
  };
}

async function bootRuntime() {
  const savedEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, NONOWNER_USER], issuer: ISSUER,
    });
    Object.assign(process.env, AUTH_ENV);
    const dir = mkdtempSync(join(tmpdir(), 'shall-w575-api-'));
    const liveDir = join(dir, 'live');
    mkdirSync(liveDir, { mode: 0o700 });
    const dbPath = join(liveDir, 'runtime.sqlite');
    const clock = { now: NOW };
    runtime = createApp({
      dbPath, dataDir: liveDir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now,
      v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;
    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
    const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;
    const nonownerId = 'u_w575_nonowner';
    db.prepare('INSERT INTO users(id,tenant_id,email,display_name,role,status) VALUES (?,?,?,?,?,?)')
      .run(nonownerId, ownerTenantId, NONOWNER_USER.email, 'W575 Nonowner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members(org_id,user_id,org_role) VALUES (?,?,?)').run(ownerOrgId, nonownerId, 'org_owner');
    await linkIdentity(runtime, { subject: NONOWNER_USER.sub, ownerUserId: nonownerId });

    const owner = await signIn(app);
    const nonowner = await signIn(app, { params: { test_user: '1' } });
    const ownerApi = clientFor(app, owner.cookie);
    const nonownerApi = clientFor(app, nonowner.cookie);
    const anonApi = clientFor(app, '');
    return {
      runtime, app, db, bootstrap, dir, liveDir, dbPath, clock, owner, nonowner, ownerApi, nonownerApi, anonApi,
      provider, savedEnv, previousTestIdp,
      close: async () => {
        try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
        try { runtime.db.close(); } catch { /* already closed */ }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
        try { await provider.close(); } catch { /* best effort */ }
        if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
        else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
        for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
        for (const [key, value] of savedEnv) process.env[key] = value;
      },
    };
  } catch (error) {
    try { await provider?.close?.(); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
    throw error;
  }
}

test('W575 REAL temp runtime API: owner-only 401/403/200/405, preview → explicit confirm → apply, no paths/passphrase, live data untouched, runtime not started', async (t) => {
  const ctx = await bootRuntime();
  t.after(async () => { await ctx.close(); });
  const { app, db, bootstrap, liveDir, dbPath, dir, clock } = ctx;

  // A granted account-security ledger for the signed-in owner's account, then
  // checkpoint so the archive is created from an at-rest source.
  const migration = new AccountMigrationService(db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w575-synthetic-test-identity',
    }),
  });
  let ownerAccount = db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(bootstrap.owner.id);
  if (!ownerAccount) ownerAccount = migration.ensureAccountForUser(bootstrap.owner.id);
  const accountId = typeof ownerAccount === 'string' ? ownerAccount : ownerAccount.id;
  ensureAccountSecurityState(db, { accountId, at: '2026-12-23T09:00:00.000Z' });
  grantAccountConsent(db, { accountId, actor: 'owner:w575', at: '2026-12-23T09:00:01.000Z' });
  writeFileSync(join(liveDir, 'brand.json'), '{"name":"W575 Runtime Brand"}');
  chmodSync(join(liveDir, 'brand.json'), 0o600);
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const backup = createFullDatabaseBackup({
    dbPath, dataDir: liveDir, outDir: join(dir, 'archives'),
    passphrase: PASSPHRASE, now: new Date(clock.now),
  });
  const targetDir = join(dir, 'isolated-target');
  const previewBody = { archivePath: backup.archivePath, passphrase: PASSPHRASE, targetDir, accountId };

  const ownerAccountIdBefore = db.prepare('SELECT COUNT(*) c FROM shall_account_security_state').get().c;
  const projectCountBefore = db.prepare('SELECT COUNT(*) c FROM projects').get().c;

  // Signed-out and signed-in-non-owner are rejected by the central auth gate.
  const anonReadiness = await ctx.anonApi.get(V7_RESTORE_READINESS_PATH);
  assert.equal(anonReadiness.status, 401);
  assert.equal(anonReadiness.body.code, 'auth/not-signed-in');
  const anonPreview = await ctx.anonApi.post(V7_RESTORE_PREVIEW_PATH, previewBody);
  assert.equal(anonPreview.status, 401);
  const nonownerReadiness = await ctx.nonownerApi.get(V7_RESTORE_READINESS_PATH);
  assert.equal(nonownerReadiness.status, 403);
  assert.equal(nonownerReadiness.body.code, 'authz/route-not-wired');
  const nonownerPreview = await ctx.nonownerApi.post(V7_RESTORE_PREVIEW_PATH, previewBody);
  assert.equal(nonownerPreview.status, 403);

  // Owner readiness: GET, read-only, zero requests were made by reading the
  // settings page; query spoof fields are ignored.
  const readiness = await ctx.ownerApi.get(`${V7_RESTORE_READINESS_PATH}?ready=false&owner=spoof&targetDir=${encodeURIComponent(join(liveDir, 'x'))}`);
  assert.equal(readiness.status, 200, readiness.text.slice(0, 400));
  assert.equal(readiness.body.schema, V7_RESTORE_SCHEMA);
  assert.equal(readiness.body.operation, 'readiness');
  assert.equal(readiness.body.ready, true, JSON.stringify(readiness.body.blockers));
  assert.equal(readiness.body.autoRun, false);
  assert.equal(readiness.body.ownerOnly, true);
  assert.equal(readiness.body.restoredRuntimeStarted, false);
  assert.equal(readiness.body.lastOutcome, null, 'no previous apply has run');
  assert.equal(readiness.headers.get('cache-control'), 'no-store');
  assert.equal(existsSync(targetDir), false, 'readiness does not create a target');

  const ownerGetPreview = await ctx.ownerApi.get(V7_RESTORE_PREVIEW_PATH);
  assert.equal(ownerGetPreview.status, 405);
  assert.equal(ownerGetPreview.body.allow, 'POST');

  const preview = await ctx.ownerApi.post(
    `${V7_RESTORE_PREVIEW_PATH}?targetDir=${encodeURIComponent(join(dir, 'wrong-query-target'))}&archivePath=/spoof&passphrase=spoofed`,
    previewBody,
  );
  assert.equal(preview.status, 200, preview.text.slice(0, 500));
  assert.equal(preview.body.ok, true);
  assert.equal(preview.body.operation, 'preview');
  assert.match(preview.body.previewDigest, /^[0-9a-f]{64}$/);
  assert.equal(existsSync(targetDir), false, 'preview does not create the target');
  assert.equal(preview.text.includes(PASSPHRASE), false, 'passphrase never echoed');
  assert.equal(preview.text.includes(dir), false, 'filesystem paths never echoed');
  assert.equal(preview.text.includes('wrong-query-target'), false, 'query parameter never used or echoed');
  assert.equal(preview.body.target.isNew, true);
  assert.equal(preview.body.recoveryTime.status, 'not_measured');
  assert.equal(preview.body.accountEvidence.status, 'not_evaluated');

  // Apply without explicit confirm is refused by the route before the digest is consumed.
  const noConfirm = await ctx.ownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewBody, previewDigest: preview.body.previewDigest,
  });
  assert.equal(noConfirm.status, 409);
  assert.equal(noConfirm.body.code, R.confirmationRequired);
  assert.equal(existsSync(targetDir), false);

  // Non-owner cannot apply (403 at the central gate).
  const nonownerApply = await ctx.nonownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewBody, confirm: true, previewDigest: preview.body.previewDigest,
  });
  assert.equal(nonownerApply.status, 403);

  // Explicit confirm:true + the preview digest performs the isolated restore.
  const apply = await ctx.ownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewBody, confirm: true, previewDigest: preview.body.previewDigest,
  });
  assert.equal(apply.status, 200, apply.text.slice(0, 700));
  assert.equal(apply.body.operation, 'apply');
  assert.equal(apply.body.restored, true);
  assert.equal(apply.body.restoredRuntimeStarted, false);
  assert.equal(apply.body.verdict, 'pass', JSON.stringify(apply.body.blockers));
  assert.equal(apply.body.ok, true);
  assert.deepEqual(apply.body.blockers, []);
  assert.equal(apply.body.accountEvidence.status, 'verified');
  assert.equal(apply.body.accountEvidence.accountId, accountId);
  assert.equal(apply.body.verification.verdict, 'pass');
  assert.equal(apply.body.verification.checks.isolation, true, 'the live source manifest stayed identical across restore');
  assert.equal(apply.body.verification.checks.data, true);
  assert.equal(apply.body.verification.checks.audit, true);
  assert.equal(apply.body.receipts.ok, true);
  assert.equal(apply.body.receipts.count, 2);
  assert.equal(apply.body.recoveryTime.status, 'measured');
  assert.ok(Number.isFinite(apply.body.recoveryTime.elapsedMs) && apply.body.recoveryTime.elapsedMs >= 0);
  assert.equal(apply.body.dataLoss.status, 'measured');
  assert.equal(apply.body.dataLoss.unintendedRows, 0);
  assert.equal(apply.body.dataLoss.unintendedBytes, 0);
  assert.equal(apply.body.sourceCheckpoint.performed, true);
  assert.equal(apply.body.sourceCheckpoint.busy, 0);
  assert.equal(apply.text.includes(PASSPHRASE), false, 'passphrase never echoed');
  assert.equal(apply.text.includes(dir), false, 'paths never echoed');
  assert.equal(apply.text.includes(backup.archivePath), false, 'archive path never echoed');
  assert.equal(existsSync(targetDir), true, 'isolated target exists after apply');
  assert.equal(existsSync(join(targetDir, 'restore-audit', 'recovery-report.json')), true);
  assert.equal(verifyRestoreAuditChain({ targetDir }).ok, true);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM projects').get().c, projectCountBefore, 'live rows are unchanged');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM shall_account_security_state').get().c, ownerAccountIdBefore, 'live ledger rows are unchanged');
  assert.equal(readFileSync(dbPath).length > 0, true, 'live database still exists');

  // Preview replay is refused (single-use digest).
  const replay = await ctx.ownerApi.post(V7_RESTORE_APPLY_PATH, {
    ...previewBody, confirm: true, previewDigest: preview.body.previewDigest,
  });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.code, R.previewRequired);

  // Applying again to the same target is refused by target preflight.
  const previewAgain = await ctx.ownerApi.post(V7_RESTORE_PREVIEW_PATH, previewBody);
  assert.equal(previewAgain.status, 409);
  assert.equal(previewAgain.body.code, 'ERR_RESTORE_TARGET_EXISTS');
  assert.equal(previewAgain.text.includes(PASSPHRASE), false);
  assert.equal(previewAgain.text.includes(dir), false);

  // Readiness now reports the sanitized last apply outcome (still no paths).
  const readinessAfter = await ctx.ownerApi.get(V7_RESTORE_READINESS_PATH);
  assert.equal(readinessAfter.status, 200);
  assert.equal(readinessAfter.body.lastOutcome.verdict, 'pass');
  assert.equal(readinessAfter.body.lastOutcome.restoredRuntimeStarted, false);
  assert.equal(readinessAfter.body.lastOutcome.blockers.length, 0);
  assert.equal(readinessAfter.text.includes(dir), false);
});

// ---------------------------------------------------------------------------
// Static wiring contract + no logging/starts
// ---------------------------------------------------------------------------

test('W575 static contract: app.js stays 16332 lines with one import+registration; helper has no logs, no secret echo keys, no child process/timer/server/fetch, explicit query/header-free route code', () => {
  const app = readFileSync(APP_PATH, 'utf8');
  const helper = readFileSync(HELPER_PATH, 'utf8');
  const client = readFileSync(CLIENT_PATH, 'utf8');
  assert.equal(lineCount(app), 16332, 'app.js line budget must stay exactly 16332');
  assert.equal(app.includes("import { registerV7RestoreRoutes } from './v7RestoreWiring.js';"), true);
  const registrations = app.match(/registerV7RestoreRoutes\(app, \{[^\n]*\}\);/g) ?? [];
  assert.equal(registrations.length, 1, 'exactly one registration');
  assert.ok(registrations[0].includes('liveDataDir: runtimeDataDir'));
  assert.ok(registrations[0].includes('databasePath: databasePath === \':memory:\' ? null : databasePath'));
  assert.ok(registrations[0].includes('isOwner: authIsInstanceOwner'));
  assert.equal(app.includes('v7RestoreWiring'), true);
  assert.equal(app.includes('V7_RESTORE_PREVIEW_PATH'), false, 'route paths stay owned by the helper');

  // No logging, no child process/worker/timer/server/network, no raw error echo.
  for (const banned of ['console.', 'node:child_process', 'worker_threads', 'setInterval(', 'setTimeout(', 'fetch(', 'createServer(', '.listen(', 'node:http', 'node:net']) {
    assert.equal(helper.includes(banned), false, `helper must not contain ${banned}`);
  }
  assert.equal(/process\.env/.test(helper), false, 'helper reads no ambient env');
  assert.equal(helper.includes('c.req.query'), false, 'no query input');
  assert.equal(helper.includes('c.req.header'), false, 'no header input');
  assert.equal(helper.includes('c.req.json'), false, 'reads body text explicitly');
  assert.equal(helper.includes('c.req.text'), true);
  // Explicit allow-listed response keys; paths are never returned.
  assert.equal(helper.includes('canonicalPath:'), false, 'raw canonical path is not returned');
  assert.equal(helper.includes('liveDataDir:'), true, 'internal coordinator config only; responses do not echo it');
  assert.ok(helper.includes('restoredRuntimeStarted: false'));
  assert.ok(helper.includes('confirm: true'));
  assert.ok(helper.includes('previewDigest'));

  // Client UI: password input (no value), explicit checkbox, no auto-submit/load
  // of the restore endpoints, and no passphrase stored in settings state.
  assert.ok(client.includes('id="${V7_RESTORE_UI_IDS.passphrase}" type="password"'));
  assert.ok(!/id="v3-v7restore-archive"[^>]*value=/.test(client));
  assert.ok(client.includes('data-v7restore-readiness="1"'));
  assert.ok(client.includes('data-v7restore-preview="1"'));
  assert.ok(client.includes('data-v7restore-apply="1"'));
  assert.ok(client.includes('type="checkbox" id="${V7_RESTORE_UI_IDS.confirm}"'));
  assert.ok(client.includes('confirm: true, previewDigest: ui.preview.previewDigest'));
  assert.ok(client.includes('if (!v7RestoreConfirmChecked())'));
  assert.ok(client.includes('function v7RestoreClearPassphrase()'));
  assert.ok(client.includes("readiness: '/api/v1/v7/restore/readiness'"));
  assert.ok(client.includes("preview: '/api/v1/v7/restore/preview'"));
  assert.ok(client.includes("apply: '/api/v1/v7/restore/apply'"));
  // The initial load list has no restore request (never auto-run on load).
  const loadBlock = client.slice(client.indexOf('const V7_DATA_LOAD_REQUESTS'), client.indexOf('const V7_DATA_LAYERS'));
  assert.equal(loadBlock.includes('/api/v1/v7/restore'), false);
});

// V10 R02 / SW-585 — owner-only account consent/revocation security API.
//
// Targeted, keychain-free tests on a REAL temp SQLite database migrated with
// the real migration chain. No full suite; no Keychain/SecureStore/credentials
// test is imported or run. Synthetic temp-only data.
//
// Covers: read-only status on real ledger rows, auth gates (401/403/405),
// spoof-resistant actor/account derivation, confirm + expectedRevision +
// recent-auth gates, consent grant/withdraw/re-grant epochs + audit actor/time,
// terminal revoke/delete (no resurrection), durable commandId idempotency,
// fail-closed state-missing / ledger-unavailable / ledger-invalid modes, and
// the Hono registration adapter.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import { openStore, migrate } from '../../../packages/shall-store/src/index.js';
import {
  ACCOUNT_SECURITY_TABLES,
  readAccountSecurityLedger,
  ensureAccountSecurityState,
} from '../../../packages/shall-product/src/accountSecurity.js';
import {
  AccountMigrationService,
  hashAccountToken,
} from '../../../packages/shall-product/src/accountMigration.js';
import {
  V7_ACCOUNT_SECURITY_AUDIT_ENTRIES,
  V7_ACCOUNT_SECURITY_ERROR_CODES as R,
  V7_ACCOUNT_SECURITY_LIMITATIONS,
  V7_ACCOUNT_SECURITY_METHODS,
  V7_ACCOUNT_SECURITY_PATHS,
  V7_ACCOUNT_SECURITY_PREFIX,
  V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS,
  V7_ACCOUNT_SECURITY_REAUTH,
  V7_ACCOUNT_SECURITY_SCHEMA,
  V7_ACCOUNT_SECURITY_VERSION,
  createV7AccountSecurityRouteHandler,
  registerV7AccountSecurityRoutes,
} from '../src/v7AccountSecurityWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const HELPER_PATH = resolve(HERE, '../src/v7AccountSecurityWiring.js');

const AT = '2026-12-23T00:00:00.000Z';
const NOW_MS = Date.parse('2026-12-23T12:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();
const FRESH_AT = new Date(NOW_MS - 60_000).toISOString();
const STALE_AT = new Date(NOW_MS - V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS - 1).toISOString();
const OWNER_ACCOUNT = 'acc_owner';
const OWNER_USER = 'u_owner';
const OTHER_ACCOUNT = 'acc_other';
const OTHER_USER = 'u_other';

function makeFixture(t, { ownerSecurityState = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'shall-w585-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = join(root, 'shall-control-center.db');
  const db = openStore(dbPath);
  migrate(db);
  db.exec(`INSERT INTO tenants(id,slug,name) VALUES ('t1','w585','W585 Tenant');
    INSERT INTO users(id,tenant_id,email,display_name,role,status)
      VALUES ('${OWNER_USER}','t1','owner@w585.invalid','W585 Owner','org_owner','active');
    INSERT INTO users(id,tenant_id,email,display_name,role,status)
      VALUES ('${OTHER_USER}','t1','other@w585.invalid','W585 Other','engineer','active');
    INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at)
      VALUES ('${OWNER_ACCOUNT}','${OWNER_USER}','active','${AT}','${AT}');
    INSERT INTO shall_accounts(id,user_id,status,created_at,updated_at)
      VALUES ('${OTHER_ACCOUNT}','${OTHER_USER}','active','${AT}','${AT}');`);
  if (ownerSecurityState) ensureAccountSecurityState(db, { accountId: OWNER_ACCOUNT, at: AT });
  ensureAccountSecurityState(db, { accountId: OTHER_ACCOUNT, at: AT });
  return { root, dbPath, db };
}

function handlerFor(fixture, options = {}) {
  return createV7AccountSecurityRouteHandler({
    db: fixture.db,
    isOwner,
    now: () => NOW_MS,
    ...options,
  });
}

const isOwner = async (auth) => Boolean(auth && auth.principal && auth.principal.accountId === OWNER_ACCOUNT);

function authFor({ accountId = OWNER_ACCOUNT, userId = OWNER_USER, createdAt = FRESH_AT } = {}) {
  return {
    kind: 'session',
    principal: { userId, accountId, status: 'active' },
    session: { id: 'sess_w585', accountId, createdAt, revokedAt: null },
  };
}
const ownerAuth = (overrides = {}) => authFor(overrides);
const otherAuth = (overrides = {}) => authFor({ accountId: OTHER_ACCOUNT, userId: OTHER_USER, ...overrides });

const getStatus = (handler, authContext = ownerAuth(), extra = {}) => handler({
  operation: 'status', method: 'GET', authContext, ...extra,
});

const mutate = (handler, operation, body, authContext = ownerAuth(), extra = {}) => handler({
  operation, method: 'POST', authContext, body, bodyValid: true, ...extra,
});

function ledgerRows(fixture, accountId = OWNER_ACCOUNT) {
  const db = fixture.db;
  return {
    state: db.prepare(`SELECT * FROM ${ACCOUNT_SECURITY_TABLES.state} WHERE account_id = ?`).get(accountId) ?? null,
    audit: db.prepare(`SELECT COUNT(*) AS c FROM ${ACCOUNT_SECURITY_TABLES.audit} WHERE account_id = ?`).get(accountId).c,
    revocations: db.prepare(`SELECT * FROM ${ACCOUNT_SECURITY_TABLES.revocation} WHERE account_id = ? ORDER BY subject_ref`).all(accountId).length,
  };
}

function assertNoForbiddenResponseFields(body) {
  const text = JSON.stringify(body);
  for (const key of ['stateRow', 'auditRows', 'revocationRows', 'detail_digest', 'detailDigest',
    'stateRowHash', 'auditRowHashes', 'token', 'token_hash', 'passphrase', 'sqlite']) {
    assert.equal(text.includes(`"${key}"`), false, `response leaked field ${key}`);
  }
}

// ---------------------------------------------------------------------------
// status: real ledger read, no inferred consent, no write
// ---------------------------------------------------------------------------

test('W585 status reads the real persisted ledger (not_recorded, 0 epochs), writes nothing and echoes no secrets', async (t) => {
  const fixture = makeFixture(t);
  const before = ledgerRows(fixture);
  assert.equal(before.state.consent_state, 'not_recorded');
  assert.equal(before.state.consent_epoch, 0);
  assert.equal(before.audit, 0);

  const handler = handlerFor(fixture);
  const auth = ownerAuth();
  auth.session.token = 'SENTINEL-w585-session-token-never-echoed';
  const res = await getStatus(handler, auth);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = res.body;
  assert.equal(body.schema, V7_ACCOUNT_SECURITY_SCHEMA);
  assert.equal(body.version, V7_ACCOUNT_SECURITY_VERSION);
  assert.equal(body.operation, 'status');
  assert.equal(body.ok, true);
  assert.equal(body.ownerOnly, true);
  assert.equal(body.readOnly, true);
  assert.deepEqual(body.actor, { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT });
  assert.equal(body.accountId, OWNER_ACCOUNT);
  assert.deepEqual(body.state, {
    lifecycleState: 'active', consentState: 'not_recorded', consentEpoch: 0,
    revocationEpoch: 0, revision: 1, updatedAt: AT,
  });
  assert.deepEqual(body.epochs, { consent: 0, revocation: 0 });
  assert.deepEqual(body.revoked, []);
  assert.deepEqual(body.revocations, []);
  assert.deepEqual(body.audit, { count: 0, entries: [] });
  assert.equal(body.terminal, false);
  assert.deepEqual(body.capabilities, { grantConsent: true, withdrawConsent: false, revoke: true, delete: true });
  assert.equal(body.requirements.confirm, true);
  assert.equal(body.requirements.confirmField, 'confirm');
  assert.equal(body.requirements.confirmMustBeTrue, true);
  assert.equal(body.requirements.expectedRevisionRequired, true);
  assert.equal(body.requirements.recentAuthRequired, true);
  assert.equal(body.requirements.recentAuthWindowMs, V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS);
  assert.equal(body.requirements.recentAuthSatisfied, true);
  assert.equal(body.reauth, null);
  assert.ok(Array.isArray(V7_ACCOUNT_SECURITY_LIMITATIONS) && V7_ACCOUNT_SECURITY_LIMITATIONS.length > 0);

  // No write happened: same rows, still not_recorded, zero audit, no command record.
  const after = ledgerRows(fixture);
  assert.deepEqual(after, before);
  assert.equal(fixture.db.prepare(
    "SELECT COUNT(*) AS c FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%'").get().c, 0);
  const ledger = readAccountSecurityLedger(fixture.db, OWNER_ACCOUNT);
  assert.equal(ledger.ok, true);
  assert.equal(ledger.ledger.consentState, 'not_recorded');

  // Sanitization: no session token, database path, raw ledger rows or digest fields.
  const text = JSON.stringify(body);
  assert.equal(text.includes('SENTINEL-w585-session-token-never-echoed'), false);
  assert.equal(text.includes(fixture.dbPath), false);
  assert.equal(text.includes(fixture.root), false);
  assertNoForbiddenResponseFields(body);
});

test('W585 status fails closed on a missing state row / missing migration schema / invalid ledger, with zero writes', async (t) => {
  // (a) account exists but has no persisted security-state row: no not_recorded synthesis.
  const noState = makeFixture(t, { ownerSecurityState: false });
  const noStateHandler = handlerFor(noState);
  const missing = await getStatus(noStateHandler);
  assert.equal(missing.status, 409);
  assert.equal(missing.body.code, R.stateMissing);
  assert.equal(ledgerRows(noState).state, null);
  const grantOnMissing = await mutate(noStateHandler, 'grantConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(grantOnMissing.status, 409);
  assert.equal(grantOnMissing.body.code, R.stateMissing);
  assert.equal(ledgerRows(noState).state, null, 'a refused grant must not create a state row');

  // (b) pre-0069 schema (tables absent): migration unavailable, not an invented default.
  const noSchema = makeFixture(t);
  noSchema.db.exec('DROP TABLE IF EXISTS shall_account_security_audit; DROP TABLE IF EXISTS shall_account_revocation; DROP TABLE IF EXISTS shall_account_security_state;');
  const noSchemaHandler = handlerFor(noSchema);
  const unavailable = await getStatus(noSchemaHandler);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.code, R.ledgerUnavailable);
  const unavailableGrant = await mutate(noSchemaHandler, 'grantConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(unavailableGrant.status, 503);
  assert.equal(unavailableGrant.body.code, R.ledgerUnavailable);
  assert.equal(noSchema.db.prepare(
    "SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name LIKE 'shall_account_security_%'").get().c, 0);

  // (c) tampered ledger (state epoch advanced without an audit row): read validation fails closed.
  const tampered = makeFixture(t);
  const handler = handlerFor(tampered);
  const granted = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(granted.status, 200);
  tampered.db.exec("DROP TRIGGER trg_shall_account_security_state_consent_epoch");
  tampered.db.prepare(`UPDATE ${ACCOUNT_SECURITY_TABLES.state}
    SET consent_epoch = consent_epoch + 1, revision = revision + 1 WHERE account_id = ?`).run(OWNER_ACCOUNT);
  const invalid = await getStatus(handler);
  assert.equal(invalid.status, 409);
  assert.equal(invalid.body.code, R.ledgerInvalid);
  assert.equal(JSON.stringify(invalid.body).includes('account_security_audit_chain_invalid'), false,
    'internal ledger problem codes are not forwarded');
  const invalidGrant = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 3 });
  assert.equal(invalidGrant.status, 409);
  assert.equal(invalidGrant.body.code, R.ledgerInvalid);
});

// ---------------------------------------------------------------------------
// 401/403/405 + spoof resistance (handler and Hono registration)
// ---------------------------------------------------------------------------

test('W585 auth gates: 401/403/405, spoofs rejected, actor and account always from the verified owner principal', async (t) => {
  const fixture = makeFixture(t);
  const handler = handlerFor(fixture);
  const before = ledgerRows(fixture);

  const noContext = await handler({ operation: 'status', method: 'GET' });
  assert.equal(noContext.status, 401);
  assert.equal(noContext.body.code, R.authRequired);

  for (const bad of [
    { kind: 'session', principal: null, session: {} },
    { kind: 'session', principal: { userId: OWNER_USER, accountId: OWNER_ACCOUNT, status: 'active' }, session: { accountId: OTHER_ACCOUNT } },
    { kind: 'session', principal: { userId: OWNER_USER, accountId: OWNER_ACCOUNT, status: 'suspended' }, session: { accountId: OWNER_ACCOUNT } },
    { kind: 'session', principal: { userId: OWNER_USER, accountId: OWNER_ACCOUNT, status: 'active' }, session: { accountId: OWNER_ACCOUNT, revokedAt: AT } },
    { kind: 'legacy-owner', principal: { userId: OWNER_USER, accountId: OWNER_ACCOUNT } },
  ]) {
    const res = await getStatus(handler, bad);
    assert.equal(res.status, 401, JSON.stringify(bad));
    assert.equal(res.body.code, R.authInvalid);
  }

  const otherStatus = await getStatus(handler, otherAuth());
  assert.equal(otherStatus.status, 403);
  assert.equal(otherStatus.body.code, R.notOwner);
  const otherGrant = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 }, otherAuth());
  assert.equal(otherGrant.status, 403);
  assert.equal(otherGrant.body.code, R.notOwner);

  const ownerPostStatus = await handler({ operation: 'status', method: 'POST', authContext: ownerAuth() });
  assert.equal(ownerPostStatus.status, 405);
  assert.equal(ownerPostStatus.body.code, R.methodNotAllowed);
  assert.equal(ownerPostStatus.body.allow, 'GET');
  assert.equal(ownerPostStatus.headers.allow, 'GET');
  assert.equal(ownerPostStatus.headers['cache-control'], 'no-store');
  const ownerGetMutation = await handler({ operation: 'revoke', method: 'GET', authContext: ownerAuth() });
  assert.equal(ownerGetMutation.status, 405);
  assert.equal(ownerGetMutation.body.allow, 'POST');
  assert.equal(ownerGetMutation.headers.allow, 'POST');
  assert.equal(ownerGetMutation.body.code, R.methodNotAllowed);

  // Body-level spoof fields are rejected outright and never act on the other account.
  for (const spoof of [
    { confirm: true, expectedRevision: 1, accountId: OTHER_ACCOUNT },
    { confirm: true, expectedRevision: 1, actor: 'owner:attacker' },
    { confirm: true, expectedRevision: 1, ownerId: OTHER_USER },
    { confirm: true, expectedRevision: 1, userId: OTHER_USER },
    { confirm: true, expectedRevision: 1, consentEpoch: 99 },
  ]) {
    const res = await mutate(handler, 'grantConsent', spoof);
    assert.equal(res.status, 400, JSON.stringify(spoof));
    assert.equal(res.body.code, R.invalidInput);
  }
  assert.deepEqual(ledgerRows(fixture), before);
  assert.deepEqual(ledgerRows(fixture, OTHER_ACCOUNT), { state: ledgerRows(fixture, OTHER_ACCOUNT).state, audit: 0, revocations: 0 });

  // Query/header spoofs cannot retarget the account: Hono request with spoofed
  // query and headers still returns the owner's own account state.
  const app = new Hono();
  app.use('*', async (c, next) => {
    const role = c.req.header('x-test-session');
    if (role === 'owner') c.set('authContext', ownerAuth());
    else if (role === 'other') c.set('authContext', otherAuth());
    else if (role === 'invalid') c.set('authContext', { kind: 'session', principal: null, session: {} });
    await next();
  });
  registerV7AccountSecurityRoutes(app, { db: fixture.db, isOwner, now: () => NOW_MS });
  const url = `http://localhost${V7_ACCOUNT_SECURITY_PATHS.status}`;
  const spoofUrl = `${url}?accountId=${OTHER_ACCOUNT}&actor=owner%3Asomeone&userId=${OTHER_USER}`;
  const spoofRes = await app.request(spoofUrl, {
    headers: { 'x-test-session': 'owner', 'x-account-id': OTHER_ACCOUNT, 'x-actor': 'owner:attacker', 'x-user-id': OTHER_USER },
  });
  assert.equal(spoofRes.status, 200);
  const spoofBody = await spoofRes.json();
  assert.equal(spoofBody.accountId, OWNER_ACCOUNT);
  assert.equal(spoofBody.actor.userId, OWNER_USER);
  const spoofText = JSON.stringify(spoofBody);
  assert.equal(spoofText.includes(OTHER_ACCOUNT), false);
  assert.equal(spoofText.includes(OTHER_USER), false);
  assert.equal(spoofText.includes('attacker'), false);

  // Hono registration: 401 signed-out, 403 non-owner, 401 invalid, owner 200.
  const signedOut = await app.request(url);
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.headers.get('cache-control'), 'no-store');
  assert.equal((await signedOut.json()).code, R.authRequired);
  const nonOwner = await app.request(url, { headers: { 'x-test-session': 'other' } });
  assert.equal(nonOwner.status, 403);
  assert.equal((await nonOwner.json()).code, R.notOwner);
  const invalid = await app.request(url, { headers: { 'x-test-session': 'invalid' } });
  assert.equal(invalid.status, 401);
  assert.equal((await invalid.json()).code, R.authInvalid);
  const owner = await app.request(url, { headers: { 'x-test-session': 'owner' } });
  assert.equal(owner.status, 200);
  assert.equal((await owner.json()).accountId, OWNER_ACCOUNT);

  // Hono 405 with Allow and invalid JSON bodies (registration path).
  const postStatus = await app.request(url, { method: 'POST', headers: { 'x-test-session': 'owner' }, body: '{}' });
  assert.equal(postStatus.status, 405);
  assert.equal(postStatus.headers.get('allow'), 'GET');
  assert.equal((await postStatus.json()).code, R.methodNotAllowed);
  const grantUrl = `http://localhost${V7_ACCOUNT_SECURITY_PATHS.grantConsent}`;
  const getGrant = await app.request(grantUrl, { headers: { 'x-test-session': 'owner' } });
  assert.equal(getGrant.status, 405);
  assert.equal(getGrant.headers.get('allow'), 'POST');
  const malformed = await app.request(grantUrl, {
    method: 'POST', headers: { 'x-test-session': 'owner', 'content-type': 'application/json' }, body: '{not json',
  });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).code, R.invalidBody);
  const arrayBody = await app.request(grantUrl, {
    method: 'POST', headers: { 'x-test-session': 'owner', 'content-type': 'application/json' }, body: '[]',
  });
  assert.equal(arrayBody.status, 400);
  assert.equal((await arrayBody.json()).code, R.invalidBody);

  // Still no transition occurred from all of the above.
  assert.deepEqual(ledgerRows(fixture), before);
});

// ---------------------------------------------------------------------------
// valid consent flow: epochs, revoked subjects, audit actor/time
// ---------------------------------------------------------------------------

test('W585 explicit grant -> withdraw -> re-grant advances consent/revocation epochs and records audit actor + time', async (t) => {
  const fixture = makeFixture(t);
  const handler = handlerFor(fixture);

  const grant = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(grant.status, 200);
  assert.equal(grant.body.operation, 'grantConsent');
  assert.equal(grant.body.ok, true);
  assert.equal(grant.body.applied, true);
  assert.equal(grant.body.idempotent, false);
  assert.equal(grant.body.commandId, null);
  assert.equal(grant.body.action, 'consent_granted');
  assert.equal(grant.body.at, NOW_ISO);
  assert.equal(grant.body.readOnly, false);
  assert.equal(grant.body.accountId, OWNER_ACCOUNT);
  assert.deepEqual(grant.body.actor, { source: 'verified_session', userId: OWNER_USER, accountId: OWNER_ACCOUNT });
  assert.equal(grant.body.state.consentState, 'granted');
  assert.equal(grant.body.state.consentEpoch, 1);
  assert.equal(grant.body.state.revocationEpoch, 0);
  assert.equal(grant.body.state.revision, 2);
  assert.equal(grant.body.state.updatedAt, NOW_ISO);
  assert.deepEqual(grant.body.epochs, { consent: 1, revocation: 0 });
  assert.deepEqual(grant.body.revoked, []);
  assert.equal(grant.body.terminal, false);
  assert.deepEqual(grant.body.capabilities, { grantConsent: false, withdrawConsent: true, revoke: true, delete: true });
  assert.equal(grant.body.audit.count, 1);
  assert.equal(grant.body.audit.entries.length, 1);
  const g = grant.body.audit.entries[0];
  assert.match(g.auditId, /^asa_/);
  assert.equal(g.at, NOW_ISO);
  assert.equal(g.actor, `owner:${OWNER_USER}`);
  assert.equal(g.action, 'consent_granted');
  assert.deepEqual({ ...g, auditId: undefined }, {
    auditId: undefined, at: NOW_ISO, actor: `owner:${OWNER_USER}`, action: 'consent_granted',
    consentEpochBefore: 0, consentEpochAfter: 1, revocationEpochBefore: 0, revocationEpochAfter: 0,
    revisionBefore: 1, revisionAfter: 2,
  });
  let ledger = readAccountSecurityLedger(fixture.db, OWNER_ACCOUNT);
  assert.equal(ledger.ok, true);
  assert.equal(ledger.ledger.consentState, 'granted');
  assert.equal(ledger.ledger.consentEpoch, 1);
  assert.equal(ledger.ledger.auditRows.length, 1);
  assert.equal(ledger.ledger.auditRows[0].actor, `owner:${OWNER_USER}`);
  assert.equal(ledger.ledger.auditRows[0].at, NOW_ISO);

  // Duplicate grant is a refused transition, no double increment.
  const duplicate = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 2 });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.code, R.conflict);
  assert.equal(ledgerRows(fixture).state.revision, 2);
  assert.equal(ledgerRows(fixture).audit, 1);

  const withdraw = await mutate(handler, 'withdrawConsent', { confirm: true, expectedRevision: 2 });
  assert.equal(withdraw.status, 200);
  assert.equal(withdraw.body.action, 'consent_withdrawn');
  assert.equal(withdraw.body.state.consentState, 'withdrawn');
  assert.equal(withdraw.body.state.consentEpoch, 2);
  assert.equal(withdraw.body.state.revocationEpoch, 1);
  assert.equal(withdraw.body.state.revision, 3);
  assert.deepEqual(withdraw.body.revoked, [`consent:withdrawn:${OWNER_ACCOUNT}:1`]);
  assert.deepEqual(withdraw.body.revocations, [{
    subjectRef: `consent:withdrawn:${OWNER_ACCOUNT}:1`, reasonCode: 'consent_withdrawn', revokedAt: NOW_ISO,
  }]);
  assert.equal(withdraw.body.audit.count, 2);
  assert.equal(withdraw.body.audit.entries[0].action, 'consent_withdrawn');
  assert.equal(withdraw.body.audit.entries[0].consentEpochAfter, 2);
  assert.equal(withdraw.body.audit.entries[0].revocationEpochAfter, 1);
  assert.equal(withdraw.body.audit.entries[1].action, 'consent_granted');

  const regrant = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 3 });
  assert.equal(regrant.status, 200);
  assert.equal(regrant.body.state.consentState, 'granted');
  assert.equal(regrant.body.state.consentEpoch, 3);
  assert.equal(regrant.body.state.revocationEpoch, 1, 're-grant does not decrease the revocation epoch');
  assert.deepEqual(regrant.body.revoked, [`consent:withdrawn:${OWNER_ACCOUNT}:1`], 'revoked subjects are append-only');
  assert.equal(regrant.body.state.revision, 4);

  const withdrawAgain = await mutate(handler, 'withdrawConsent', { confirm: true, expectedRevision: 4 });
  assert.equal(withdrawAgain.status, 200);
  assert.equal(withdrawAgain.body.state.consentEpoch, 4);
  assert.equal(withdrawAgain.body.state.revocationEpoch, 2);
  assert.equal(withdrawAgain.body.revoked.length, 2);
  assert.equal(withdrawAgain.body.revoked.includes(`consent:withdrawn:${OWNER_ACCOUNT}:2`), true);
  ledger = readAccountSecurityLedger(fixture.db, OWNER_ACCOUNT);
  assert.equal(ledger.ok, true);
  assert.equal(ledger.ledger.auditRows.length, 4);

  // Withdraw before any grant is an invalid transition on a fresh account.
  const fresh = makeFixture(t);
  const rejected = await mutate(handlerFor(fresh), 'withdrawConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.code, R.conflict);
  assert.deepEqual(ledgerRows(fresh), { state: ledgerRows(fresh).state, audit: 0, revocations: 0 });
  assert.equal(ledgerRows(fresh).state.consent_state, 'not_recorded');
});

// ---------------------------------------------------------------------------
// confirmation / expectedRevision / recent auth / commandId idempotency
// ---------------------------------------------------------------------------

test('W585 requires literal confirm:true, observed expectedRevision and fresh session; commandId replays are durable and same-action only', async (t) => {
  const fixture = makeFixture(t);
  const handler = handlerFor(fixture);
  const initial = ledgerRows(fixture);

  for (const [body, status, code] of [
    [{ expectedRevision: 1 }, 409, R.confirmationRequired],
    [{ confirm: 'true', expectedRevision: 1 }, 409, R.confirmationRequired],
    [{ confirm: 1, expectedRevision: 1 }, 409, R.confirmationRequired],
    [{ confirm: true }, 400, R.invalidInput],
    [{ confirm: true, expectedRevision: 0 }, 400, R.invalidInput],
    [{ confirm: true, expectedRevision: '1' }, 400, R.invalidInput],
    [{ confirm: true, expectedRevision: 1, reason: 'free text is not accepted' }, 400, R.invalidInput],
    [{ confirm: true, expectedRevision: 1, commandId: 'has space' }, 400, R.invalidInput],
    [{ confirm: true, expectedRevision: 1, commandId: 'x'.repeat(129) }, 400, R.invalidInput],
  ]) {
    const res = await mutate(handler, 'grantConsent', body);
    assert.equal(res.status, status, JSON.stringify(body));
    assert.equal(res.body.code, code, JSON.stringify(body));
  }
  assert.deepEqual(ledgerRows(fixture), initial, 'all refused confirmations write nothing');

  // Recent-auth: longer than the window, missing createdAt, and future createdAt are refused.
  const missingCreatedAt = ownerAuth();
  delete missingCreatedAt.session.createdAt;
  for (const badAuth of [
    ownerAuth({ createdAt: STALE_AT }),
    missingCreatedAt,
    ownerAuth({ createdAt: 'not-a-date' }),
    ownerAuth({ createdAt: new Date(NOW_MS + 1000).toISOString() }),
  ]) {
    const res = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 }, badAuth);
    assert.equal(res.status, 403);
    assert.equal(res.body.code, R.recentAuthRequired);
    assert.deepEqual(res.body.reauth, { ...V7_ACCOUNT_SECURITY_REAUTH });
  }
  assert.deepEqual(ledgerRows(fixture), initial);
  const staleStatus = await getStatus(handler, ownerAuth({ createdAt: STALE_AT }));
  assert.equal(staleStatus.status, 200, 'status itself is readable with any valid owner session');
  assert.equal(staleStatus.body.requirements.recentAuthSatisfied, false);
  assert.deepEqual(staleStatus.body.reauth, { ...V7_ACCOUNT_SECURITY_REAUTH });

  // Exactly at the window is accepted (<=). A stale expectedRevision is refused.
  const boundaryAuth = ownerAuth({ createdAt: new Date(NOW_MS - V7_ACCOUNT_SECURITY_RECENT_AUTH_WINDOW_MS).toISOString() });
  const staleRevision = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 2 }, boundaryAuth);
  assert.equal(staleRevision.status, 409);
  assert.equal(staleRevision.body.code, R.staleState);
  assert.deepEqual(ledgerRows(fixture), initial);

  const granted = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1, commandId: 'cmd-grant-1' }, boundaryAuth);
  assert.equal(granted.status, 200);
  assert.equal(granted.body.applied, true);
  assert.equal(granted.body.idempotent, false);
  assert.equal(granted.body.commandId, 'cmd-grant-1');
  assert.equal(granted.body.state.revision, 2);
  assert.equal(granted.body.audit.count, 1);
  const commandCount = fixture.db.prepare(
    "SELECT COUNT(*) AS c FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%'").get().c;
  assert.equal(commandCount, 1);

  // Replay with the ORIGINAL expectedRevision (now stale) still resolves as the
  // same command: no transition, no second audit row, original at time.
  const replay = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1, commandId: 'cmd-grant-1' });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.applied, false);
  assert.equal(replay.body.idempotent, true);
  assert.equal(replay.body.commandId, 'cmd-grant-1');
  assert.equal(replay.body.action, 'consent_granted');
  assert.equal(replay.body.at, NOW_ISO);
  assert.equal(replay.body.state.revision, 2);
  assert.equal(replay.body.state.consentEpoch, 1);
  assert.equal(replay.body.audit.count, 1);
  assert.equal(ledgerRows(fixture).audit, 1);

  // Same commandId for a different action is a conflict and changes nothing.
  const conflict = await mutate(handler, 'withdrawConsent', { confirm: true, expectedRevision: 2, commandId: 'cmd-grant-1' });
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, R.commandConflict);
  assert.equal(ledgerRows(fixture).state.revision, 2);

  // A retry without commandId is a stale-state refusal, never a second transition.
  const noCommandRetry = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(noCommandRetry.status, 409);
  assert.equal(noCommandRetry.body.code, R.staleState);
  assert.equal(ledgerRows(fixture).audit, 1);

  // The idempotency record is durable across a DB reopen/handler rebuild.
  fixture.db.close();
  fixture.db = openStore(fixture.dbPath);
  const reopened = handlerFor(fixture);
  const replayAfterReopen = await mutate(reopened, 'grantConsent', { confirm: true, expectedRevision: 1, commandId: 'cmd-grant-1' });
  assert.equal(replayAfterReopen.status, 200);
  assert.equal(replayAfterReopen.body.idempotent, true);
  assert.equal(replayAfterReopen.body.applied, false);
  assert.equal(replayAfterReopen.body.state.revision, 2);
  assert.equal(ledgerRows(fixture).audit, 1);
});

// ---------------------------------------------------------------------------
// terminal revoke / delete, no resurrection
// ---------------------------------------------------------------------------

test('W585 revoke then delete advance revocation epochs, append subjects and refuse all terminal resurrection', async (t) => {
  const fixture = makeFixture(t);
  const handler = handlerFor(fixture);
  const granted = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 });
  assert.equal(granted.status, 200);
  assert.equal(granted.body.state.revision, 2);

  const revoked = await mutate(handler, 'revoke', { confirm: true, expectedRevision: 2 });
  assert.equal(revoked.status, 200);
  assert.equal(revoked.body.action, 'account_revoked');
  assert.equal(revoked.body.terminal, true);
  assert.equal(revoked.body.state.lifecycleState, 'revoked');
  assert.equal(revoked.body.state.consentState, 'granted');
  assert.equal(revoked.body.state.consentEpoch, 1);
  assert.equal(revoked.body.state.revocationEpoch, 1);
  assert.equal(revoked.body.state.revision, 3);
  assert.deepEqual(revoked.body.revoked, [`account:revoked:${OWNER_ACCOUNT}:1`]);
  assert.deepEqual(revoked.body.revocations, [{
    subjectRef: `account:revoked:${OWNER_ACCOUNT}:1`, reasonCode: 'account_revoked', revokedAt: NOW_ISO,
  }]);
  assert.deepEqual(revoked.body.capabilities, { grantConsent: false, withdrawConsent: false, revoke: false, delete: true });
  assert.equal(revoked.body.audit.count, 2);
  assert.equal(revoked.body.audit.entries[0].action, 'account_revoked');
  assert.equal(fixture.db.prepare('SELECT status FROM shall_accounts WHERE id = ?').get(OWNER_ACCOUNT).status, 'disabled');

  // Terminal revocation cannot be undone through any transition.
  const grantAfterRevoke = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 3 });
  assert.equal(grantAfterRevoke.status, 409);
  assert.equal(grantAfterRevoke.body.code, R.accountRevoked);
  const withdrawAfterRevoke = await mutate(handler, 'withdrawConsent', { confirm: true, expectedRevision: 3 });
  assert.equal(withdrawAfterRevoke.status, 409);
  assert.equal(withdrawAfterRevoke.body.code, R.accountRevoked);
  const revokeAgain = await mutate(handler, 'revoke', { confirm: true, expectedRevision: 3 });
  assert.equal(revokeAgain.status, 409);
  assert.equal(revokeAgain.body.code, R.conflict);
  assert.equal(ledgerRows(fixture).state.revision, 3);
  assert.equal(ledgerRows(fixture).audit, 2);

  // Revoked -> deleted is allowed; it appends the deleted subject and epoch.
  const deleted = await mutate(handler, 'delete', { confirm: true, expectedRevision: 3 });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.action, 'account_deleted');
  assert.equal(deleted.body.state.lifecycleState, 'deleted');
  assert.equal(deleted.body.state.revocationEpoch, 2);
  assert.equal(deleted.body.state.revision, 4);
  assert.deepEqual(deleted.body.revoked, [
    `account:revoked:${OWNER_ACCOUNT}:1`,
    `account:deleted:${OWNER_ACCOUNT}:2`,
  ].sort());
  assert.deepEqual(deleted.body.capabilities, { grantConsent: false, withdrawConsent: false, revoke: false, delete: false });
  assert.equal(deleted.body.terminal, true);
  assert.equal(deleted.body.audit.count, 3);
  assert.equal(deleted.body.audit.entries[0].action, 'account_deleted');

  // Deleted is final: every transition is refused and the state row is retained.
  for (const [operation, code] of [
    ['grantConsent', R.accountDeleted], ['withdrawConsent', R.accountDeleted],
    ['revoke', R.accountDeleted], ['delete', R.accountDeleted],
  ]) {
    const res = await mutate(handler, operation, { confirm: true, expectedRevision: 4 });
    assert.equal(res.status, 409, operation);
    assert.equal(res.body.code, code, operation);
  }
  assert.equal(ledgerRows(fixture).state.revision, 4);
  assert.equal(ledgerRows(fixture).state.lifecycle_state, 'deleted');
  assert.equal(ledgerRows(fixture).audit, 3);
  assert.equal(ledgerRows(fixture).revocations, 2);
  assert.equal(fixture.db.prepare(`SELECT COUNT(*) AS c FROM ${ACCOUNT_SECURITY_TABLES.state} WHERE account_id = ?`).get(OWNER_ACCOUNT).c, 1);
  assert.equal(readAccountSecurityLedger(fixture.db, OWNER_ACCOUNT).ok, true);

  // delete is allowed directly from the non-terminal not_recorded state too.
  const direct = makeFixture(t);
  const deletedDirect = await mutate(handlerFor(direct), 'delete', { confirm: true, expectedRevision: 1 });
  assert.equal(deletedDirect.status, 200);
  assert.equal(deletedDirect.body.state.lifecycleState, 'deleted');
  assert.equal(deletedDirect.body.state.consentState, 'not_recorded');
  assert.equal(deletedDirect.body.state.consentEpoch, 0);
  assert.equal(deletedDirect.body.state.revocationEpoch, 1);
  assert.deepEqual(deletedDirect.body.revoked, [`account:deleted:${OWNER_ACCOUNT}:1`]);
  assert.equal(readAccountSecurityLedger(direct.db, OWNER_ACCOUNT).ok, true);
});

// ---------------------------------------------------------------------------
// real DB-derived first-party owner session context
// ---------------------------------------------------------------------------

test('W585 a real DB-derived first-party session context carries createdAt and drives status + grant', async (t) => {
  const fixture = makeFixture(t);
  const token = 'w585-real-owner-session-token-sentinel';
  const createdAt = new Date(NOW_MS - 30_000).toISOString();
  fixture.db.prepare(`INSERT INTO shall_account_sessions
    (id, account_id, token_hash, created_at, last_seen_at, idle_ttl_ms, idle_expires_at, absolute_expires_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    'sess_w585_real', OWNER_ACCOUNT, hashAccountToken(token), createdAt, createdAt, 3_600_000,
    new Date(NOW_MS + 3_600_000).toISOString(), new Date(NOW_MS + 86_400_000).toISOString(),
  );
  const migration = new AccountMigrationService(fixture.db, { now: () => new Date(NOW_MS) });
  const resolved = migration.resolveSession(token);
  const authContext = Object.freeze({ kind: 'session', principal: resolved.principal, session: resolved.session });
  assert.equal(authContext.session.createdAt, createdAt);
  assert.equal(authContext.principal.accountId, OWNER_ACCOUNT);
  assert.equal(authContext.principal.userId, OWNER_USER);
  assert.equal(JSON.stringify(authContext).includes(token), false, 'resolved context never carries the raw token');

  const handler = handlerFor(fixture);
  const status = await getStatus(handler, authContext);
  assert.equal(status.status, 200);
  assert.equal(status.body.requirements.recentAuthSatisfied, true);
  assert.equal(status.body.recentAuthExpiresAt, undefined);
  assert.equal(status.body.requirements.recentAuthenticatedAt, createdAt);
  const grant = await mutate(handler, 'grantConsent', { confirm: true, expectedRevision: 1 }, authContext);
  assert.equal(grant.status, 200);
  assert.equal(grant.body.applied, true);
  assert.equal(grant.body.state.consentState, 'granted');
  assert.equal(grant.body.audit.entries[0].actor, `owner:${OWNER_USER}`);
  assert.equal(JSON.stringify(grant.body).includes(token), false);
});

// ---------------------------------------------------------------------------
// static contract / limits
// ---------------------------------------------------------------------------

test('W585 static contract: exact paths/methods, bounded audit, no network/process/logging in the helper', () => {
  assert.deepEqual(V7_ACCOUNT_SECURITY_PATHS, {
    status: `${V7_ACCOUNT_SECURITY_PREFIX}/status`,
    grantConsent: `${V7_ACCOUNT_SECURITY_PREFIX}/consent/grant`,
    withdrawConsent: `${V7_ACCOUNT_SECURITY_PREFIX}/consent/withdraw`,
    revoke: `${V7_ACCOUNT_SECURITY_PREFIX}/revoke`,
    delete: `${V7_ACCOUNT_SECURITY_PREFIX}/delete`,
  });
  assert.deepEqual(V7_ACCOUNT_SECURITY_METHODS, {
    status: 'GET', grantConsent: 'POST', withdrawConsent: 'POST', revoke: 'POST', delete: 'POST',
  });
  assert.equal(V7_ACCOUNT_SECURITY_PREFIX.startsWith('/api/v1/v7/'), true);
  assert.equal(V7_ACCOUNT_SECURITY_AUDIT_ENTRIES, 20);

  const source = readFileSync(HELPER_PATH, 'utf8');
  for (const forbidden of ['console.', 'child_process', 'fetch(', 'setTimeout(', 'setInterval(',
    'new Function', 'eval(', 'execSync', 'spawn(', 'process.exit', 'node:http', 'node:https']) {
    assert.equal(source.includes(forbidden), false, `v7AccountSecurityWiring.js must not contain ${forbidden}`);
  }
  // Only the existing workforce_settings KV is written for commandId records.
  assert.match(source, /INSERT INTO workforce_settings/);
  assert.doesNotMatch(source, /INSERT INTO shall_account_security_/);
  assert.equal(source.includes('grantAccountConsent'), true);
  assert.equal(source.includes('withdrawAccountConsent'), true);
  assert.equal(source.includes('revokeAccount'), true);
  assert.equal(source.includes('deleteAccount'), true);
  assert.equal(source.includes('readAccountSecurityLedger'), true);

  // Factory validation.
  assert.throws(() => createV7AccountSecurityRouteHandler(), TypeError);
  assert.throws(() => createV7AccountSecurityRouteHandler({ isOwner }), TypeError);
  assert.throws(() => createV7AccountSecurityRouteHandler({ db: {} , isOwner }), TypeError);
  assert.throws(() => createV7AccountSecurityRouteHandler({ db: { prepare() {}, exec() {} } }), TypeError);
  assert.throws(() => registerV7AccountSecurityRoutes(null, {}), TypeError);
});

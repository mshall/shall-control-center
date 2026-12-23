// SW-598 / V10 R02 — INDEPENDENT validation of the owner-only account security
// runtime + Settings UI slice (SW-592, merges SW-585/SW-562) and of the
// W590-F1 Steer success-focus fix.
//
// This file is validation-only: it edits no source and reuses no w592 test
// helper/assertion. It drives the real createApp() through the real central
// session gate with a loopback synthetic IdP (owner + a real linked non-owner)
// and, behind an opt-in env gate, the real Settings UI and Steer queue in
// headless Chromium.
//
//   SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1 \
//     node --test apps/local-runtime/test/v10-r02-account-security-runtime-ui-validation.test.js
//
// Default run: the real-HTTP/temp-SQLite tests execute; the four Chromium tests
// are skipped. Targeted + keychain-free only: no full `npm test`, no
// Keychain/SecureStore/credentials test or module is imported or run.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

const STATUS_PATH = '/api/v1/v7/account-security/status';
const ACTION_PATHS = Object.freeze({
  grantConsent: '/api/v1/v7/account-security/consent/grant',
  withdrawConsent: '/api/v1/v7/account-security/consent/withdraw',
  revoke: '/api/v1/v7/account-security/revoke',
  delete: '/api/v1/v7/account-security/delete',
});
const ACTION_NAMES = Object.freeze(Object.keys(ACTION_PATHS));
const ALL_PATHS = Object.freeze([STATUS_PATH, ...ACTION_NAMES.map((name) => ACTION_PATHS[name])]);

const RUN_BROWSER = process.env.SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const candidates = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
  ].filter(Boolean);
  for (const candidate of candidates) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_BROWSER ? loadPlaywright() : null;
const BROWSER_SKIP = !RUN_BROWSER
  ? 'opt-in Chromium validation: set SHALL_V10_R02_ACCOUNT_SECURITY_VALIDATION_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const CLIENT_ID = '1234567890-w598val.apps.googleusercontent.com';
const CLIENT_SECRET = 'w598-validation-test-only-client-secret';
const ISSUER = 'https://accounts.google.com';
const REDIRECT_URI = 'http://127.0.0.1:43198/api/v1/auth/google/callback';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w598val-owner', email: 'w598val-owner@example.invalid', email_verified: true,
  name: 'W598 Validation Owner', picture: 'https://example.invalid/w598-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w598val-second', email: 'w598val-second@example.invalid', email_verified: true,
  name: 'W598 Validation Second', picture: 'https://example.invalid/w598-second.png',
});
const SECOND_USER_ID = 'u_w598_validation_second';

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
async function waitUntil(predicate, { timeout = 30000, interval = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastError = null;
  for (;;) {
    try { const value = await predicate(); if (value) return value; } catch (error) { lastError = error; }
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
    await sleep(interval);
  }
}

// --- env isolation: never read/write a real SHALL_* setting or credential ----
async function withCleanEnv(run) {
  const saved = new Map();
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('SHALL_') || key === 'NODE_ENV') {
      saved.set(key, process.env[key]);
      delete process.env[key];
    }
  }
  try {
    return await run();
  } finally {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('SHALL_') || key === 'NODE_ENV') delete process.env[key];
    }
    for (const [key, value] of saved) process.env[key] = value;
  }
}

function setAuthEnv(redirectUri) {
  process.env.SHALL_GOOGLE_CLIENT_ID = CLIENT_ID;
  process.env.SHALL_GOOGLE_CLIENT_SECRET = CLIENT_SECRET;
  process.env.SHALL_GOOGLE_REDIRECT_URI = redirectUri;
  process.env.SHALL_AUTH_TEST_IDP = '1';
  process.env.SHALL_AUTH_TEST_DATA = '1';
  process.env.SHALL_OWNER_EMAIL = OWNER_USER.email;
  process.env.SHALL_OWNER_NAME = OWNER_USER.name;
}

async function startTestIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: process.env.SHALL_GOOGLE_REDIRECT_URI,
      clientSecret: CLIENT_SECRET, users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function cookieFromResponse(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return pair.slice(eq + 1).trim();
  }
  return null;
}

async function signIn(app, { params = {}, oldCookie = null, intent = null } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (oldCookie) headers.cookie = oldCookie;
  const body = intent ? { returnTo: '/v3', intent } : { returnTo: '/v3' };
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers, body: JSON.stringify(body),
  });
  assert.equal(startRes.status, 200, `IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  if (intent) assert.equal(started.intent, intent, 'the start response must echo the requested intent');
  const binding = cookieFromResponse(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackCookie = `shall_auth_binding=${binding}${oldCookie ? `; ${oldCookie}` : ''}`;
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: callbackCookie },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = cookieFromResponse(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return `shall_web_session=${session}`;
}

async function linkIdentity(runtime, ownerUserId, subject, idempotencyKey) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w598-validation-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w598-validation-test-verified-identity' },
  });
}

function seedSecondAccount(runtime) {
  const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w598_validation_second', ?, 'W598 Validation Second Org')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?, ?, 'w598val-second@example.invalid', 'W598 Validation Second', 'org_owner', 'active')").run(SECOND_USER_ID, ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w598_validation_second', ?, 'org_owner')").run(SECOND_USER_ID);
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w598_validation_second', 'o_w598_validation_second', 'W598 Validation Second Workspace')").run();
}

function makeRuntime(dir, provider, dbFile = 'account-security-validation.db') {
  return createApp({
    dbPath: join(dir, dbFile), dataDir: dir, autoStartScheduler: false,
    authTestIdp: provider, pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
  });
}

async function closeRuntime(runtime) {
  if (!runtime) return;
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* none */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 150 }); } catch { /* already stopped */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
}

function apiFor(app, cookie = null) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data, headers: res.headers };
  };
  return {
    raw: call,
    get: (path, headers = {}) => call('GET', path, undefined, headers),
    post: (path, body, headers = {}) => call('POST', path, body ?? {}, headers),
    put: (path, body, headers = {}) => call('PUT', path, body ?? {}, headers),
    del: (path, headers = {}) => call('DELETE', path, undefined, headers),
  };
}

// A read-only, complete snapshot of every row the ledger contract says a
// refused/read-only call must not move.
function ledgerSnapshot(runtime) {
  const rows = (sql) => runtime.db.prepare(sql).all().map((row) => ({ ...row }));
  return {
    state: rows('SELECT account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision, updated_at FROM shall_account_security_state ORDER BY account_id'),
    revocations: rows('SELECT account_id, subject_ref, revoked_at, reason_code FROM shall_account_revocation ORDER BY account_id, subject_ref'),
    audit: rows('SELECT id, at, account_id, actor, action, consent_epoch_before, consent_epoch_after, revocation_epoch_before, revocation_epoch_after, revision_before, revision_after, detail_digest FROM shall_account_security_audit ORDER BY id'),
    commands: rows("SELECT key, value_json, updated_at FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%' ORDER BY key"),
  };
}
function snapJson(runtime) { return JSON.stringify(ledgerSnapshot(runtime)); }
function accountIdForUser(runtime, userId) {
  const row = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(userId);
  assert.ok(row, `account row must exist for ${userId}`);
  return row.id;
}
function stateRow(runtime, accountId) {
  return runtime.db.prepare('SELECT * FROM shall_account_security_state WHERE account_id = ?').get(accountId);
}
function auditCount(runtime) {
  return runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c;
}

async function withAccountSecurityRuntime(run) {
  return withCleanEnv(async () => {
    setAuthEnv(REDIRECT_URI);
    const provider = await startTestIdp();
    const dir = mkdtempSync(join(tmpdir(), 'shall-w598-r02-http-'));
    let runtime = null;
    try {
      runtime = makeRuntime(dir, provider);
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w598-link-owner');
      seedSecondAccount(runtime);
      await linkIdentity(runtime, SECOND_USER_ID, SECOND_USER.sub, 'w598-link-second');
      const ownerCookie = await signIn(runtime.app);
      const secondCookie = await signIn(runtime.app, { params: { test_user: '1' } });
      const ctx = {
        dir, provider, ownerCookie, secondCookie,
        get runtime() { return runtime; },
        owner: () => apiFor(runtime.app, ownerCookie),
        second: () => apiFor(runtime.app, secondCookie),
        anon: () => apiFor(runtime.app, null),
        async restart() {
          await closeRuntime(runtime);
          runtime = makeRuntime(dir, provider);
          return runtime;
        },
      };
      return await run(ctx);
    } finally {
      await closeRuntime(runtime);
      try { await provider.close(); } catch { /* best effort */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  });
}

// ===========================================================================
// 1. static contract of the wiring (independent of the w592 static tests)
// ===========================================================================
test('SW-598 static: exactly one real owner-only registration, no auth public path, exact three-key UI body and the W590-F1 success-focus call order', () => {
  const appSource = readFileSync(resolve(HERE, '../src/app.js'), 'utf8');
  const clientSource = readFileSync(resolve(HERE, '../src/v3-client.js'), 'utf8');
  const wiringSource = readFileSync(resolve(HERE, '../src/v7AccountSecurityWiring.js'), 'utf8');

  assert.equal(appSource.split('registerV7AccountSecurityRoutes(app,').length - 1, 1,
    'app.js must register the account security routes exactly once');
  assert.ok(appSource.includes('registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn })'),
    'the registration must use the verified owner predicate and server clock, no request-derived actor');
  const publicApiBlock = appSource.slice(appSource.indexOf('const authPublicApiPaths = new Set(['), appSource.indexOf('const authGateDeny ='));
  assert.equal(publicApiBlock.includes('account-security'), false, 'account-security must not be on the auth public allow-list');
  for (const path of ALL_PATHS) assert.ok(wiringSource.includes(path), `the owner-only wiring must register the real route ${path}`);

  for (const path of ALL_PATHS) assert.ok(clientSource.includes(`'${path}'`), `v3-client must use the real route ${path}`);
  assert.ok(clientSource.includes("post(meta.path, { confirm: true, expectedRevision: dialog.revision, commandId: dialog.commandId })"),
    'the confirmation POST body is exactly confirm/expectedRevision/commandId; no accountId/actor');
  assert.equal(clientSource.includes('/api/v1/v7/account-security/status?'), false, 'the UI never adds a query to the status read');
  // W590-F1: the successful-confirm focus restore must run AFTER the queue rerender.
  assert.ok(clientSource.includes('await reloadQueueAfterAction();\n    restoreQueueSteerFocusAfterConfirm(st.id);'),
    'W590-F1 must restore focus to the rerendered Steer control after the queue reload');
  assert.ok(clientSource.includes(`[data-queue-row="\${escAttr(id)}"] [data-queue-steer="\${escAttr(id)}"]`),
    'the focus target must be this prompt\'s rerendered Steer button');
});

// ===========================================================================
// 2. real HTTP gate matrix + read-only owner status
// ===========================================================================
test('SW-598 HTTP gate matrix: signed-out 401 and signed-in non-owner 403 on status + all four POST actions; owner GET is read-only and not_recorded infers no consent', async () => {
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const second = ctx.second();
    const anon = ctx.anon();
    const ownerAccountId = accountIdForUser(ctx.runtime, ctx.runtime.bootstrap.owner.id);
    const secondAccountId = accountIdForUser(ctx.runtime, SECOND_USER_ID);
    assert.notEqual(ownerAccountId, secondAccountId);
    const before = snapJson(ctx.runtime);

    for (const [index, path] of ALL_PATHS.entries()) {
      const method = index === 0 ? 'GET' : 'POST';
      const res = method === 'GET'
        ? await anon.get(path)
        : await anon.post(path, { confirm: true, expectedRevision: 1, commandId: `w598-anon-${index}` });
      assert.equal(res.status, 401, `${method} ${path} must require a verified session`);
      assert.equal(res.body?.code, 'auth/not-signed-in');
    }
    assert.equal(snapJson(ctx.runtime), before, 'signed-out calls must write nothing');

    for (const [index, path] of ALL_PATHS.entries()) {
      const method = index === 0 ? 'GET' : 'POST';
      const res = method === 'GET'
        ? await second.get(path)
        : await second.post(path, { confirm: true, expectedRevision: 1, commandId: `w598-nonowner-${index}` });
      assert.equal(res.status, 403, `${method} ${path} must refuse a signed-in non-owner`);
      assert.equal(res.body?.code, 'authz/route-not-wired');
      assert.equal(JSON.stringify(res.body ?? {}).includes('acc_'), false, 'no ledger view/account id leaks to a non-owner');
      assert.equal(JSON.stringify(res.body ?? {}).includes('u_0'), false, 'no account view leaks to a non-owner');
    }
    assert.equal(snapJson(ctx.runtime), before, 'non-owner calls must write nothing');
    assert.equal(stateRow(ctx.runtime, secondAccountId).consent_state, 'not_recorded', 'non-owner attempt cannot consent for another account');

    const status = await owner.get(STATUS_PATH);
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.equal(status.body.schema, 'shall.v7AccountSecurity.v1');
    assert.equal(status.body.ownerOnly, true);
    assert.equal(status.body.readOnly, true);
    assert.equal(status.body.operation, 'status');
    assert.equal(status.body.actor.source, 'verified_session');
    assert.equal(status.body.actor.userId, ctx.runtime.bootstrap.owner.id, 'actor.userId must be the verified session principal');
    assert.equal(status.body.actor.accountId, ownerAccountId);
    assert.equal(status.body.accountId, ownerAccountId);
    assert.equal(status.body.state.lifecycleState, 'active');
    assert.equal(status.body.state.consentState, 'not_recorded');
    assert.equal(status.body.state.consentEpoch, 0);
    assert.equal(status.body.state.revocationEpoch, 0);
    assert.equal(status.body.state.revision, 1);
    assert.equal(status.body.audit.count, 0);
    assert.deepEqual(status.body.audit.entries, []);
    assert.equal(status.body.capabilities.grantConsent, true);
    assert.equal(status.body.capabilities.withdrawConsent, false);
    assert.equal(status.body.capabilities.revoke, true);
    assert.equal(status.body.capabilities.delete, true);
    assert.equal(status.body.requirements.recentAuthSatisfied, true, 'a fresh loopback session satisfies recent auth');
    assert.equal(status.body.reauth, null);
    const row = stateRow(ctx.runtime, ownerAccountId);
    assert.equal(status.body.state.revision, row.revision);
    assert.equal(status.body.state.consentState, row.consent_state);
    assert.equal(status.body.state.consentEpoch, row.consent_epoch);
    assert.equal(status.body.state.revocationEpoch, row.revocation_epoch);
    assert.equal(JSON.stringify(status.body).includes('shall_web_session'), false, 'the session cookie must never be echoed');
    assert.equal(JSON.stringify(status.body).includes('detail_digest'), false, 'no raw ledger digest is forwarded');
    assert.equal(JSON.stringify(status.body).includes('token'), false, 'no token is echoed');

    const again = await owner.get(STATUS_PATH);
    assert.equal(again.status, 200);
    assert.equal(snapJson(ctx.runtime), before, 'owner status reads are read-only (state/revocations/audit/commands unchanged)');
    assert.equal(auditCount(ctx.runtime), 0, 'reading status never creates consent/audit');

    const wrongStatusMethod = await owner.put(STATUS_PATH, {});
    assert.equal(wrongStatusMethod.status, 405, JSON.stringify(wrongStatusMethod.body));
    assert.equal(wrongStatusMethod.body.code, 'account-security/method-not-allowed');
    assert.equal(wrongStatusMethod.body.allow, 'GET');
    assert.equal(String(wrongStatusMethod.headers.get('allow')).toUpperCase(), 'GET');
    const wrongGrantMethod = await owner.get(ACTION_PATHS.grantConsent);
    assert.equal(wrongGrantMethod.status, 405, JSON.stringify(wrongGrantMethod.body));
    assert.equal(wrongGrantMethod.body.code, 'account-security/method-not-allowed');
    assert.equal(wrongGrantMethod.body.allow, 'POST');
    assert.equal(String(wrongGrantMethod.headers.get('allow')).toUpperCase(), 'POST');
  });
});

// ===========================================================================
// 3. explicit transitions, spoof rejection, revision freshness, monotony
// ===========================================================================
test('SW-598 HTTP explicit transitions: only literal confirm:true + the observed revision writes; spoof/spoof-header/stale attempts write zero; epochs and audit are monotonic and server-derived', async () => {
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerUserId = ctx.runtime.bootstrap.owner.id;
    const ownerAccountId = accountIdForUser(ctx.runtime, ownerUserId);
    const secondAccountId = accountIdForUser(ctx.runtime, SECOND_USER_ID);
    const initial = await owner.get(STATUS_PATH);
    assert.equal(initial.status, 200);
    const rev0 = initial.body.state.revision;
    assert.equal(rev0, 1);
    const before = snapJson(ctx.runtime);
    const zeroBefore = ctx.runtime.db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%'").get().c;

    // Missing / non-literal confirmation must be refused and must write nothing.
    for (const body of [
      { expectedRevision: rev0 },
      { confirm: false, expectedRevision: rev0 },
      { confirm: 'true', expectedRevision: rev0 },
      { confirm: 1, expectedRevision: rev0 },
      { confirm: null, expectedRevision: rev0 },
    ]) {
      const res = await owner.post(ACTION_PATHS.grantConsent, body);
      assert.equal(res.status, 409, JSON.stringify(body));
      assert.equal(res.body.code, 'account-security/confirmation-required');
    }
    // expectedRevision must be a positive safe integer.
    for (const badRevision of [undefined, 0, -1, 1.5, '1', null]) {
      const res = await owner.post(ACTION_PATHS.grantConsent, { confirm: true, expectedRevision: badRevision });
      assert.equal(res.status, 400, JSON.stringify(badRevision));
      assert.equal(res.body.code, 'account-security/invalid-input');
    }
    // unknown body fields are rejected (no request-selected account/actor/epoch).
    for (const extra of [
      { accountId: secondAccountId }, { actor: `owner:${SECOND_USER_ID}` }, { ownerId: SECOND_USER_ID },
      { userId: SECOND_USER_ID }, { epoch: 5 }, { reason: 'w598-spoof' }, { lifecycleState: 'deleted' }, { action: 'account_deleted' },
    ]) {
      const res = await owner.post(ACTION_PATHS.grantConsent, { confirm: true, expectedRevision: rev0, ...extra });
      assert.equal(res.status, 400, JSON.stringify(extra));
      assert.equal(res.body.code, 'account-security/invalid-input');
    }
    // malformed commandId is rejected before any write.
    for (const badCommandId of ['', 'has space', 'x'.repeat(129)]) {
      const res = await owner.post(ACTION_PATHS.grantConsent, { confirm: true, expectedRevision: rev0, commandId: badCommandId });
      assert.equal(res.status, 400, JSON.stringify(badCommandId));
      assert.equal(res.body.code, 'account-security/invalid-input');
    }
    assert.equal(snapJson(ctx.runtime), before, 'every refused request must write nothing');
    assert.equal(ctx.runtime.db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%'").get().c, zeroBefore,
      'a refused request must not record a commandId');

    // A self-asserted identity header is rejected by the central local trust fence.
    const headerSpoof = await owner.post(ACTION_PATHS.grantConsent,
      { confirm: true, expectedRevision: rev0, commandId: 'w598-header-spoof' },
      { 'x-shall-owner': 'true' });
    assert.equal(headerSpoof.status, 400, JSON.stringify(headerSpoof.body));
    assert.equal(headerSpoof.body.code, 'principal/self-asserted-identity');
    assert.equal(snapJson(ctx.runtime), before, 'a rejected identity header must write nothing');
    const accountHeaderSpoof = await owner.post(ACTION_PATHS.grantConsent,
      { confirm: true, expectedRevision: rev0, commandId: 'w598-account-header-spoof' },
      { 'x-account-id': secondAccountId });
    assert.equal(accountHeaderSpoof.status, 400, JSON.stringify(accountHeaderSpoof.body));
    assert.equal(accountHeaderSpoof.body.code, 'principal/self-asserted-identity');
    assert.equal(snapJson(ctx.runtime), before, 'a rejected account-id header must write nothing');

    // Query/header account hints are ignored: the write still targets the
    // session principal and its audit actor, never the hinted account.
    const spoofQuery = `?accountId=${encodeURIComponent(secondAccountId)}&actor=${encodeURIComponent(`owner:${SECOND_USER_ID}`)}&ownerId=${SECOND_USER_ID}&userId=${SECOND_USER_ID}`;
    const granted = await owner.post(ACTION_PATHS.grantConsent + spoofQuery,
      { confirm: true, expectedRevision: rev0, commandId: 'w598-grant-1' });
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(granted.body.applied, true);
    assert.equal(granted.body.idempotent, false);
    assert.equal(granted.body.state.consentState, 'granted');
    assert.equal(granted.body.state.consentEpoch, 1);
    assert.equal(granted.body.state.revocationEpoch, 0);
    assert.equal(granted.body.state.revision, 2);
    assert.equal(granted.body.epochs.consent, 1);
    assert.equal(granted.body.accountId, ownerAccountId);
    assert.equal(granted.body.actor.userId, ownerUserId);
    assert.equal(granted.body.actor.accountId, ownerAccountId);
    assert.equal(granted.body.audit.count, 1);
    assert.equal(granted.body.audit.entries[0].actor, `owner:${ownerUserId}`);
    assert.equal(granted.body.audit.entries[0].action, 'consent_granted');
    assert.equal(granted.body.audit.entries[0].revisionBefore, 1);
    assert.equal(granted.body.audit.entries[0].revisionAfter, 2);
    assert.equal(granted.body.capabilities.grantConsent, false);
    assert.equal(granted.body.capabilities.withdrawConsent, true);
    assert.equal(summaryRow(secondAccountId).consent_state, 'not_recorded', 'the hinted account must not be touched');
    assert.equal(summaryRow(secondAccountId).revision, 1, 'the hinted account must not be touched');
    let revision = granted.body.state.revision;
    let previousConsent = granted.body.epochs.consent;
    let previousRevocation = granted.body.epochs.revocation;

    // Stale revision (1 while current is 2) => 409 stale-state, zero writes,
    // and no commandId record (so a later retry with it is not deduped).
    const beforeStale = snapJson(ctx.runtime);
    const stale = await owner.post(ACTION_PATHS.withdrawConsent,
      { confirm: true, expectedRevision: rev0, commandId: 'w598-stale-withdraw' });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'account-security/stale-state');
    assert.equal(snapJson(ctx.runtime), beforeStale, 'a stale revision must write nothing');
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?')
      .get(`v7.accountSecurity.command.v1:${ownerAccountId}:w598-stale-withdraw`).c, 0,
    'a stale-attempt commandId must not be recorded');

    const withdrawn = await owner.post(ACTION_PATHS.withdrawConsent,
      { confirm: true, expectedRevision: revision, commandId: 'w598-withdraw-1' });
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
    assert.equal(withdrawn.body.applied, true);
    assert.equal(withdrawn.body.state.consentState, 'withdrawn');
    assert.equal(withdrawn.body.state.consentEpoch, 2);
    assert.equal(withdrawn.body.state.revocationEpoch, 1);
    assert.equal(withdrawn.body.state.revision, 3);
    assert.equal(withdrawn.body.epochs.consent, previousConsent + 1);
    assert.equal(withdrawn.body.epochs.revocation, previousRevocation + 1);
    assert.ok(withdrawn.body.revoked.includes(`consent:withdrawn:${ownerAccountId}:1`));
    assert.equal(withdrawn.body.revocations.some((r) => r.subjectRef === `consent:withdrawn:${ownerAccountId}:1` && r.reasonCode === 'consent_withdrawn'), true);
    assert.equal(withdrawn.body.audit.count, 2);
    assert.deepEqual(withdrawn.body.audit.entries.map((e) => e.action), ['consent_withdrawn', 'consent_granted']);
    assert.equal(withdrawn.body.audit.entries[0].revisionBefore, 2);
    assert.equal(withdrawn.body.audit.entries[0].revisionAfter, 3);
    assert.equal(withdrawn.body.audit.entries[0].consentEpochAfter, 2);
    assert.equal(withdrawn.body.audit.entries[0].revocationEpochAfter, 1);
    assert.equal(withdrawn.body.audit.entries[0].actor, `owner:${ownerUserId}`);
    revision = withdrawn.body.state.revision;
    previousConsent = withdrawn.body.epochs.consent;
    previousRevocation = withdrawn.body.epochs.revocation;

    // Re-grant is allowed (pendulum) and epochs keep increasing; revoked subjects never shrink.
    const revokedBefore = [...withdrawn.body.revoked];
    const regranted = await owner.post(ACTION_PATHS.grantConsent,
      { confirm: true, expectedRevision: revision, commandId: 'w598-grant-2' });
    assert.equal(regranted.status, 200, JSON.stringify(regranted.body));
    assert.equal(regranted.body.state.consentState, 'granted');
    assert.equal(regranted.body.epochs.consent, previousConsent + 1);
    assert.equal(regranted.body.epochs.revocation, previousRevocation);
    assert.equal(regranted.body.state.revision, revision + 1);
    assert.deepEqual(regranted.body.revoked, revokedBefore, 'a later grant must not shrink the revocation set');
    assert.equal(regranted.body.audit.count, 3);
    assert.equal(regranted.body.audit.entries[0].action, 'consent_granted');
    revision = regranted.body.state.revision;
    previousConsent = regranted.body.epochs.consent;
    previousRevocation = regranted.body.epochs.revocation;

    // Duplicate grant is refused with zero writes.
    const dupGrantSnap = snapJson(ctx.runtime);
    const duplicate = await owner.post(ACTION_PATHS.grantConsent,
      { confirm: true, expectedRevision: revision, commandId: 'w598-grant-dup' });
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
    assert.match(duplicate.body.code, /^account-security\//);
    assert.equal(snapJson(ctx.runtime), dupGrantSnap, 'a duplicate grant must write nothing');

    // Withdraw again, then a second withdraw is refused with zero writes.
    const withdrawn2 = await owner.post(ACTION_PATHS.withdrawConsent,
      { confirm: true, expectedRevision: revision, commandId: 'w598-withdraw-2' });
    assert.equal(withdrawn2.status, 200, JSON.stringify(withdrawn2.body));
    assert.equal(withdrawn2.body.epochs.consent, previousConsent + 1);
    assert.equal(withdrawn2.body.epochs.revocation, previousRevocation + 1);
    assert.equal(withdrawn2.body.state.revision, revision + 1);
    revision = withdrawn2.body.state.revision;
    const dupWithdrawSnap = snapJson(ctx.runtime);
    const duplicateWithdraw = await owner.post(ACTION_PATHS.withdrawConsent,
      { confirm: true, expectedRevision: revision, commandId: 'w598-withdraw-3' });
    assert.equal(duplicateWithdraw.status, 409, JSON.stringify(duplicateWithdraw.body));
    assert.equal(snapJson(ctx.runtime), dupWithdrawSnap, 'a withdraw without granted consent must write nothing');

    // Final GET agrees with the last server response (no local arithmetic).
    const final = await owner.get(STATUS_PATH);
    assert.equal(final.status, 200);
    assert.equal(final.body.state.revision, withdrawn2.body.state.revision);
    assert.equal(final.body.state.consentState, withdrawn2.body.state.consentState);
    assert.equal(final.body.epochs.consent, withdrawn2.body.epochs.consent);
    assert.equal(final.body.epochs.revocation, withdrawn2.body.epochs.revocation);
    assert.equal(final.body.audit.count, 4);
    assert.equal(final.body.audit.entries.length, 4);
    assert.equal(final.body.audit.entries[0].revisionAfter, final.body.state.revision);
    assert.ok(final.body.audit.entries.every((entry) => entry.actor === `owner:${ownerUserId}`), 'every audit row actor is the verified owner tag');
    assert.ok(final.body.audit.entries.every((entry) => entry.revisionAfter > entry.revisionBefore), 'each audit transition advances the revision');
    // Newest-first and revision-monotonic.
    for (let i = 1; i < final.body.audit.entries.length; i += 1) {
      assert.ok(final.body.audit.entries[i - 1].revisionAfter > final.body.audit.entries[i].revisionAfter,
        'audit.entries must be newest first and strictly decreasing in revisionAfter');
    }
    const dbAudit = ctx.runtime.db.prepare('SELECT * FROM shall_account_security_audit WHERE account_id = ? ORDER BY revision_after ASC').all(ownerAccountId);
    assert.equal(dbAudit.length, 4);
    assert.deepEqual(dbAudit.map((r) => r.action), ['consent_granted', 'consent_withdrawn', 'consent_granted', 'consent_withdrawn']);
    let c = 0; let r = 0;
    for (const rowAudit of dbAudit) {
      assert.equal(rowAudit.consent_epoch_before, c);
      assert.equal(rowAudit.consent_epoch_after, rowAudit.consent_epoch_before + 1);
      c = rowAudit.consent_epoch_after;
      assert.ok(rowAudit.revocation_epoch_after >= r, 'revocation epoch must never regress');
      r = rowAudit.revocation_epoch_after;
      assert.ok(rowAudit.revision_after > rowAudit.revision_before);
    }
    assert.equal(c, withdrawn2.body.epochs.consent);
    assert.equal(r, withdrawn2.body.epochs.revocation);

    function summaryRow(accountId) {
      return ctx.runtime.db.prepare('SELECT account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision FROM shall_account_security_state WHERE account_id = ?').get(accountId);
    }
  });
});

// ===========================================================================
// 4. recent-auth freshness + real re-auth
// ===========================================================================
test('SW-598 HTTP recent-auth: a stale session can still read status but every POST is 403 recent-auth-required with reauth guidance and zero writes; a fresh re-auth permits the explicit action', async () => {
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerAccountId = accountIdForUser(ctx.runtime, ctx.runtime.bootstrap.owner.id);
    const before = await owner.get(STATUS_PATH);
    assert.equal(before.status, 200);
    assert.equal(before.body.requirements.recentAuthSatisfied, true);

    // Age the real first-party session row (the only freshness signal the repo persists).
    ctx.runtime.db.prepare('UPDATE shall_account_sessions SET created_at = ? WHERE account_id = ?')
      .run('2026-01-01T00:00:00.000Z', ownerAccountId);
    const staleStatus = await owner.get(STATUS_PATH);
    assert.equal(staleStatus.status, 200, 'a stale owner session can still read the status');
    assert.equal(staleStatus.body.requirements.recentAuthSatisfied, false);
    assert.deepEqual(staleStatus.body.reauth, { start: '/api/v1/auth/google/start', intent: 'reauth' });
    assert.equal(staleStatus.body.state.revision, before.body.state.revision);
    assert.equal(staleStatus.body.state.consentState, 'not_recorded');

    const staleSnap = snapJson(ctx.runtime);
    const auditBefore = auditCount(ctx.runtime);
    for (const [index, name] of ACTION_NAMES.entries()) {
      const res = await owner.post(ACTION_PATHS[name], {
        confirm: true, expectedRevision: staleStatus.body.state.revision, commandId: `w598-stale-auth-${index}`,
      });
      assert.equal(res.status, 403, `${name}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'account-security/recent-auth-required');
      assert.deepEqual(res.body.reauth, { start: '/api/v1/auth/google/start', intent: 'reauth' });
      assert.equal(snapJson(ctx.runtime), staleSnap, `${name}: recent-auth refusal must write nothing`);
      assert.equal(auditCount(ctx.runtime), auditBefore);
    }
    assert.equal(stateRow(ctx.runtime, ownerAccountId).consent_state, 'not_recorded');
    assert.equal(stateRow(ctx.runtime, ownerAccountId).revision, 1);

    // Complete the real re-auth flow the guidance points at (loopback IdP).
    const freshCookie = await signIn(ctx.runtime.app, { oldCookie: ctx.ownerCookie, intent: 'reauth' });
    assert.notEqual(freshCookie, ctx.ownerCookie, 're-auth must issue a new session');
    const fresh = apiFor(ctx.runtime.app, freshCookie);
    const afterReauth = await fresh.get(STATUS_PATH);
    assert.equal(afterReauth.status, 200);
    assert.equal(afterReauth.body.requirements.recentAuthSatisfied, true);
    assert.equal(afterReauth.body.reauth, null);
    assert.equal(afterReauth.body.state.revision, 1, 're-auth itself must not modify the account security ledger');

    const granted = await fresh.post(ACTION_PATHS.grantConsent,
      { confirm: true, expectedRevision: 1, commandId: 'w598-post-reauth-grant' });
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(granted.body.applied, true);
    assert.equal(granted.body.state.consentState, 'granted');
    assert.equal(granted.body.state.consentEpoch, 1);
    assert.equal(granted.body.audit.entries[0].actor, `owner:${ctx.runtime.bootstrap.owner.id}`);
  });
});

// ===========================================================================
// 5. durable commandId idempotency across restart + same-key conflict
// ===========================================================================
test('SW-598 HTTP commandId: same action replay is idempotent with zero writes and survives a DB reopen/restart; same commandId for another action is 409; retry without it is stale-state', async () => {
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const firstRuntime = ctx.runtime;
    const ownerAccountId = accountIdForUser(firstRuntime, firstRuntime.bootstrap.owner.id);
    const initial = await owner.get(STATUS_PATH);
    assert.equal(initial.status, 200);
    assert.equal(initial.body.state.revision, 1);

    const grantBody = { confirm: true, expectedRevision: 1, commandId: 'w598-idempotent-grant' };
    const granted = await owner.post(ACTION_PATHS.grantConsent, grantBody);
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(granted.body.applied, true);
    assert.equal(granted.body.idempotent, false);
    assert.equal(granted.body.state.revision, 2);
    const originalAt = granted.body.at;
    assert.equal(typeof originalAt, 'string');
    assert.ok(Number.isFinite(Date.parse(originalAt)));
    const afterGrant = snapJson(ctx.runtime);
    assert.equal(auditCount(ctx.runtime), 1);

    // Replay with the now-stale original expectedRevision still dedupes.
    const replay = await owner.post(ACTION_PATHS.grantConsent, grantBody);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.applied, false);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.commandId, grantBody.commandId);
    assert.equal(replay.body.at, originalAt, 'an idempotent replay returns the original ledger transition time');
    assert.equal(replay.body.state.revision, 2);
    assert.equal(replay.body.state.consentEpoch, 1);
    assert.equal(replay.body.audit.count, 1);
    assert.equal(snapJson(ctx.runtime), afterGrant, 'an idempotent replay writes nothing');

    // Same commandId for a different action => 409 command-conflict, zero writes.
    const conflict = await owner.post(ACTION_PATHS.withdrawConsent,
      { confirm: true, expectedRevision: 2, commandId: grantBody.commandId });
    assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
    assert.equal(conflict.body.code, 'account-security/command-conflict');
    assert.equal(snapJson(ctx.runtime), afterGrant, 'a command conflict writes nothing');

    // Retry after success without a commandId => stale-state, never a second transition.
    const noCommandRetry = await owner.post(ACTION_PATHS.grantConsent, { confirm: true, expectedRevision: 1 });
    assert.equal(noCommandRetry.status, 409, JSON.stringify(noCommandRetry.body));
    assert.equal(noCommandRetry.body.code, 'account-security/stale-state');
    assert.equal(snapJson(ctx.runtime), afterGrant);

    // Restart: close the DB handle and construct a brand-new createApp on the
    // same file. The same cookie/session must still resolve and the dedupe
    // record must still be there.
    const restarted = await ctx.restart();
    assert.notEqual(restarted, firstRuntime, 'restart must create a new runtime instance');
    // The apiFor binding is tied to a specific app instance; rebind after restart.
    const ownerAfterRestart = ctx.owner();
    const afterRestart = await ownerAfterRestart.get(STATUS_PATH);
    assert.equal(afterRestart.status, 200);
    assert.equal(afterRestart.body.state.revision, 2);
    assert.equal(afterRestart.body.state.consentState, 'granted');
    assert.equal(afterRestart.body.accountId, ownerAccountId);
    assert.equal(snapJson(ctx.runtime), afterGrant, 'restart itself must not change the ledger');

    const replayAfterRestart = await ownerAfterRestart.post(ACTION_PATHS.grantConsent, grantBody);
    assert.equal(replayAfterRestart.status, 200, JSON.stringify(replayAfterRestart.body));
    assert.equal(replayAfterRestart.body.applied, false);
    assert.equal(replayAfterRestart.body.idempotent, true);
    assert.equal(replayAfterRestart.body.at, originalAt, 'the dedupe record must survive the restart');
    assert.equal(replayAfterRestart.body.state.revision, 2);
    assert.equal(replayAfterRestart.body.audit.count, 1);
    assert.equal(snapJson(ctx.runtime), afterGrant, 'replay after restart writes nothing');

    // A second explicit transition after restart, then replay of the first one
    // returns the CURRENT ledger view (still applied:false) and the later
    // commandId cannot be reused for a different action.
    const withdrawBody = { confirm: true, expectedRevision: 2, commandId: 'w598-idempotent-withdraw' };
    const withdrawn = await ownerAfterRestart.post(ACTION_PATHS.withdrawConsent, withdrawBody);
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
    assert.equal(withdrawn.body.applied, true);
    assert.equal(withdrawn.body.state.revision, 3);
    assert.equal(withdrawn.body.epochs.consent, 2);
    assert.equal(withdrawn.body.epochs.revocation, 1);
    const afterWithdraw = snapJson(ctx.runtime);
    const replayOldAfterWithdraw = await ownerAfterRestart.post(ACTION_PATHS.grantConsent, grantBody);
    assert.equal(replayOldAfterWithdraw.status, 200, JSON.stringify(replayOldAfterWithdraw.body));
    assert.equal(replayOldAfterWithdraw.body.applied, false);
    assert.equal(replayOldAfterWithdraw.body.idempotent, true);
    assert.equal(replayOldAfterWithdraw.body.state.revision, 3, 'the replay returns the current server view, not a cached historical one');
    assert.equal(replayOldAfterWithdraw.body.state.consentState, 'withdrawn');
    assert.equal(replayOldAfterWithdraw.body.action, 'consent_granted');
    assert.equal(snapJson(ctx.runtime), afterWithdraw, 'replay of an older command writes nothing');

    const withdrawConflict = await ownerAfterRestart.post(ACTION_PATHS.grantConsent,
      { confirm: true, expectedRevision: 3, commandId: withdrawBody.commandId });
    assert.equal(withdrawConflict.status, 409, JSON.stringify(withdrawConflict.body));
    assert.equal(withdrawConflict.body.code, 'account-security/command-conflict');
    assert.equal(snapJson(ctx.runtime), afterWithdraw);

    // Replaying the withdraw after another state change still succeeds idempotently.
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit WHERE account_id = ?').get(ownerAccountId).c, 2);
    assert.equal(ctx.runtime.db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE key LIKE 'v7.accountSecurity.command.v1:%'").get().c, 2);
  });
});

// ===========================================================================
// 6. terminal transitions: terminal enforcement, gate gap, session refusal
// ===========================================================================
test('SW-604 HTTP terminal (W598-F1 fixed): revoke/delete are terminal and no-promote; the terminal response offers no capability, the same session is then 403 principal/inactive with accountTerminal, auth/status says accountTerminal, and revoked->deleted is refused even at the handler', async () => {
  const { createV7AccountSecurityRouteHandler } = await import('../src/v7AccountSecurityWiring.js');

  // --- revoke path: real HTTP then handler-only/DB checks -------------------
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerUserId = ctx.runtime.bootstrap.owner.id;
    const ownerAccountId = accountIdForUser(ctx.runtime, ownerUserId);
    const s0 = await owner.get(STATUS_PATH);
    assert.equal(s0.status, 200);
    assert.equal(s0.body.state.revision, 1);

    const revoked = await owner.post(ACTION_PATHS.revoke,
      { confirm: true, expectedRevision: 1, commandId: 'w598-terminal-revoke' });
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.equal(revoked.body.applied, true);
    assert.equal(revoked.body.state.lifecycleState, 'revoked');
    assert.equal(revoked.body.terminal, true);
    assert.equal(revoked.body.state.consentEpoch, 0);
    assert.equal(revoked.body.state.revocationEpoch, 1);
    assert.equal(revoked.body.state.revision, 2);
    assert.equal(revoked.body.audit.entries[0].action, 'account_revoked');
    assert.equal(revoked.body.audit.entries[0].actor, `owner:${ownerUserId}`);
    assert.ok(revoked.body.revoked.includes(`account:revoked:${ownerAccountId}:1`));
    assert.equal(revoked.body.capabilities.grantConsent, false);
    assert.equal(revoked.body.capabilities.withdrawConsent, false);
    assert.equal(revoked.body.capabilities.revoke, false);
    // SW-604: the revoked terminal response advertises no further capability.
    assert.equal(revoked.body.capabilities.delete, false,
      'a terminal account must not advertise an unreachable follow-up delete');
    assert.equal(ctx.runtime.db.prepare('SELECT status FROM shall_accounts WHERE id = ?').get(ownerAccountId).status, 'disabled',
      'revoke mirrors the account row disabled for existing session code');

    const afterRevoke = snapJson(ctx.runtime);
    const sameSessionGet = await owner.get(STATUS_PATH);
    assert.equal(sameSessionGet.status, 403, JSON.stringify(sameSessionGet.body));
    assert.equal(sameSessionGet.body.code, 'principal/inactive');
    assert.equal(sameSessionGet.body.accountTerminal, true, 'the refusal names the server-derived terminal cause');
    assert.equal(sameSessionGet.body.lifecycleState, 'revoked');
    const authStatus = await owner.get('/api/v1/auth/status');
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.signedIn, false);
    assert.equal(authStatus.body.accountTerminal, true);
    assert.equal(authStatus.body.lifecycleState, 'revoked');
    for (const name of ACTION_NAMES) {
      const res = await owner.post(ACTION_PATHS[name], {
        confirm: true, expectedRevision: revoked.body.state.revision, commandId: `w598-after-revoke-${name}`,
      });
      assert.equal(res.status, 403, `${name} after revoke: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'principal/inactive', `${name} after revoke must be refused by the central gate`);
    }
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'the refused post-revoke calls must write nothing');
    assert.equal(revoked.body.state.revision, stateRow(ctx.runtime, ownerAccountId).revision);

    // Persistence layer: no promotion / resurrection / deletion of the tombstone.
    assert.throws(() => ctx.runtime.db.prepare('UPDATE shall_account_security_state SET lifecycle_state = ? WHERE account_id = ?').run('active', ownerAccountId),
      /terminal/i, 'a revoked lifecycle must not be promoted back to active');
    assert.throws(() => ctx.runtime.db.prepare('UPDATE shall_account_security_state SET consent_state = ? WHERE account_id = ?').run('granted', ownerAccountId),
      /consent|epoch/i, 'a consent change without an epoch advance must be refused');
    assert.throws(() => ctx.runtime.db.prepare('DELETE FROM shall_account_security_state WHERE account_id = ?').run(ownerAccountId),
      /permanent/i, 'the state row is a permanent tombstone');
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'trigger-refused DB writes must leave the ledger unchanged');

    // Handler-level state machine (no app gate): status is readable and all
    // four transitions are refused — revoked is fully terminal (SW-604).
    const handler = createV7AccountSecurityRouteHandler({
      db: ctx.runtime.db, isOwner: async () => true, now: () => Date.now(),
    });
    const freshSessionAt = new Date().toISOString();
    const authContext = {
      kind: 'session',
      principal: { userId: ownerUserId, accountId: ownerAccountId, status: 'active' },
      session: { id: 'w598-synthetic-handler-session', accountId: ownerAccountId, createdAt: freshSessionAt },
    };
    const invoke = (operation, method, body) => handler({ operation, method, authContext, body, bodyValid: true });

    const handlerStatus = await invoke('status', 'GET', undefined);
    assert.equal(handlerStatus.status, 200);
    assert.equal(handlerStatus.body.state.lifecycleState, 'revoked');
    assert.equal(handlerStatus.body.terminal, true);
    assert.equal(handlerStatus.body.capabilities.delete, false);
    const handlerRev = handlerStatus.body.state.revision;

    const hGrant = await invoke('grantConsent', 'POST', { confirm: true, expectedRevision: handlerRev, commandId: 'w598-handler-grant-after-revoke' });
    assert.equal(hGrant.status, 409, JSON.stringify(hGrant.body));
    assert.equal(hGrant.body.code, 'account-security/account-revoked');
    const hWithdraw = await invoke('withdrawConsent', 'POST', { confirm: true, expectedRevision: handlerRev, commandId: 'w598-handler-withdraw-after-revoke' });
    assert.equal(hWithdraw.status, 409, JSON.stringify(hWithdraw.body));
    assert.equal(hWithdraw.body.code, 'account-security/account-revoked');
    const hRevokeAgain = await invoke('revoke', 'POST', { confirm: true, expectedRevision: handlerRev, commandId: 'w598-handler-revoke-after-revoke' });
    assert.equal(hRevokeAgain.status, 409, JSON.stringify(hRevokeAgain.body));
    assert.equal(hRevokeAgain.body.code, 'account-security/conflict');
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'handler-level refused transitions write nothing');

    const hDelete = await invoke('delete', 'POST', { confirm: true, expectedRevision: handlerRev, commandId: 'w598-handler-delete-after-revoke' });
    assert.equal(hDelete.status, 409, JSON.stringify(hDelete.body));
    assert.equal(hDelete.body.code, 'account-security/account-revoked');
    assert.equal(snapJson(ctx.runtime), afterRevoke, 'the refused revoked->deleted transition writes nothing');
    assert.equal(stateRow(ctx.runtime, ownerAccountId).lifecycle_state, 'revoked');
    assert.equal(stateRow(ctx.runtime, ownerAccountId).revision, 2);
  });

  // --- delete directly from active/not_recorded through real HTTP ----------
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const ownerUserId = ctx.runtime.bootstrap.owner.id;
    const ownerAccountId = accountIdForUser(ctx.runtime, ownerUserId);
    const s0 = await owner.get(STATUS_PATH);
    assert.equal(s0.status, 200);
    assert.equal(s0.body.state.consentState, 'not_recorded');
    const deleted = await owner.post(ACTION_PATHS.delete,
      { confirm: true, expectedRevision: 1, commandId: 'w598-terminal-delete-direct' });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.applied, true);
    assert.equal(deleted.body.state.lifecycleState, 'deleted');
    assert.equal(deleted.body.state.consentEpoch, 0);
    assert.equal(deleted.body.state.revocationEpoch, 1);
    assert.equal(deleted.body.state.revision, 2);
    assert.equal(deleted.body.terminal, true);
    assert.equal(deleted.body.audit.entries[0].action, 'account_deleted');
    assert.ok(deleted.body.revoked.includes(`account:deleted:${ownerAccountId}:1`));
    assert.equal(deleted.body.capabilities.grantConsent, false);
    assert.equal(deleted.body.capabilities.withdrawConsent, false);
    assert.equal(deleted.body.capabilities.revoke, false);
    assert.equal(deleted.body.capabilities.delete, false);
    const afterDelete = snapJson(ctx.runtime);
    const sameSessionGet = await owner.get(STATUS_PATH);
    assert.equal(sameSessionGet.status, 403, JSON.stringify(sameSessionGet.body));
    assert.equal(sameSessionGet.body.code, 'principal/inactive');
    assert.equal(sameSessionGet.body.accountTerminal, true, 'the refusal names the server-derived terminal cause');
    assert.equal(sameSessionGet.body.lifecycleState, 'deleted');
    const authStatus = await owner.get('/api/v1/auth/status');
    assert.equal(authStatus.status, 200);
    assert.equal(authStatus.body.signedIn, false);
    assert.equal(authStatus.body.accountTerminal, true);
    assert.equal(authStatus.body.lifecycleState, 'deleted');
    for (const name of ACTION_NAMES) {
      const res = await owner.post(ACTION_PATHS[name], {
        confirm: true, expectedRevision: deleted.body.state.revision, commandId: `w598-after-delete-${name}`,
      });
      assert.equal(res.status, 403, `${name} after delete: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'principal/inactive');
      assert.equal(res.body.accountTerminal, true);
      assert.equal(res.body.lifecycleState, 'deleted');
    }
    assert.equal(snapJson(ctx.runtime), afterDelete, 'the refused post-delete calls write nothing');
    assert.throws(() => ctx.runtime.db.prepare('UPDATE shall_account_security_state SET lifecycle_state = ? WHERE account_id = ?').run('active', ownerAccountId),
      /terminal/i, 'deleted is final at the persistence layer as well');
    assert.equal(snapJson(ctx.runtime), afterDelete);
    // Deleted is final even for an ungated handler (all four transitions 409).
    const deletedHandler = createV7AccountSecurityRouteHandler({ db: ctx.runtime.db, isOwner: async () => true, now: () => Date.now() });
    const deletedAuth = {
      kind: 'session', principal: { userId: ownerUserId, accountId: ownerAccountId, status: 'active' },
      session: { id: 'w598-deleted-handler', accountId: ownerAccountId, createdAt: new Date().toISOString() },
    };
    for (const name of ACTION_NAMES) {
      const result = await deletedHandler({ operation: name, method: name === 'status' ? 'GET' : 'POST', authContext: deletedAuth,
        body: name === 'status' ? undefined : { confirm: true, expectedRevision: 2, commandId: `w598-deleted-handler-${name}` }, bodyValid: true });
      assert.equal(result.status, 409, `${name} after deleted: ${JSON.stringify(result.body)}`);
      assert.equal(result.body.code, 'account-security/account-deleted');
    }
    assert.equal(snapJson(ctx.runtime), afterDelete, 'refusals after deleted write nothing');
  });
});

// ===========================================================================
// Chromium helpers (real Settings UI / Steer queue)
// ===========================================================================
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((resolveListen, rejectListen) => { probe.once('error', rejectListen); probe.listen(0, '127.0.0.1', resolveListen); });
  const { port } = probe.address();
  await new Promise((resolveClose) => probe.close(resolveClose));
  return port;
}

async function withBrowserRuntime(run) {
  return withCleanEnv(async () => {
    const port = await reserveLoopbackPort();
    const base = `http://127.0.0.1:${port}`;
    setAuthEnv(`${base}/api/v1/auth/google/callback`);
    const provider = await startTestIdp();
    const dir = mkdtempSync(join(tmpdir(), 'shall-w598-r02-ui-'));
    let runtime = null; let server = null;
    try {
      runtime = createApp({
        dbPath: join(dir, 'account-security-ui-validation.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
      });
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, `w598-ui-link-owner-${Date.now()}`);
      seedSecondAccount(runtime);
      await linkIdentity(runtime, SECOND_USER_ID, SECOND_USER.sub, `w598-ui-link-second-${Date.now()}`);
      const { serve } = await import('@hono/node-server');
      server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
      await once(server, 'listening');
      return await run({ runtime, base, provider, dir });
    } finally {
      try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
      await closeRuntime(runtime);
      try { await provider.close(); } catch { /* best effort */ }
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
  });
}

function trackAccountSecurity(page) {
  const requests = [];
  page.on('request', (req) => {
    let url; try { url = new URL(req.url()); } catch { return; }
    if (!url.pathname.startsWith('/api/v1/v7/account-security/')) return;
    let body = null;
    try { body = req.postData() ? JSON.parse(req.postData()) : null; } catch { body = req.postData(); }
    requests.push({ method: req.method(), path: url.pathname, body });
  });
  return requests;
}

async function browserSignIn(page, base, expectedName, { requireComposer = true } = {}) {
  await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#v3-view [data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
  await page.locator('#v3-view [data-auth-action="signin"]').first().click();
  await waitUntil(async () => (await page.locator('#v3-account-button').innerText().catch(() => '')).includes(expectedName),
    { timeout: 30000, label: `signed-in account name ${expectedName}` });
  if (requireComposer) await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
}

async function openSettings(page, base, workspaceId, { requireComposer = true } = {}) {
  await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(workspaceId)}&experience=code&view=code`, { waitUntil: 'domcontentloaded' });
  if (requireComposer) await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
  else await sleep(1000);
  await page.evaluate(() => document.getElementById('v3-account-gear')?.click());
  await page.waitForSelector('#v3-settings-account-security', { state: 'visible', timeout: 30000 });
}

async function waitRevision(page, value) {
  await page.waitForFunction((v) => document.querySelector('[data-account-security-revision]')?.textContent?.trim() === String(v), value, { timeout: 15000 });
}
async function revisionText(page) {
  return page.evaluate(() => document.querySelector('[data-account-security-revision]')?.textContent?.trim() || '');
}
async function clickAction(page, action) {
  const selector = `[data-account-security-action="${action}"]`;
  await page.waitForSelector(`${selector}:not([disabled])`, { state: 'visible', timeout: 15000 });
  await page.click(selector);
  await page.waitForSelector('#v3-account-security-confirm', { state: 'visible', timeout: 10000 });
}
async function confirmDialog(page) { await page.click('#v3-account-security-confirm'); }
async function bodyText(page) {
  return page.evaluate(() => document.getElementById('v3-account-security-body')?.textContent || '');
}

// ===========================================================================
// 7. owner Settings UI: explicit confirm, stale refresh, reauth guidance,
//    three-key body, server-only epochs, focus restore
// ===========================================================================
test('SW-598 Chromium owner Settings: owner GET only on open (no poll), explicit dialog (no auto-submit), only confirm/expectedRevision/commandId, stale refresh no auto-retry, server-only epochs, focus restore, reauth guidance', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  let browser = null;
  const pageErrors = [];
  try {
    await withBrowserRuntime(async ({ runtime, base }) => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const requests = trackAccountSecurity(page);

      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'not_recorded');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '0');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '0');
      assert.deepEqual(requests.filter((r) => r.method === 'POST'), [], 'opening Settings must send no account security POST');
      assert.ok(requests.length >= 1 && requests.every((r) => r.method === 'GET' && r.path === STATUS_PATH),
        'opening Settings only reads the status route');
      const getsAfterOpen = requests.length;
      await sleep(2200);
      assert.equal(requests.length, getsAfterOpen, 'status is not polled (a full 1.8s queue poll cadence passes)');
      const initialText = await page.evaluate(() => document.getElementById('v3-settings-account-security').textContent);
      for (const needle of ['acc_', 'u_w598', 'u_owner', 'shall_web_session', 'u_1']) {
        assert.equal(initialText.includes(needle), false, `the section must not expose ${needle}`);
      }
      assert.match(initialText, /Owner-only/);
      assert.equal(initialText.includes('English only'), false, 'SW-604: the English-only disclaimer is gone');

      // Escape: no POST, focus returns to the opener.
      await clickAction(page, 'grantConsent');
      assert.match(await page.locator('#v3-modal-title').innerText(), /Grant account consent\?/);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-modal-box', 'focus starts inside the dialog');
      const describedBy = await page.evaluate(() => document.getElementById('v3-modal-box')?.getAttribute('aria-describedby'));
      assert.equal(describedBy, 'v3-account-security-dialog-desc');
      const postsAfterOpen = requests.filter((r) => r.method === 'POST').length;
      await sleep(300);
      assert.equal(requests.filter((r) => r.method === 'POST').length, postsAfterOpen, 'the open dialog must not auto-submit');
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      await page.waitForFunction(() => document.activeElement?.id === 'v3-account-security-grant', null, { timeout: 5000 });
      assert.equal(requests.filter((r) => r.method === 'POST').length, postsAfterOpen, 'Escape must send nothing and leave focus on the opener');

      // Cancel: no POST, focus returns to the opener.
      await clickAction(page, 'grantConsent');
      await page.click('#v3-account-security-cancel');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      await page.waitForFunction(() => document.activeElement?.id === 'v3-account-security-grant', null, { timeout: 5000 });
      assert.equal(requests.filter((r) => r.method === 'POST').length, postsAfterOpen, 'Cancel must send nothing');

      // Grant consent: explicit confirm with the rendered revision.
      await clickAction(page, 'grantConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /1/);
      await confirmDialog(page);
      await page.waitForFunction(() => document.querySelector('[data-account-security-consent]')?.textContent === 'granted', null, { timeout: 15000 });
      await waitRevision(page, 2);
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '1');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '0');
      const grantPost = requests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(grantPost.path, ACTION_PATHS.grantConsent);
      assert.deepEqual(Object.keys(grantPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(grantPost.body.confirm, true);
      assert.equal(grantPost.body.expectedRevision, 1);
      assert.equal(typeof grantPost.body.commandId, 'string');
      assert.match(grantPost.body.commandId, /^[A-Za-z0-9._:-]{1,128}$/);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-account-security-title', 'success focus lands on the refreshed status heading');

      // Withdraw consent, then re-grant: dialog revisions come from the rendered state.
      await clickAction(page, 'withdrawConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /2/);
      await confirmDialog(page);
      await waitRevision(page, 3);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'withdrawn');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '2');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '1');
      assert.equal(requests.filter((r) => r.method === 'POST').at(-1).body.expectedRevision, 2);

      await clickAction(page, 'grantConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /3/);
      await confirmDialog(page);
      await waitRevision(page, 4);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'granted');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '3');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '1');
      assert.equal(requests.filter((r) => r.method === 'POST').at(-1).body.expectedRevision, 3);

      // Real out-of-band round trip with the same owner cookie: rev 4 -> 5 -> 6
      // while the page still renders revision 4.
      const cookies = await context.cookies();
      const cookieHeader = cookies.filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const outOfBand = async (method, path, body) => {
        const res = await fetch(base + path, {
          method, headers: { cookie: cookieHeader, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        let data = null; try { data = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: data };
      };
      const oobWithdraw = await outOfBand('POST', ACTION_PATHS.withdrawConsent, { confirm: true, expectedRevision: 4, commandId: 'w598-ui-oob-withdraw' });
      assert.equal(oobWithdraw.status, 200, JSON.stringify(oobWithdraw.body));
      assert.equal(oobWithdraw.body.state.revision, 5);
      const oobGrant = await outOfBand('POST', ACTION_PATHS.grantConsent, { confirm: true, expectedRevision: 5, commandId: 'w598-ui-oob-grant' });
      assert.equal(oobGrant.status, 200, JSON.stringify(oobGrant.body));
      assert.equal(oobGrant.body.state.revision, 6);
      assert.equal(await revisionText(page), '4', 'the page still renders the revision it last read');

      // Stale-state: the POST is refused; the dialog refreshes to rev 6 and
      // does NOT retry until the owner explicitly confirms again.
      await clickAction(page, 'withdrawConsent');
      assert.match(await page.locator('[data-account-security-dialog-revision]').innerText(), /4/);
      const postsBeforeStale = requests.filter((r) => r.method === 'POST').length;
      await confirmDialog(page);
      await page.waitForFunction(() => /refreshed to revision 6/.test(document.querySelector('[data-account-security-dialog-notice]')?.textContent || ''), null, { timeout: 15000 });
      assert.equal(await page.locator('[data-account-security-dialog-revision]').innerText(), '6', 'dialog expectedRevision follows the refreshed rendered state');
      assert.equal(requests.filter((r) => r.method === 'POST').length, postsBeforeStale + 1, 'the stale-state refresh must not auto-retry the POST');
      await page.waitForFunction(() => document.querySelector('[data-account-security-revision]')?.textContent?.trim() === '6', null, { timeout: 5000 });
      const stalePost = requests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(stalePost.body.expectedRevision, 4);
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute?.('data-account-security-dialog-notice') !== null), true,
        'after the stale refresh focus is on the dialog notice');
      await confirmDialog(page);
      await waitRevision(page, 7);
      const reconfirmPost = requests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(reconfirmPost.body.expectedRevision, 6);
      assert.equal(reconfirmPost.body.commandId, stalePost.body.commandId, 'the same dialog reuses its stable commandId');
      assert.deepEqual(Object.keys(reconfirmPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'withdrawn');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '6');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '3');

      // "No local epoch arithmetic": the next POST's real server response is
      // rewritten by the test to an arbitrary server view (revision 42,
      // consentEpoch 99, revocationEpoch 77). The UI must render THOSE values
      // verbatim rather than locally incrementing 7/3 -> 8/4.
      const grantPattern = `**${ACTION_PATHS.grantConsent}`;
      await page.route(grantPattern, async (route) => {
        const response = await route.fetch();
        let data = null; try { data = await response.json(); } catch { /* let the real response pass */ }
        if (!data || !data.state) return route.fulfill({ response });
        data.state = { ...data.state, revision: 42, consentEpoch: 99, revocationEpoch: 77 };
        data.epochs = { consent: 99, revocation: 77 };
        return route.fulfill({ response, json: data });
      });
      await clickAction(page, 'grantConsent');
      await confirmDialog(page);
      await waitRevision(page, 42);
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '99', 'the UI renders the server-returned consent epoch verbatim');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '77', 'the UI renders the server-returned revocation epoch verbatim');
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'granted');
      await page.unroute(grantPattern);
      // A real Refresh status replaces the synthetic view with the real server state (rev 8 / 7 / 3).
      await page.click('#v3-account-security-refresh');
      await waitRevision(page, 8);
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '7');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '3');
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'granted');

      // Recent-auth-required: age the real session row, attempt Withdraw from
      // the still-enabled rendered state -> 403 -> dialog closes, guidance
      // appears, status refresh follows, revision/epochs stay unchanged.
      runtime.db.prepare('UPDATE shall_account_sessions SET created_at = ? WHERE account_id = ?')
        .run('2026-01-01T00:00:00.000Z', runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id);
      await clickAction(page, 'withdrawConsent');
      await confirmDialog(page);
      await page.waitForSelector('[data-account-security-reauth-guidance]', { state: 'visible', timeout: 15000 });
      await page.waitForSelector('[data-account-security-action-error]', { state: 'visible', timeout: 15000 });
      assert.equal(await page.evaluate(() => document.getElementById('v3-modal').hidden), true, 'the 403 closes the confirmation dialog');
      const textAfter403 = await bodyText(page);
      assert.match(textAfter403, /Recent sign-in required/);
      assert.ok(await page.locator('[data-account-security-reauth]').count() >= 1, 'the re-authenticate button is present');
      const guidanceText = await page.locator('[data-account-security-reauth-guidance]').innerText();
      assert.match(guidanceText, /Re-authenticate with Google/);
      assert.match(guidanceText, /Refresh status/);
      assert.equal(await revisionText(page), '8', 'the 403 wrote nothing — revision stays 8');
      assert.equal(await page.locator('[data-account-security-consent-epoch]').innerText(), '7');
      assert.equal(await page.locator('[data-account-security-revocation-epoch]').innerText(), '3');
      assert.equal(await page.locator('[data-account-security-consent]').innerText(), 'granted');
      const lastRequest = requests.at(-1);
      assert.equal(lastRequest.method, 'GET', 'the 403 triggers a status refresh GET, not another POST');
      assert.equal(lastRequest.path, STATUS_PATH);
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'v3-account-security-title');

      // SW-604 (W598-F2 fixed): the shell locale switch sets html dir=rtl/lang=ar
      // and the Account security card + dialog are localized through uiText.
      await page.evaluate(() => document.querySelector('[data-locale-set="ar"]')?.click());
      await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 5000 });
      await page.waitForSelector('#v3-settings-account-security', { state: 'visible', timeout: 15000 });
      const rtlSection = await page.evaluate(() => ({
        lang: document.documentElement.lang, dir: document.documentElement.dir,
        heading: document.querySelector('#v3-settings-account-security h3')?.textContent?.trim() || '',
        text: document.getElementById('v3-settings-account-security')?.textContent || '',
        grant: document.getElementById('v3-account-security-grant')?.textContent?.trim() || '',
        withdraw: document.getElementById('v3-account-security-withdraw')?.textContent?.trim() || '',
      }));
      assert.equal(rtlSection.lang, 'ar');
      assert.equal(rtlSection.dir, 'rtl');
      assert.equal(rtlSection.heading, 'أمان الحساب', 'the Account security heading is localized under RTL');
      assert.match(rtlSection.text, /للمالك فقط/);
      assert.equal(rtlSection.text.includes('Owner-only'), false, 'no English owner-only copy remains in the Arabic card');
      assert.equal(rtlSection.text.includes('English only'), false, 'the English-only disclaimer is gone');
      assert.equal(rtlSection.grant, 'منح الموافقة');
      assert.equal(rtlSection.withdraw, 'سحب الموافقة');
      await clickAction(page, 'withdrawConsent');
      assert.match(await page.locator('#v3-modal-title').innerText(), /سحب موافقة الحساب/);
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });

      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`account security requests: ${requests.map((r) => `${r.method} ${r.path}`).join(', ')}`);
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 8. non-owner UI: positively identified non-owner sends NO request
// ===========================================================================
test('SW-598 Chromium non-owner Settings: the owner-only card renders a blocked owner-only note and sends zero account-security requests', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  let browser = null;
  try {
    await withBrowserRuntime(async ({ runtime, base }) => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      // Sign the second linked account in through the same real loopback IdP:
      // add test_user=1 only on the IdP authorization navigation.
      await context.route('**/o/oauth2/v2/auth**', async (route) => {
        const url = new URL(route.request().url());
        url.searchParams.set('test_user', '1');
        await route.continue({ url: url.toString() });
      });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const requests = trackAccountSecurity(page);

      await browserSignIn(page, base, SECOND_USER.name, { requireComposer: false });
      // The second account has its own seeded workspace; use it so the
      // non-owner reaches the real Settings screen (not "Choose a workspace").
      await openSettings(page, base, 'w_w598_validation_second');
      await page.waitForSelector('[data-account-security-blocked]', { state: 'visible', timeout: 15000 });
      await sleep(700);
      assert.equal(requests.length, 0, `a known signed-in non-owner must not send any account-security request: ${JSON.stringify(requests)}`);
      assert.equal(await page.locator('[data-account-security-status]').count(), 0, 'no live status view is rendered for a non-owner');
      assert.equal(await page.locator('[data-account-security-lifecycle]').count(), 0);
      assert.equal(await page.locator('[data-account-security-revision]').count(), 0);
      const blockedText = await page.locator('[data-account-security-blocked]').innerText();
      assert.match(blockedText, /Owner-only/);
      assert.match(blockedText, /not the instance owner/i);
      assert.match(blockedText, /no request was sent/i);
      const cardText = await page.evaluate(() => document.getElementById('v3-settings-account-security').textContent);
      for (const needle of ['acc_', 'u_w598', 'shall_web_session']) assert.equal(cardText.includes(needle), false, `non-owner card must not expose ${needle}`);
      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`non-owner account-security requests: ${requests.length}`);
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 9. terminal UI (SW-604, W598-F1 fixed): a real revoke ends the signed-in
//    view in the localized terminal landing with sign-in disabled; no dead
//    Delete, no misleading Owner-only, no post-terminal polling.
// ===========================================================================
test('SW-604 Chromium terminal (W598-F1 fixed): revoke shows the terminal signed-out landing with sign-in disabled, no dead Delete, no Owner-only error, and no further account-security polling', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  let browser = null;
  try {
    await withBrowserRuntime(async ({ runtime, base }) => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const requests = trackAccountSecurity(page);
      await browserSignIn(page, base, OWNER_USER.name);
      await openSettings(page, base, runtime.bootstrap.workspaceId);
      await waitRevision(page, 1);
      const ownerAccountId = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id;

      await clickAction(page, 'revoke');
      assert.match(await page.locator('#v3-modal-box').innerText(), /terminal/i);
      await confirmDialog(page);
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const landing = await page.locator('[data-account-terminal-state="account-revoked"]').innerText();
      assert.match(landing, /Account revoked/);
      assert.match(landing, /signed out/i);
      assert.match(landing, /sign-in is disabled/i);
      assert.equal(await page.locator('[data-account-terminal-signin="disabled"][disabled]').count(), 1, 'sign-in is disabled in the terminal landing');
      assert.equal(await page.locator('[data-account-security-status], [data-account-security-actions], [data-account-security-action], [data-account-security-blocked]').count(), 0,
        'no settings card, dead Delete or misleading Owner-only blocked state remains');
      assert.equal((await page.locator('#v3-view').innerText()).includes('Owner-only'), false);
      const afterTerminal = requests.length;
      const lastPost = requests.filter((r) => r.method === 'POST').at(-1);
      assert.equal(lastPost.path, ACTION_PATHS.revoke);
      assert.deepEqual(Object.keys(lastPost.body).sort(), ['commandId', 'confirm', 'expectedRevision']);
      assert.equal(lastPost.body.confirm, true);
      assert.equal(lastPost.body.expectedRevision, 1);
      // No follow-up status GET / delete POST / timer after the terminal response.
      await sleep(2300);
      assert.equal(requests.length, afterTerminal, 'the terminal response triggers no further account-security request or polling');
      assert.equal(requests.some((r) => r.method === 'POST' && r.path === ACTION_PATHS.delete), false, 'no dead Delete was sent');

      const snapshot = JSON.stringify(runtime.db.prepare('SELECT account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision, updated_at FROM shall_account_security_state WHERE account_id = ?').get(ownerAccountId));
      const auditCount = runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit WHERE account_id = ?').get(ownerAccountId).c;
      assert.equal(JSON.parse(snapshot).lifecycle_state, 'revoked');
      assert.equal(auditCount, 1);

      // A real same-session GET confirms the honest terminal gate refusal --
      // and /auth/status says the terminal cause without trusting the client.
      const cookieHeader = (await context.cookies()).filter((c) => c.name === 'shall_web_session').map((c) => `${c.name}=${c.value}`).join('; ');
      const direct = await fetch(`${base}${STATUS_PATH}`, { headers: { cookie: cookieHeader } });
      const directBody = await direct.json().catch(() => null);
      assert.equal(direct.status, 403);
      assert.equal(directBody?.code, 'principal/inactive');
      assert.equal(directBody?.accountTerminal, true);
      assert.equal(directBody?.lifecycleState, 'revoked');
      const statusRes = await fetch(`${base}/api/v1/auth/status`, { headers: { cookie: cookieHeader } });
      const statusBody = await statusRes.json();
      assert.equal(statusBody.signedIn, false);
      assert.equal(statusBody.accountTerminal, true);
      assert.equal(statusBody.lifecycleState, 'revoked');
      const directDelete = await fetch(`${base}${ACTION_PATHS.delete}`, { method: 'POST', headers: { cookie: cookieHeader, 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: true, expectedRevision: 2, commandId: 'sw604-terminal-direct-delete' }) });
      assert.equal(directDelete.status, 403);
      const directDeleteBody = await directDelete.json().catch(() => null);
      assert.equal(directDeleteBody?.code, 'principal/inactive');
      assert.equal(directDeleteBody?.accountTerminal, true);
      assert.equal(JSON.stringify(runtime.db.prepare('SELECT account_id, lifecycle_state, consent_state, consent_epoch, revocation_epoch, revision, updated_at FROM shall_account_security_state WHERE account_id = ?').get(ownerAccountId)), snapshot, 'post-terminal delete writes nothing');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit WHERE account_id = ?').get(ownerAccountId).c, auditCount);
      // Reload: /api/v1/auth/status reports the server-derived terminal cause, so
      // the browser still shows the signed-out/sign-in-disabled state, not the
      // ordinary "Sign in with Google" landing.
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForSelector('[data-account-terminal-state="account-revoked"]', { state: 'visible', timeout: 15000 });
      const reloaded = await page.locator('[data-account-terminal-state="account-revoked"]').innerText();
      assert.match(reloaded, /Account revoked/);
      assert.match(reloaded, /signed out/i);
      assert.match(reloaded, /sign-in is disabled/i);
      assert.equal(await page.locator('[data-account-terminal-signin="disabled"][disabled]').count(), 1);
      assert.equal(await page.locator('[data-account-security-status], [data-account-security-blocked]').count(), 0);
      assert.deepEqual(pageErrors, [], 'no page errors');
      t.diagnostic(`terminal fixed: revoke → signed-out terminal landing; same-session status ${direct.status} ${directBody?.code} accountTerminal=${directBody?.accountTerminal}; requests=${requests.map((r) => r.method + ' ' + r.path).join(', ')}`);
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
  }
});

// ===========================================================================
// 10. W590-F1: successful Steer confirm focus lands on the RERENDERED Steer
//     button; Escape and Cancel still return focus to the opener
// ===========================================================================
test('W590-F1 Chromium: after a successful Steer confirm and queue rerender focus lands on the new Steer button (not BODY, not the detached old button); Escape and Keep-without-steering return focus and send nothing', { skip: BROWSER_SKIP }, async (t) => {
  const { chromium } = playwright;
  let runtime = null; let server = null; let browser = null;
  let tempBase = null;
  try {
    await withCleanEnv(async () => {
      tempBase = mkdtempSync(join(tmpdir(), 'shall-w598-focus-'));
      const dataDir = join(tempBase, 'data');
      mkdirSync(dataDir, { recursive: true });
      runtime = createApp({
        dbPath: ':memory:', dataDir, autoStartScheduler: false,
        pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
      });
      const { serve } = await import('@hono/node-server');
      server = serve({ fetch: runtime.app.fetch, port: 0, hostname: '127.0.0.1' });
      await once(server, 'listening');
      const base = `http://127.0.0.1:${server.address().port}`;
      const api = async (method, path, body) => {
        const res = await fetch(base + path, {
          method, headers: body === undefined ? undefined : { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
        return { status: res.status, body: json };
      };
      const ws = runtime.bootstrap.workspaceId;
      const projectRes = await api('POST', '/api/v1/projects', { workspaceId: ws, name: 'W598 Steer Focus Project' });
      assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
      const projectId = projectRes.body.project.id;
      const created = await api('POST', '/api/v1/prompts', { projectId, promptText: 'W598 Steer focus queued prompt original', mode: 'ask' });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const queuedId = created.body.id;
      assert.equal(created.body.status, 'queued');

      browser = await chromium.launch({ headless: true });
      const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' })).newPage();
      const pageErrors = [];
      page.on('pageerror', (error) => pageErrors.push(error.message));
      const steerPosts = [];
      page.on('request', (req) => {
        let url; try { url = new URL(req.url()); } catch { return; }
        if (req.method() === 'POST' && /\/api\/v1\/prompts\/[^/]+\/steer$/.test(url.pathname)) steerPosts.push(url.pathname);
      });
      const chatUrl = `${base}/v3?workspaceId=${encodeURIComponent(ws)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectId)}`;
      await page.goto(chatUrl, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
      const steerSelector = `[data-queue-row="${queuedId}"] [data-queue-steer="${queuedId}"]`;
      await page.waitForSelector(steerSelector, { state: 'visible', timeout: 30000 });

      await page.locator(steerSelector).click();
      await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
      await page.fill('#queue-steer-guidance', 'W598 independent focus regression guidance.');
      // Capture the pre-confirm opener so the test can prove focus moved to a
      // NEW (rerendered) element, not the old detached one.
      await page.evaluate((sel) => { window.__w598OriginalSteerButton = document.querySelector(sel); }, steerSelector);
      await page.locator('#queue-steer-confirm').click();
      await page.waitForFunction(() => /Steer guidance recorded at revision 2/.test(document.querySelector('#v3-queue-ui')?.textContent || ''), null, { timeout: 15000 });
      await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });
      const focusAfter = await page.evaluate(() => {
        const el = document.activeElement;
        const original = window.__w598OriginalSteerButton;
        return {
          tag: el?.tagName ?? null, id: el?.id ?? null, steer: el?.getAttribute?.('data-queue-steer') ?? null,
          originalConnected: original ? original.isConnected : null, sameAsOriginal: original === el,
        };
      });
      assert.equal(focusAfter.tag, 'BUTTON', 'focus after a successful confirm must be a button, not BODY');
      assert.equal(focusAfter.steer, queuedId, 'focus must land on the rerendered Steer button of this prompt');
      assert.equal(focusAfter.originalConnected, false, 'the old Steer button must be detached by the queue rerender');
      assert.equal(focusAfter.sameAsOriginal, false, 'focus must be on the NEW button, not the detached old one');
      assert.equal(steerPosts.length, 1, 'exactly one explicit confirm POST reached the Steer route');
      const prompt = await api('GET', `/api/v1/prompts/${queuedId}?projectId=${projectId}`);
      assert.equal(prompt.status, 200);
      assert.equal(prompt.body.version, 2, 'only the one explicit confirm changed the prompt');
      assert.match(prompt.body.prompt_text, /\[Owner steer guidance\] rev 2/);

      // Prior-noted residual (w592 doc §6.3): the 1.8s queue poll re-renders
      // #v3-queue-ui and may drop this focus again. Measure (do not fail) it.
      await sleep(2300);
      const focusAfterPoll = await page.evaluate(() => ({
        tag: document.activeElement?.tagName ?? null,
        steer: document.activeElement?.getAttribute?.('data-queue-steer') ?? null,
      }));
      t.diagnostic(`W590-F1 focus after success: ${JSON.stringify(focusAfter)}; after the 1.8s poll (documented residual): ${JSON.stringify(focusAfterPoll)}`);

      // Escape still returns focus to the Steer opener and sends nothing.
      await page.locator(steerSelector).click();
      await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
      await page.keyboard.press('Escape');
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });
      assert.equal(steerPosts.length, 1, 'Escape must send no Steer POST');

      // "Keep without steering" (Cancel) returns focus to the same opener.
      await page.locator(steerSelector).click();
      await page.waitForSelector('.queue-steer-modal', { state: 'visible', timeout: 5000 });
      await page.locator('#queue-steer-cancel').click();
      await page.waitForSelector('#v3-modal', { state: 'hidden', timeout: 5000 });
      await page.waitForFunction((id) => document.activeElement?.getAttribute?.('data-queue-steer') === id, queuedId, { timeout: 5000 });
      assert.equal(steerPosts.length, 1, 'Keep without steering must send no Steer POST');
      assert.deepEqual(pageErrors, [], 'no page errors');
    });
  } finally {
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => server.close(res)); } catch { /* best effort */ }
    await closeRuntime(runtime);
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
  }
});

// V10 R02 / SW-592 — SW-585 owner-only account security API wired into the
// REAL createApp() with the REAL central session gate + loopback test IdP.
//
// Targeted, keychain-free: no full suite, no Keychain/SecureStore/credentials
// test is imported or run. Synthetic temp SQLite + temp dataDir only.
//
// What is real here:
//   * createApp() on a temp-file SQLite DB through every migration;
//   * the real Hono routes registered by app.js
//     (registerV7AccountSecurityRoutes(app, {db, isOwner: authIsInstanceOwner,
//     now: v7NowFn}));
//   * the real central auth gate: signed-out 401, signed-in non-owner 403,
//     owner reaches the handler, wrong method 405 + Allow;
//   * a real loopback test-IdP owner session and a signed-in non-owner session;
//   * the real account security ledger + audit rows in the temp DB.
//
// What this proves: the route is not on a public path, the owner's own status
// is readable, transitions require literal confirm:true + the observed
// expectedRevision + a fresh session, spoofed accountId/actor fields are
// rejected, a stale revision is a 409 stale-state, a stale session is a 403
// recent-auth-required with reauth guidance, and the post-transition view is
// the server's (no local epoch arithmetic is involved).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_SOURCE = readFileSync(resolve(HERE, '../src/app.js'), 'utf8');

const CLIENT_ID = '1234567890-w592r02.apps.googleusercontent.com';
const CLIENT_SECRET = 'w592-r02-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43192/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w592r02-owner', email: 'w592r02-owner@example.invalid', email_verified: true,
  name: 'W592 R02 Owner', picture: 'https://example.invalid/w592-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w592r02-second', email: 'w592r02-second@example.invalid', email_verified: true,
  name: 'W592 R02 Second', picture: 'https://example.invalid/w592-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, ownerUserId, subject, idempotencyKey) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w592-r02-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w592-r02-test-verified-identity' },
  });
}

function seedSecondAccount(runtime) {
  const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w592_second', ?, 'W592 Second Org')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w592_second', ?, 'w592-second@example.invalid', 'W592 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
  runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w592_second', 'u_w592_second', 'org_owner')").run();
  runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w592_second', 'o_w592_second', 'W592 Second Workspace')").run();
}

function makeRuntime({ dir, provider, dbFile = 'account-security-runtime.db' }) {
  return createApp({
    dbPath: join(dir, dbFile), dataDir: dir, autoStartScheduler: false,
    authTestIdp: provider,
    pluginHealthTimeoutMs: 20, pluginHealthCacheTtlMs: 0,
  });
}

async function closeRuntime(runtime) {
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
    get: (path) => call('GET', path),
    post: (path, body, headers = {}) => call('POST', path, body ?? {}, headers),
    delete: (path) => call('DELETE', path),
    put: (path, body) => call('PUT', path, body ?? {}),
  };
}

const STATUS_PATH = '/api/v1/v7/account-security/status';
const GRANT_PATH = '/api/v1/v7/account-security/consent/grant';
const WITHDRAW_PATH = '/api/v1/v7/account-security/consent/withdraw';
const REVOKE_PATH = '/api/v1/v7/account-security/revoke';
const DELETE_PATH = '/api/v1/v7/account-security/delete';

async function withAccountSecurityRuntime(run) {
  const provider = await startIdp();
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w592-r02-'));
      let runtime = makeRuntime({ dir, provider });
      try {
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w592-r02-link-owner');
        seedSecondAccount(runtime);
        await linkIdentity(runtime, 'u_w592_second', SECOND_USER.sub, 'w592-r02-link-second');
        const owner = await signIn(runtime.app);
        const second = await signIn(runtime.app, { params: { test_user: '1' } });
        const ctx = {
          dir, provider, ownerCookie: owner.cookie, secondCookie: second.cookie,
          get runtime() { return runtime; },
          owner: () => apiFor(runtime.app, owner.cookie),
          second: () => apiFor(runtime.app, second.cookie),
          anon: () => apiFor(runtime.app, null),
        };
        return await run(ctx);
      } finally {
        await closeRuntime(runtime);
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  } finally {
    await provider.close();
  }
}

test('SW-592 wired route: no public path — signed-out 401, signed-in non-owner 403, wrong method 405+Allow; owner GET status is the real ledger view', async () => {
  // Static: the app registers the wiring with the owner test + server clock and
  // does NOT add the path to an auth public allow-list.
  assert.ok(APP_SOURCE.includes('registerV7AccountSecurityRoutes(app, { db, isOwner: authIsInstanceOwner, now: v7NowFn })'),
    'app.js must register the account security routes with the verified owner test and v7 clock');
  const publicBlock = APP_SOURCE.slice(APP_SOURCE.indexOf('const authPublicApiPaths = new Set(['), APP_SOURCE.indexOf('const authGateDeny ='));
  assert.equal(publicBlock.includes('account-security'), false, 'account security must not be added to any auth public allow-list');

  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const second = ctx.second();
    const anon = ctx.anon();

    for (const [method, path] of [['GET', STATUS_PATH], ['POST', GRANT_PATH], ['POST', WITHDRAW_PATH], ['POST', REVOKE_PATH], ['POST', DELETE_PATH]]) {
      const res = await anon.raw(method, path, method === 'POST' ? { confirm: true, expectedRevision: 1 } : undefined);
      assert.equal(res.status, 401, `${method} ${path} must require a session`);
      assert.equal(res.body.code, 'auth/not-signed-in');
    }

    const nonOwnerStatus = await second.get(STATUS_PATH);
    assert.equal(nonOwnerStatus.status, 403, 'signed-in non-owner must be denied by the owner-only gate');
    assert.equal(nonOwnerStatus.body.code, 'authz/route-not-wired');
    const nonOwnerGrant = await second.post(GRANT_PATH, { confirm: true, expectedRevision: 1 });
    assert.equal(nonOwnerGrant.status, 403);
    assert.equal(JSON.stringify(nonOwnerGrant.body).includes('acc_'), false, 'no ledger view is leaked to a non-owner');

    const status = await owner.get(STATUS_PATH);
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.schema, 'shall.v7AccountSecurity.v1');
    assert.equal(status.body.ownerOnly, true);
    assert.equal(status.body.readOnly, true);
    assert.equal(status.body.operation, 'status');
    assert.equal(status.body.state.lifecycleState, 'active');
    assert.equal(status.body.state.consentState, 'not_recorded');
    assert.equal(status.body.state.consentEpoch, 0);
    assert.equal(status.body.state.revocationEpoch, 0);
    assert.equal(Number.isSafeInteger(status.body.state.revision), true);
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.equal(JSON.stringify(status.body).includes('token'), false, 'no session token is echoed');

    // GET status must not write anything.
    const before = ctx.runtime.db.prepare('SELECT revision, consent_state, consent_epoch, revocation_epoch FROM shall_account_security_state').get();
    const again = await owner.get(STATUS_PATH);
    assert.equal(again.status, 200);
    const after = ctx.runtime.db.prepare('SELECT revision, consent_state, consent_epoch, revocation_epoch FROM shall_account_security_state').get();
    assert.deepEqual(after, before, 'status read is read-only');

    // Owner wrong method reaches the handler's explicit 405 with Allow.
    const wrongStatusMethod = await owner.put(STATUS_PATH, {});
    assert.equal(wrongStatusMethod.status, 405, JSON.stringify(wrongStatusMethod.body));
    assert.equal(wrongStatusMethod.body.code, 'account-security/method-not-allowed');
    assert.equal(wrongStatusMethod.body.allow, 'GET');
    assert.equal(String(wrongStatusMethod.headers.get('allow')).toUpperCase(), 'GET');

    const wrongGrantMethod = await owner.get(GRANT_PATH);
    assert.equal(wrongGrantMethod.status, 405, JSON.stringify(wrongGrantMethod.body));
    assert.equal(wrongGrantMethod.body.code, 'account-security/method-not-allowed');
    assert.equal(wrongGrantMethod.body.allow, 'POST');
    assert.equal(String(wrongGrantMethod.headers.get('allow')).toUpperCase(), 'POST');
  });
});

test('SW-592 wired route: owner grant → withdraw → re-grant over real HTTP with confirm:true, rendered expectedRevision and commandId; spoof fields refused; stale-state 409; recent-auth-required 403 + reauth guidance', async () => {
  await withAccountSecurityRuntime(async (ctx) => {
    const owner = ctx.owner();
    const status0 = await owner.get(STATUS_PATH);
    assert.equal(status0.status, 200);
    let revision = status0.body.state.revision;
    assert.equal(status0.body.capabilities.grantConsent, true);
    assert.equal(status0.body.requirements.recentAuthSatisfied, true, 'a fresh loopback session satisfies recent auth');

    // Spoof / unknown body keys are rejected: the request can never select an
    // account or actor.
    for (const extra of [{ accountId: 'acc_other' }, { actor: 'owner:someone-else' }, { ownerId: 'u_other' }, { epoch: 5 }, { reason: 'x' }]) {
      const bad = await owner.post(GRANT_PATH, { confirm: true, expectedRevision: revision, ...extra });
      assert.equal(bad.status, 400, JSON.stringify(bad.body));
      assert.equal(bad.body.code, 'account-security/invalid-input');
    }

    // Literal confirm:true is required.
    const noConfirm = await owner.post(GRANT_PATH, { expectedRevision: revision });
    assert.equal(noConfirm.status, 409);
    assert.equal(noConfirm.body.code, 'account-security/confirmation-required');
    const stringConfirm = await owner.post(GRANT_PATH, { confirm: 'true', expectedRevision: revision });
    assert.equal(stringConfirm.status, 409);
    assert.equal(stringConfirm.body.code, 'account-security/confirmation-required');

    // Explicit grant with the rendered revision + a stable commandId.
    const grantBody = { confirm: true, expectedRevision: revision, commandId: 'w592-r02-http-grant-1' };
    const granted = await owner.post(GRANT_PATH, grantBody);
    assert.equal(granted.status, 200, JSON.stringify(granted.body));
    assert.equal(granted.body.applied, true);
    assert.equal(granted.body.idempotent, false);
    assert.equal(granted.body.action, 'consent_granted');
    assert.equal(granted.body.state.consentState, 'granted');
    assert.equal(granted.body.epochs.consent, 1);
    assert.equal(granted.body.capabilities.grantConsent, false);
    assert.equal(granted.body.capabilities.withdrawConsent, true);
    assert.equal(granted.body.audit.entries[0].action, 'consent_granted');
    revision = granted.body.state.revision;

    // Replaying the same commandId + action is durable and writes nothing new.
    const replay = await owner.post(GRANT_PATH, grantBody);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.applied, false);
    assert.equal(replay.body.state.revision, revision, 'idempotent replay does not advance the revision');
    const auditCountAfterReplay = ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c;

    // Same commandId for a different action is a command conflict.
    const conflicting = await owner.post(WITHDRAW_PATH, { confirm: true, expectedRevision: revision, commandId: 'w592-r02-http-grant-1' });
    assert.equal(conflicting.status, 409);
    assert.equal(conflicting.body.code, 'account-security/command-conflict');

    // Stale expectedRevision: nothing is written.
    const stale = await owner.post(WITHDRAW_PATH, { confirm: true, expectedRevision: revision - 1, commandId: 'w592-r02-http-withdraw-stale' });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'account-security/stale-state');
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c, auditCountAfterReplay, 'a stale attempt writes nothing');

    // Withdraw with the refreshed revision.
    const withdrawn = await owner.post(WITHDRAW_PATH, { confirm: true, expectedRevision: revision, commandId: 'w592-r02-http-withdraw-1' });
    assert.equal(withdrawn.status, 200, JSON.stringify(withdrawn.body));
    assert.equal(withdrawn.body.action, 'consent_withdrawn');
    assert.equal(withdrawn.body.epochs.consent, 2);
    assert.equal(withdrawn.body.epochs.revocation, 1);
    assert.equal(withdrawn.body.capabilities.grantConsent, true);
    assert.equal(withdrawn.body.capabilities.withdrawConsent, false);
    assert.ok(withdrawn.body.revoked.includes(`consent:withdrawn:${withdrawn.body.accountId}:1`));
    revision = withdrawn.body.state.revision;

    const regrant = await owner.post(GRANT_PATH, { confirm: true, expectedRevision: revision, commandId: 'w592-r02-http-grant-2' });
    assert.equal(regrant.status, 200, JSON.stringify(regrant.body));
    assert.equal(regrant.body.epochs.consent, 3);
    revision = regrant.body.state.revision;

    // A stale session: status still reads, but a mutation is 403 recent-auth-
    // required with the repo's reauth guidance and writes nothing.
    ctx.runtime.db.prepare('UPDATE shall_account_sessions SET created_at = ? WHERE account_id = (SELECT id FROM shall_accounts WHERE user_id = ?)')
      .run('2026-01-01T00:00:00.000Z', ctx.runtime.bootstrap.owner.id);
    const staleSessionStatus = await owner.get(STATUS_PATH);
    assert.equal(staleSessionStatus.status, 200);
    assert.equal(staleSessionStatus.body.requirements.recentAuthSatisfied, false);
    assert.deepEqual(staleSessionStatus.body.reauth, { start: '/api/v1/auth/google/start', intent: 'reauth' });
    const auditBeforeStale = ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c;
    const staleAuth = await owner.post(WITHDRAW_PATH, { confirm: true, expectedRevision: revision, commandId: 'w592-r02-http-withdraw-stale-auth' });
    assert.equal(staleAuth.status, 403, JSON.stringify(staleAuth.body));
    assert.equal(staleAuth.body.code, 'account-security/recent-auth-required');
    assert.deepEqual(staleAuth.body.reauth, { start: '/api/v1/auth/google/start', intent: 'reauth' });
    assert.equal(ctx.runtime.db.prepare('SELECT COUNT(*) AS c FROM shall_account_security_audit').get().c, auditBeforeStale, 'a recent-auth refusal writes nothing');
  });
});

test('SW-592 wired route: terminal revoke and delete return the server post-transition view; the terminal session is then refused (403) and no further action is possible', async () => {
  for (const [label, path, action, lifecycle] of [
    ['revoke', REVOKE_PATH, 'account_revoked', 'revoked'],
    ['delete', DELETE_PATH, 'account_deleted', 'deleted'],
  ]) {
    await withAccountSecurityRuntime(async (ctx) => {
      const owner = ctx.owner();
      const status0 = await owner.get(STATUS_PATH);
      assert.equal(status0.status, 200);
      const revision = status0.body.state.revision;
      assert.equal(status0.body.capabilities[label], true);
      const res = await owner.post(path, { confirm: true, expectedRevision: revision, commandId: `w592-r02-http-${label}` });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.action, action);
      assert.equal(res.body.state.lifecycleState, lifecycle);
      assert.equal(res.body.terminal, true);
      assert.equal(res.body.epochs.revocation, 1);
      assert.equal(res.body.capabilities.grantConsent, false);
      assert.equal(res.body.capabilities.withdrawConsent, false);
      assert.equal(res.body.audit.entries[0].action, action);

      // The verified session resolves through the account security ledger; a
      // terminal lifecycle is refused by the gate on the next request (403),
      // so the post-transition view above is the last owner-visible state.
      const after = await owner.get(STATUS_PATH);
      assert.equal(after.status, 403, `${label}: a terminal account session must not keep reading live state`);
    });
  }
});

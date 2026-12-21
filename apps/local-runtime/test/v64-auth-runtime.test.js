// V6.4 §4/§5 — runtime auth slice tests: Google OIDC sign-in → first-party
// revocable session. The loopback test IdP is imported HERE only (never by
// runtime/release code) and requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { AccountMigrationService, hashAccountToken } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w46test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w46-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43126/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-0001', email: 'owner@example.invalid', email_verified: true,
  name: 'Owner Person', picture: 'https://example.invalid/owner.png',
});
// Same email as the owner, different stable subject: email must never link.
const OTHER_USER = Object.freeze({
  sub: 'google-sub-other-0002', email: 'owner@example.invalid', email_verified: true,
  name: 'Other Person', picture: 'https://example.invalid/other.png',
});

// Every auth-relevant env key is reset to "unset" for the duration of a test and
// restored afterwards, so ambient shell configuration cannot leak into a case.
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

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp(options = {}) {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, OTHER_USER], issuer: ISSUER, ...options,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return {
      value: pair.slice(eq + 1).trim(),
      attributes: rest.map((part) => part.trim()).filter(Boolean),
      raw: line,
    };
  }
  return null;
}

function hasAttribute(cookie, pattern) {
  return Boolean(cookie) && cookie.attributes.some((part) => pattern.test(part));
}

function postJson(app, path, body, headers = {}) {
  return app.request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });
}

function getWithCookie(app, path, cookie) {
  return app.request(`http://localhost${path}`, cookie ? { headers: { cookie } } : undefined);
}

function callbackRequest(app, callbackUrl, bindingValue) {
  const init = bindingValue ? { headers: { cookie: `shall_auth_binding=${bindingValue}` } } : undefined;
  return app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, init);
}

async function beginAttempt(app, { returnTo = '/v3' } = {}) {
  const startRes = await postJson(app, '/api/v1/auth/google/start', { returnTo });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  return { startRes, started, binding };
}

async function authorizeAtProvider(started, params = {}) {
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  return new URL(response.headers.get('location'));
}

async function signIn(app, { params = {}, returnTo = '/v3' } = {}) {
  const attempt = await beginAttempt(app, { returnTo });
  const callbackUrl = await authorizeAtProvider(attempt.started, params);
  const callbackRes = await callbackRequest(app, callbackUrl, attempt.binding.value);
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { ...attempt, callbackUrl, callbackRes, session, cookie: `shall_web_session=${session.value}` };
}

async function linkOwnerIdentity(runtime, { subject, issuer = ISSUER } = {}) {
  const identity = subject ?? OWNER_USER.sub;
  const service = new AccountMigrationService(runtime.db, {
    // The runtime never receives an owner proof or confirmation from a request;
    // this test-only verifier stands in for the explicit migration verifier.
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w46-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId: runtime.bootstrap.owner.id, issuer, subject: identity,
    idempotencyKey: `w46-link-${identity}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w46-test-verified-identity' },
  });
}

function allTableRows(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
  const out = {};
  for (const { name } of tables) {
    try { out[name] = db.prepare(`SELECT * FROM "${String(name).replace(/"/g, '""')}"`).all(); }
    catch { /* virtual/shadow table shape not needed for the plaintext scan */ }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Unconfigured/legacy behavior
// ---------------------------------------------------------------------------

test('V6.4 auth: unconfigured runtime reports status, refuses sign-in and keeps legacy local behavior', async () => {
  await withAuthEnv({}, async () => {
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
    try {
      const statusRes = await runtime.app.request('http://localhost/api/v1/auth/status');
      assert.equal(statusRes.status, 200);
      assert.match(statusRes.headers.get('cache-control') ?? '', /no-store/);
      assert.deepEqual(await statusRes.json(), { configured: false, testMode: false, signedIn: false });
      assert.equal(setCookieInfo(statusRes, 'shall_web_session'), null);

      const start = await postJson(runtime.app, '/api/v1/auth/google/start', {});
      assert.equal(start.status, 503);
      assert.equal((await start.json()).code, 'auth/not-configured');
      assert.equal(setCookieInfo(start, 'shall_auth_binding'), null);

      const callback = await runtime.app.request('http://localhost/api/v1/auth/google/callback?code=x&state=y');
      assert.equal(callback.status, 503);
      assert.equal((await callback.json()).code, 'auth/not-configured');

      const me = await runtime.app.request('http://localhost/api/v1/auth/me');
      assert.equal(me.status, 401);
      assert.equal((await me.json()).code, 'auth/not-signed-in');

      const logout = await postJson(runtime.app, '/api/v1/auth/logout', {});
      assert.equal(logout.status, 200);
      assert.deepEqual(await logout.json(), { ok: true, signedIn: false });
      assert.equal(setCookieInfo(logout, 'shall_web_session')?.value, '');

      // Legacy local behavior is untouched: no session is required for the
      // existing bootstrap-owner data routes, which still answer as before.
      const summary = await runtime.app.request('http://localhost/api/v1/state/summary');
      assert.equal(summary.status, 200);
      assert.equal((await summary.json()).owner.email, runtime.bootstrap.owner.email);
      const projects = await runtime.app.request('http://localhost/api/v1/projects');
      assert.equal(projects.status, 200);
    } finally { runtime.db.close(); }
  });
});

test('V6.4 auth: self-asserted owner/role headers are rejected; static API token exempts only auth routes', async () => {
  await withAuthEnv({}, async () => {
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
    try {
      for (const [header, value] of [
        ['x-shall-owner-id', 'acc_victim'], ['x-shall-role', 'org_owner'], ['x-shall-roles', 'org_owner'],
        ['x-user-id', 'u_victim'], ['x-forwarded-user', 'owner@example.invalid'], ['remote-user', 'owner'],
      ]) {
        for (const path of ['/api/v1/state/summary', '/api/v1/auth/status', '/api/v1/projects']) {
          const forged = await runtime.app.request(`http://localhost${path}`, { headers: { [header]: value } });
          assert.equal(forged.status, 400, `${header} on ${path}`);
          const body = await forged.json();
          assert.equal(body.code, 'principal/self-asserted-identity');
        }
      }
      // A benign header is not misclassified.
      assert.equal((await runtime.app.request('http://localhost/api/v1/state/summary', { headers: { 'x-request-id': 'req-1' } })).status, 200);

      await withAuthEnv({ SHALL_API_TOKEN: 'w46-static-token' }, async () => {
        // The middleware reads SHALL_API_TOKEN per request, like the existing fence.
        assert.equal((await runtime.app.request('http://localhost/api/v1/state/summary')).status, 401);
        assert.equal((await runtime.app.request('http://localhost/api/v1/state/summary', { headers: { authorization: 'Bearer w46-static-token' } })).status, 200);
        const statusRes = await runtime.app.request('http://localhost/api/v1/auth/status');
        assert.equal(statusRes.status, 200);
        const meRes = await runtime.app.request('http://localhost/api/v1/auth/me');
        assert.equal(meRes.status, 401);
        assert.equal((await meRes.json()).code, 'auth/not-signed-in');
      });
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// Test-only loopback IdP gate
// ---------------------------------------------------------------------------

test('V6.4 auth: loopback test IdP requires SHALL_AUTH_TEST_IDP=1 plus a non-production isolated test data env', async () => {
  const provider = await startIdp();
  const base = googleEnv(provider);
  try {
    const cases = [
      { name: 'no SHALL_AUTH_TEST_IDP', extra: { SHALL_AUTH_TEST_DATA: '1' }, testMode: false },
      { name: 'no SHALL_AUTH_TEST_DATA', extra: { SHALL_AUTH_TEST_IDP: '1' }, testMode: false },
      { name: 'NODE_ENV=production', extra: { SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1', NODE_ENV: 'production' }, testMode: false },
      { name: 'SHALL_CHANNEL=stable', extra: { SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1', SHALL_CHANNEL: 'stable' }, testMode: false },
      { name: 'SHALL_RELEASE=1', extra: { SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1', SHALL_RELEASE: '1' }, testMode: false },
      { name: 'both flags in a non-production test env', extra: { SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, testMode: true },
    ];
    for (const testCase of cases) {
      await withAuthEnv({ ...base, ...testCase.extra }, async () => {
        const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
        try {
          const status = await (await runtime.app.request('http://localhost/api/v1/auth/status')).json();
          assert.equal(status.configured, true, testCase.name);
          assert.equal(status.testMode, testCase.testMode, testCase.name);
          assert.equal(JSON.stringify(status).includes(CLIENT_SECRET), false, testCase.name);
          const startRes = await postJson(runtime.app, '/api/v1/auth/google/start', {});
          assert.equal(startRes.status, 200, testCase.name);
          const started = await startRes.json();
          if (testCase.testMode) {
            assert.ok(started.authorizationUrl.startsWith(provider.authorizationEndpoint), testCase.name);
          } else {
            // Without the full gate the real Google endpoint is used even though
            // a test provider object was handed to createApp.
            assert.match(started.authorizationUrl, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/, testCase.name);
          }
        } finally { runtime.db.close(); }
      });
    }
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// Full happy path
// ---------------------------------------------------------------------------

test('V6.4 auth: full start → loopback IdP → callback → me → logout; only a session-token hash is stored', async () => {
  const provider = await startIdp();
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      const linked = await linkOwnerIdentity(runtime, { subject: OWNER_USER.sub });
      assert.equal(linked.identity.subject, OWNER_USER.sub);

      assert.deepEqual(await (await runtime.app.request('http://localhost/api/v1/auth/status')).json(),
        { configured: true, testMode: true, signedIn: false });

      const { startRes, started, binding } = await beginAttempt(runtime.app, { returnTo: '/v3' });
      const authUrl = new URL(started.authorizationUrl);
      assert.equal(authUrl.origin + authUrl.pathname, provider.authorizationEndpoint);
      assert.equal(authUrl.searchParams.get('client_id'), CLIENT_ID);
      assert.equal(authUrl.searchParams.get('redirect_uri'), REDIRECT_URI);
      assert.equal(authUrl.searchParams.get('response_type'), 'code');
      assert.equal(authUrl.searchParams.get('scope'), 'openid email profile');
      assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256');
      assert.ok((authUrl.searchParams.get('state') ?? '').length >= 32);
      assert.ok((authUrl.searchParams.get('nonce') ?? '').length >= 32);
      assert.ok((authUrl.searchParams.get('code_challenge') ?? '').length >= 43);
      assert.equal(authUrl.searchParams.has('access_type'), false);
      assert.equal(authUrl.searchParams.has('offline_access'), false);
      assert.equal(JSON.stringify(started).includes('code_verifier'), false);
      assert.equal(JSON.stringify(started).includes('codeVerifier'), false);
      assert.equal(JSON.stringify(started).includes(CLIENT_SECRET), false);
      assert.equal(started.expiresAt, new Date(Date.parse(started.expiresAt)).toISOString());
      assert.equal(Date.parse(started.expiresAt) - Date.now() > 60_000, true);

      assert.ok(binding.value.length >= 32);
      assert.equal(hasAttribute(binding, /^HttpOnly$/i), true);
      assert.equal(hasAttribute(binding, /^SameSite=Lax$/i), true);
      assert.equal(hasAttribute(binding, /^Path=\/api\/v1\/auth$/i), true);
      assert.equal(hasAttribute(binding, /^Max-Age=\d+$/i), true);
      assert.equal(hasAttribute(binding, /^Secure$/i), false);

      const callbackUrl = await authorizeAtProvider(started);
      assert.equal(callbackUrl.origin + callbackUrl.pathname, REDIRECT_URI);
      assert.equal(callbackUrl.searchParams.get('state'), authUrl.searchParams.get('state'));
      assert.ok(callbackUrl.searchParams.get('code'));
      const callbackRes = await callbackRequest(runtime.app, callbackUrl, binding.value);
      assert.equal(callbackRes.status, 302, await callbackRes.clone().text());
      assert.equal(callbackRes.headers.get('location'), '/v3');
      assert.equal(callbackRes.headers.get('cache-control'), 'no-store');
      const session = setCookieInfo(callbackRes, 'shall_web_session');
      assert.ok(session && session.value.length >= 32);
      assert.equal(hasAttribute(session, /^HttpOnly$/i), true);
      assert.equal(hasAttribute(session, /^SameSite=Strict$/i), true);
      assert.equal(hasAttribute(session, /^Path=\/$/i), true);
      const maxAge = Number(session.attributes.find((part) => /^Max-Age=/i.test(part))?.split('=')[1]);
      assert.ok(maxAge > 0 && maxAge <= 12 * 60 * 60);
      const clearedBinding = setCookieInfo(callbackRes, 'shall_auth_binding');
      assert.ok(clearedBinding && clearedBinding.value === '' && hasAttribute(clearedBinding, /^Max-Age=0$/i));
      const cookie = `shall_web_session=${session.value}`;

      const meRes = await getWithCookie(runtime.app, '/api/v1/auth/me', cookie);
      assert.equal(meRes.status, 200);
      assert.equal(meRes.headers.get('cache-control'), 'no-store');
      const me = await meRes.json();
      assert.equal(me.signedIn, true);
      assert.equal(me.principal.accountId, linked.account.id);
      assert.equal(me.principal.userId, runtime.bootstrap.owner.id);
      assert.equal(me.principal.isOwner, true);
      assert.ok(me.principal.roles.includes('org_owner'));
      assert.equal(me.identity.provider, 'google');
      assert.equal(me.identity.subject, OWNER_USER.sub);
      assert.equal(me.identity.issuer, ISSUER);
      assert.equal(JSON.stringify(me).includes(session.value), false);
      assert.equal(JSON.stringify(me).includes(CLIENT_SECRET), false);

      assert.deepEqual(await (await getWithCookie(runtime.app, '/api/v1/auth/status', cookie)).json(),
        { configured: true, testMode: true, signedIn: true });

      // Hash-only storage: the row stores sha256(token), never the token itself.
      const row = runtime.db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(me.session.id);
      assert.equal(row.token_hash, hashAccountToken(session.value));
      assert.equal(row.account_id, linked.account.id);
      assert.equal(row.revoked_at, null);
      const persisted = JSON.stringify(allTableRows(runtime.db));
      assert.equal(persisted.includes(session.value), false);
      assert.equal(persisted.includes(binding.value), false);

      // Logout revokes the session row and clears the cookie.
      const logoutRes = await postJson(runtime.app, '/api/v1/auth/logout', {}, { cookie });
      assert.equal(logoutRes.status, 200);
      assert.deepEqual(await logoutRes.json(), { ok: true, signedIn: false });
      const clearedSession = setCookieInfo(logoutRes, 'shall_web_session');
      assert.ok(clearedSession && clearedSession.value === '' && hasAttribute(clearedSession, /^Max-Age=0$/i));
      assert.equal(hasAttribute(clearedSession, /^SameSite=Strict$/i), true);
      assert.equal(hasAttribute(clearedSession, /^HttpOnly$/i), true);

      const afterLogout = await getWithCookie(runtime.app, '/api/v1/auth/me', cookie);
      assert.equal(afterLogout.status, 401);
      assert.equal((await afterLogout.json()).code, 'session/revoked');
      const revokedRow = runtime.db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(me.session.id);
      assert.ok(revokedRow.revoked_at);
      assert.equal(revokedRow.revoked_reason, 'logout');
      assert.deepEqual(await (await getWithCookie(runtime.app, '/api/v1/auth/status', cookie)).json(),
        { configured: true, testMode: true, signedIn: false });

      // Replaying a consumed callback never mints another session.
      const replay = await callbackRequest(runtime.app, callbackUrl, binding.value);
      assert.equal(replay.status, 409);
      assert.equal((await replay.json()).code, 'attempt_replayed');
      assert.equal(setCookieInfo(replay, 'shall_web_session'), null);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 1);

      // Logout is idempotent with no cookie and never throws.
      const anonymousLogout = await postJson(runtime.app, '/api/v1/auth/logout', {});
      assert.equal(anonymousLogout.status, 200);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

// ---------------------------------------------------------------------------
// Cancellation / expiry / mismatch / replay
// ---------------------------------------------------------------------------

test('V6.4 auth: IdP denial cancels the attempt and no session is issued', async () => {
  const provider = await startIdp();
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      await linkOwnerIdentity(runtime);
      const { started, binding } = await beginAttempt(runtime.app);
      const callbackUrl = await authorizeAtProvider(started, { test_deny: '1' });
      assert.equal(callbackUrl.searchParams.get('error'), 'access_denied');
      assert.equal(callbackUrl.searchParams.get('state'), new URL(started.authorizationUrl).searchParams.get('state'));

      const denied = await callbackRequest(runtime.app, callbackUrl, binding.value);
      assert.equal(denied.status, 403);
      const deniedBody = await denied.json();
      assert.equal(deniedBody.code, 'authorization_denied');
      assert.equal(deniedBody.error, 'Google sign-in could not be completed');
      assert.equal(setCookieInfo(denied, 'shall_web_session'), null);
      assert.ok(hasAttribute(setCookieInfo(denied, 'shall_auth_binding'), /^Max-Age=0$/i));

      // The attempt is terminal: a code callback carrying the cancelled state
      // cannot sign in (a repeated denial URL is simply refused as denied again).
      const retryUrl = new URL(callbackUrl);
      retryUrl.searchParams.delete('error');
      retryUrl.searchParams.delete('error_description');
      retryUrl.searchParams.set('code', 'never-issued-code');
      retryUrl.searchParams.set('scope', 'openid email profile');
      const again = await callbackRequest(runtime.app, retryUrl, binding.value);
      assert.equal(again.status, 409);
      assert.equal((await again.json()).code, 'attempt_cancelled');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);

      // A fresh sign-in still works after the denial.
      const ok = await signIn(runtime.app);
      assert.equal(ok.callbackRes.status, 302);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

test('V6.4 auth: expired attempt and expired first-party session fail closed', async () => {
  let nowMs = Date.parse('2026-12-21T12:00:00.000Z');
  const provider = await startIdp({ clock: () => nowMs });
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider, authNow: () => nowMs });
      await linkOwnerIdentity(runtime);

      const attempt = await beginAttempt(runtime.app);
      const callbackUrl = await authorizeAtProvider(attempt.started);
      nowMs += 10 * 60 * 1000 + 1; // attempt TTL is 10 minutes (boundary is now >= expiresAt)
      const expired = await callbackRequest(runtime.app, callbackUrl, attempt.binding.value);
      assert.equal(expired.status, 410);
      assert.equal((await expired.json()).code, 'attempt_expired');
      assert.equal(setCookieInfo(expired, 'shall_web_session'), null);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);

      // A fresh attempt after the expiry still signs in with the same test clock.
      const signed = await signIn(runtime.app);
      const me = await getWithCookie(runtime.app, '/api/v1/auth/me', signed.cookie);
      assert.equal(me.status, 200);
      assert.equal((await me.json()).session.absoluteExpiresAt, new Date(nowMs + 12 * 60 * 60 * 1000).toISOString());

      nowMs += 30 * 60 * 1000 + 1; // idle TTL is 30 minutes since the last resolution
      const idleExpired = await getWithCookie(runtime.app, '/api/v1/auth/me', signed.cookie);
      assert.equal(idleExpired.status, 401);
      assert.equal((await idleExpired.json()).code, 'session/expired-idle');
      assert.ok(hasAttribute(setCookieInfo(idleExpired, 'shall_web_session'), /^Max-Age=0$/i));
      assert.deepEqual(await (await getWithCookie(runtime.app, '/api/v1/auth/status', signed.cookie)).json(),
        { configured: true, testMode: true, signedIn: false });
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

test('V6.4 auth: state and binding mismatches fail without burning the attempt; a valid retry still succeeds', async () => {
  const provider = await startIdp();
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      await linkOwnerIdentity(runtime);
      const { started, binding } = await beginAttempt(runtime.app);
      const callbackUrl = await authorizeAtProvider(started);
      const goodState = callbackUrl.searchParams.get('state');

      // Unknown / missing state.
      const wrongStateUrl = new URL(callbackUrl);
      wrongStateUrl.searchParams.set('state', 'definitely-not-a-real-state');
      const wrongState = await callbackRequest(runtime.app, wrongStateUrl, binding.value);
      assert.equal(wrongState.status, 400);
      assert.equal((await wrongState.json()).code, 'state_mismatch');
      assert.equal(setCookieInfo(wrongState, 'shall_web_session'), null);

      const noStateUrl = new URL(callbackUrl);
      noStateUrl.searchParams.delete('state');
      const noState = await callbackRequest(runtime.app, noStateUrl, binding.value);
      assert.equal(noState.status, 400);
      assert.equal((await noState.json()).code, 'missing_state');

      // Wrong browser binding and missing binding both fail closed.
      const wrongBinding = await callbackRequest(runtime.app, callbackUrl, 'wrong-browser-binding-value');
      assert.equal(wrongBinding.status, 400);
      assert.equal((await wrongBinding.json()).code, 'callback_binding_mismatch');
      const missingBinding = await callbackRequest(runtime.app, callbackUrl, null);
      assert.equal(missingBinding.status, 400);
      assert.equal((await missingBinding.json()).code, 'callback_binding_mismatch');
      assert.equal(setCookieInfo(missingBinding, 'shall_web_session'), null);

      // Tampered scope fails parsing and the attempt is still usable.
      const badScopeUrl = new URL(callbackUrl);
      badScopeUrl.searchParams.set('scope', 'openid email profile offline_access');
      const badScope = await callbackRequest(runtime.app, badScopeUrl, binding.value);
      assert.equal(badScope.status, 400);
      assert.equal((await badScope.json()).code, 'offline_access_not_allowed');

      // A duplicate query parameter is refused without consuming the attempt.
      const duplicate = await runtime.app.request(
        `http://localhost${callbackUrl.pathname}${callbackUrl.search}&state=${encodeURIComponent(goodState)}`,
        { headers: { cookie: `shall_auth_binding=${binding.value}` } },
      );
      assert.equal(duplicate.status, 400);
      assert.equal((await duplicate.json()).code, 'duplicate_parameter');

      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);

      // Still pending → the original callback + binding completes exactly once.
      const good = await callbackRequest(runtime.app, callbackUrl, binding.value);
      assert.equal(good.status, 302);
      assert.equal(good.headers.get('location'), '/v3');
      const session = setCookieInfo(good, 'shall_web_session');
      assert.ok(session);

      // Replaying right after consumption is refused; the session still exists.
      const replay = await callbackRequest(runtime.app, callbackUrl, binding.value);
      assert.equal(replay.status, 409);
      assert.equal((await replay.json()).code, 'attempt_replayed');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 1);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', `shall_web_session=${session.value}`)).status, 200);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

// ---------------------------------------------------------------------------
// Injected verifier/exchange + claim checks
// ---------------------------------------------------------------------------

test('V6.4 auth: injected code exchange/verifier are used; nonce, expiry and signature failures never sign in', async () => {
  const provider = await startIdp();
  let runtime;
  let nonce = null;
  let tokenClaims = {};
  let rejectSignature = false;
  const exchangeCalls = [];
  let verifierCalls = 0;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({
        dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider,
        authExchangeCode: async (args) => {
          exchangeCalls.push(args);
          return { idToken: provider.signTestIdToken({ nonce, ...tokenClaims }) };
        },
        authVerifySignature: async (args) => {
          verifierCalls += 1;
          if (rejectSignature) return false;
          return provider.verifySignature(args);
        },
      });
      await linkOwnerIdentity(runtime);

      const attempt = await beginAttempt(runtime.app);
      nonce = new URL(attempt.started.authorizationUrl).searchParams.get('nonce');
      const callbackUrl = await authorizeAtProvider(attempt.started);
      const good = await callbackRequest(runtime.app, callbackUrl, attempt.binding.value);
      assert.equal(good.status, 302);
      assert.ok(setCookieInfo(good, 'shall_web_session'));
      assert.equal(exchangeCalls.length, 1);
      assert.equal(exchangeCalls[0].clientId, CLIENT_ID);
      assert.equal(exchangeCalls[0].clientSecret, CLIENT_SECRET);
      assert.equal(exchangeCalls[0].redirectUri, REDIRECT_URI);
      assert.equal(exchangeCalls[0].tokenEndpoint, provider.tokenEndpoint);
      assert.equal(exchangeCalls[0].code, callbackUrl.searchParams.get('code'));
      assert.ok(exchangeCalls[0].codeVerifier.length >= 43);
      assert.ok(!JSON.stringify(exchangeCalls[0]).includes('code_challenge'));
      assert.ok(verifierCalls >= 1);

      // Wrong nonce claim → rejected and no session minted.
      const wrongNonce = await beginAttempt(runtime.app);
      nonce = new URL(wrongNonce.started.authorizationUrl).searchParams.get('nonce');
      tokenClaims = { nonce: 'not-the-attempt-nonce' };
      const wrongNonceUrl = await authorizeAtProvider(wrongNonce.started);
      const wrongNonceRes = await callbackRequest(runtime.app, wrongNonceUrl, wrongNonce.binding.value);
      assert.equal(wrongNonceRes.status, 401);
      assert.equal((await wrongNonceRes.json()).code, 'id_token_nonce_mismatch');
      assert.equal(setCookieInfo(wrongNonceRes, 'shall_web_session'), null);

      // Expired ID token → rejected.
      tokenClaims = {};
      const expired = await beginAttempt(runtime.app);
      nonce = new URL(expired.started.authorizationUrl).searchParams.get('nonce');
      tokenClaims = { exp: Math.floor(Date.now() / 1000) - 10 };
      const expiredUrl = await authorizeAtProvider(expired.started);
      const expiredRes = await callbackRequest(runtime.app, expiredUrl, expired.binding.value);
      assert.equal(expiredRes.status, 401);
      assert.equal((await expiredRes.json()).code, 'id_token_expired');
      assert.equal(setCookieInfo(expiredRes, 'shall_web_session'), null);

      // Wrong audience → rejected.
      tokenClaims = {};
      const wrongAud = await beginAttempt(runtime.app);
      nonce = new URL(wrongAud.started.authorizationUrl).searchParams.get('nonce');
      tokenClaims = { aud: 'someone-else.apps.googleusercontent.com' };
      const wrongAudUrl = await authorizeAtProvider(wrongAud.started);
      const wrongAudRes = await callbackRequest(runtime.app, wrongAudUrl, wrongAud.binding.value);
      assert.equal(wrongAudRes.status, 401);
      assert.equal((await wrongAudRes.json()).code, 'id_token_audience_invalid');

      // A signature the injected verifier rejects → no session is minted.
      tokenClaims = {};
      const badSigAttempt = await beginAttempt(runtime.app);
      nonce = new URL(badSigAttempt.started.authorizationUrl).searchParams.get('nonce');
      rejectSignature = true;
      const badSigUrl = await authorizeAtProvider(badSigAttempt.started);
      const badSigRes = await callbackRequest(runtime.app, badSigUrl, badSigAttempt.binding.value);
      rejectSignature = false;
      assert.equal(badSigRes.status, 401);
      assert.equal((await badSigRes.json()).code, 'id_token_signature_invalid');
      assert.equal(setCookieInfo(badSigRes, 'shall_web_session'), null);

      assert.ok(verifierCalls >= 2);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 1);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

// ---------------------------------------------------------------------------
// Start endpoint input safety
// ---------------------------------------------------------------------------

test('V6.4 auth: start refuses open redirect targets and malformed bodies; every attempt gets fresh state/nonce', async () => {
  const provider = await startIdp();
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      for (const returnTo of ['https://evil.example/', '//evil.example/', '/v3/../admin', 'javascript:alert(1)', '/v3#frag']) {
        const denied = await postJson(runtime.app, '/api/v1/auth/google/start', { returnTo });
        assert.equal(denied.status, 400, returnTo);
        assert.equal((await denied.json()).code, 'return_target_not_allowed', returnTo);
        assert.equal(setCookieInfo(denied, 'shall_auth_binding'), null, returnTo);
      }
      const malformed = await runtime.app.request('http://localhost/api/v1/auth/google/start', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not-json',
      });
      assert.equal(malformed.status, 400);
      assert.equal((await malformed.json()).code, 'auth/invalid-request');
      const arrayBody = await runtime.app.request('http://localhost/api/v1/auth/google/start', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: '[]',
      });
      assert.equal(arrayBody.status, 400);
      assert.equal((await arrayBody.json()).code, 'auth/invalid-request');

      const first = await beginAttempt(runtime.app);
      const second = await beginAttempt(runtime.app);
      const firstUrl = new URL(first.started.authorizationUrl);
      const secondUrl = new URL(second.started.authorizationUrl);
      assert.notEqual(firstUrl.searchParams.get('state'), secondUrl.searchParams.get('state'));
      assert.notEqual(firstUrl.searchParams.get('nonce'), secondUrl.searchParams.get('nonce'));
      assert.notEqual(firstUrl.searchParams.get('code_challenge'), secondUrl.searchParams.get('code_challenge'));
      assert.notEqual(first.binding.value, second.binding.value);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

// ---------------------------------------------------------------------------
// Account linking rules
// ---------------------------------------------------------------------------

test('V6.4 auth: unknown Google identity is refused — no email auto-link, no auto-created account or admin', async () => {
  const provider = await startIdp();
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      const before = {
        users: runtime.db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
        accounts: runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n,
        identities: runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n,
        owners: runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_account_membership_roles WHERE role = 'org_owner'").get().n,
      };
      // The SECOND test user has the same verified email as the owner but a
      // different stable subject. Email verification must never link accounts.
      const attempt = await beginAttempt(runtime.app);
      const callbackUrl = await authorizeAtProvider(attempt.started, { test_user: '1' });
      const refused = await callbackRequest(runtime.app, callbackUrl, attempt.binding.value);
      assert.equal(refused.status, 403);
      const body = await refused.json();
      assert.equal(body.code, 'auth/identity-not-linked');
      assert.match(body.error, /not linked/i);
      assert.equal(setCookieInfo(refused, 'shall_web_session'), null);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities').get().n, before.identities);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_accounts').get().n, before.accounts);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_account_membership_roles WHERE role = 'org_owner'").get().n, before.owners);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, before.users);

      // After the owner explicitly links the verified identity (proof driven,
      // out of band), sign-in for the same subject succeeds.
      await linkOwnerIdentity(runtime, { subject: OWNER_USER.sub });
      const signed = await signIn(runtime.app, { params: { test_user: '0' } });
      const me = await (await getWithCookie(runtime.app, '/api/v1/auth/me', signed.cookie)).json();
      assert.equal(me.principal.userId, runtime.bootstrap.owner.id);
      assert.equal(me.identity.subject, OWNER_USER.sub);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

// ---------------------------------------------------------------------------
// Secure cookie configuration
// ---------------------------------------------------------------------------

test('V6.4 auth: Secure cookies are emitted when SHALL_AUTH_COOKIE_SECURE=1 (and not over plain loopback http otherwise)', async () => {
  const provider = await startIdp();
  let runtime;
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1', SHALL_AUTH_COOKIE_SECURE: '1' }, async () => {
      runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      await linkOwnerIdentity(runtime);
      const { startRes, started, binding } = await beginAttempt(runtime.app);
      assert.ok(setCookieInfo(startRes, 'shall_auth_binding'));
      assert.equal(hasAttribute(binding, /^Secure$/i), true);
      assert.equal(hasAttribute(binding, /^HttpOnly$/i), true);
      const callbackUrl = await authorizeAtProvider(started);
      const callbackRes = await callbackRequest(runtime.app, callbackUrl, binding.value);
      assert.equal(callbackRes.status, 302);
      const session = setCookieInfo(callbackRes, 'shall_web_session');
      assert.ok(session);
      assert.equal(hasAttribute(session, /^Secure$/i), true);
      assert.equal(hasAttribute(session, /^HttpOnly$/i), true);
      assert.equal(hasAttribute(session, /^SameSite=Strict$/i), true);
    });
  } finally { runtime?.db.close(); await provider.close(); }
});

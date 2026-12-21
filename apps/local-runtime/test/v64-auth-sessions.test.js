// V6.4 §4/§5 — auth session lifecycle tests: sign-out everywhere, redacted
// session list + own-account revoke, server-side session lock, and re-auth via
// a fresh Google verification. The loopback test IdP is imported HERE only
// (never by runtime/release code) and requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { AccountMigrationService, hashAccountToken } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w54test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w54-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43154/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5401', email: 'w54-owner@example.invalid', email_verified: true,
  name: 'Owner FiveFour', picture: 'https://example.invalid/w54-owner.png',
});
const OTHER_USER = Object.freeze({
  sub: 'google-sub-other-5402', email: 'w54-other@example.invalid', email_verified: true,
  name: 'Other FiveFour', picture: 'https://example.invalid/w54-other.png',
});

// Reset every auth-relevant env key for the duration of a test and restore it
// afterwards, so ambient shell configuration cannot leak into a case.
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

// Create a configured, loopback-IdP-gated runtime with isolated in-memory data.
async function withRuntime(provider, run, extraOptions = {}) {
  return withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider, ...extraOptions });
    try { await run(runtime); } finally { runtime.db.close(); }
  });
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

async function beginAttempt(app, { returnTo = '/v3', body = {}, cookie } = {}) {
  const startRes = await postJson(app, '/api/v1/auth/google/start', { returnTo, ...body }, cookie ? { cookie } : {});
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

async function completeCallback(app, attempt, params = {}) {
  const callbackUrl = await authorizeAtProvider(attempt.started, params);
  const callbackRes = await callbackRequest(app, callbackUrl, attempt.binding.value);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  return {
    callbackUrl, callbackRes, session,
    cookie: session && session.value ? `shall_web_session=${session.value}` : null,
  };
}

async function signIn(app, { returnTo = '/v3', params = {}, body = {}, cookie } = {}) {
  const attempt = await beginAttempt(app, { returnTo, body, cookie });
  const result = await completeCallback(app, attempt, params);
  assert.equal(result.callbackRes.status, 302, `callback failed: ${await result.callbackRes.clone().text()}`);
  assert.ok(result.session, 'callback must set a session cookie');
  return { ...attempt, ...result };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    // Test-only verifier standing in for the explicit migration verifier.
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w54-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w54-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w54-test-verified-identity' },
  });
}

// A second legacy organization owner + its account, used to prove that
// session listing / revocation never crosses account boundaries.
function createSecondOwner(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const org = runtime.db.prepare('SELECT id FROM organizations WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1').get(owner.tenant_id);
  const userId = 'u_w54_other_owner';
  const now = new Date().toISOString();
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status, created_at)
    VALUES (?,?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w54-other-owner@example.invalid', 'Other Legacy Owner', 'org_owner', 'active', now);
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(org.id, userId, 'org_owner');
  return userId;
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

function tailOf(fullId) {
  return String(fullId).slice(-8);
}

// ---------------------------------------------------------------------------
// Sign out everywhere vs this session only
// ---------------------------------------------------------------------------

test('V6.4 auth lifecycle: logout scope:all/revokes every session of the account only; default logout ends just this session', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const secondOwner = createSecondOwner(runtime);
      await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: secondOwner });

      const ownerA = await signIn(runtime.app);
      const ownerB = await signIn(runtime.app);
      const otherC = await signIn(runtime.app, { params: { test_user: '1' } });

      const activeCount = (accountId) => runtime.db.prepare(
        'SELECT COUNT(*) AS n FROM shall_account_sessions WHERE account_id = ? AND revoked_at IS NULL',
      ).get(accountId).n;
      const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).json();
      const ownerAccountId = ownerMe.principal.accountId;
      const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', otherC.cookie)).json();
      const otherAccountId = otherMe.principal.accountId;
      assert.notEqual(ownerAccountId, otherAccountId);
      assert.equal(activeCount(ownerAccountId), 2);
      assert.equal(activeCount(otherAccountId), 1);

      // scope:'all' → AccountMigrationService.revokeAllSessions for this account.
      const logoutAll = await postJson(runtime.app, '/api/v1/auth/logout', { scope: 'all' }, { cookie: ownerA.cookie });
      assert.equal(logoutAll.status, 200);
      const logoutAllBody = await logoutAll.json();
      assert.equal(logoutAllBody.ok, true);
      assert.equal(logoutAllBody.signedIn, false);
      assert.equal(logoutAllBody.scope, 'all');
      assert.equal(logoutAllBody.everywhere, true);
      assert.equal(logoutAllBody.revokedAll, true);
      assert.equal(logoutAllBody.revokedCount, 2);
      const clearedAll = setCookieInfo(logoutAll, 'shall_web_session');
      assert.ok(clearedAll && clearedAll.value === '' && hasAttribute(clearedAll, /^Max-Age=0$/i));
      assert.equal(hasAttribute(clearedAll, /^SameSite=Strict$/i), true);
      assert.equal(hasAttribute(clearedAll, /^HttpOnly$/i), true);

      assert.equal(activeCount(ownerAccountId), 0);
      assert.equal(activeCount(otherAccountId), 1);
      // Both owner cookies are dead; the other account is untouched.
      for (const dead of [ownerA, ownerB]) {
        const me = await getWithCookie(runtime.app, '/api/v1/auth/me', dead.cookie);
        assert.equal(me.status, 401);
        assert.equal((await me.json()).code, 'session/revoked');
      }
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', otherC.cookie)).status, 200);
      const revokedOwnerRows = runtime.db.prepare(
        'SELECT revoked_reason, revoked_at FROM shall_account_sessions WHERE account_id = ? ORDER BY created_at',
      ).all(ownerAccountId);
      assert.equal(revokedOwnerRows.length, 2);
      for (const row of revokedOwnerRows) {
        assert.ok(row.revoked_at);
        assert.equal(row.revoked_reason, 'logout-all');
      }
      const otherRow = runtime.db.prepare(
        'SELECT revoked_at FROM shall_account_sessions WHERE account_id = ?',
      ).get(otherAccountId);
      assert.equal(otherRow.revoked_at, null);

      // The `everywhere:true` hint alone also honours sign-out-everywhere.
      const ownerD = await signIn(runtime.app);
      const ownerE = await signIn(runtime.app);
      const logoutEverywhere = await postJson(runtime.app, '/api/v1/auth/logout', { everywhere: true }, { cookie: ownerD.cookie });
      assert.equal(logoutEverywhere.status, 200);
      const everywhereBody = await logoutEverywhere.json();
      assert.equal(everywhereBody.everywhere, true);
      assert.equal(everywhereBody.revokedAll, true);
      assert.equal(everywhereBody.revokedCount, 2);
      assert.equal(activeCount(ownerAccountId), 0);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerE.cookie)).status, 401);

      // Default logout stays "here only": exact legacy body + only this session revoked.
      const ownerF = await signIn(runtime.app);
      const ownerG = await signIn(runtime.app);
      const logoutHere = await postJson(runtime.app, '/api/v1/auth/logout', {}, { cookie: ownerF.cookie });
      assert.equal(logoutHere.status, 200);
      assert.deepEqual(await logoutHere.json(), { ok: true, signedIn: false });
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerF.cookie)).status, 401);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerG.cookie)).status, 200);
      assert.equal(activeCount(ownerAccountId), 1);
      const ownerFRow = runtime.db.prepare(
        'SELECT revoked_reason FROM shall_account_sessions WHERE account_id = ? AND revoked_at IS NOT NULL ORDER BY revoked_at DESC LIMIT 1',
      ).get(ownerAccountId);
      assert.equal(ownerFRow.revoked_reason, 'logout');

      // A scope:'all' logout without any identifiable session never claims "everywhere".
      const anonymousAll = await postJson(runtime.app, '/api/v1/auth/logout', { scope: 'all' });
      assert.equal(anonymousAll.status, 200);
      assert.deepEqual(await anonymousAll.json(), { ok: true, signedIn: false });
      assert.equal(activeCount(ownerAccountId), 1);
      assert.equal(activeCount(otherAccountId), 1);

      // Malformed logout JSON is refused without revoking anything.
      const malformed = await runtime.app.request('http://localhost/api/v1/auth/logout', {
        method: 'POST', headers: { 'content-type': 'application/json', cookie: ownerG.cookie }, body: '{not json',
      });
      assert.equal(malformed.status, 400);
      assert.equal((await malformed.json()).code, 'auth/invalid-request');
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerG.cookie)).status, 200);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// Redacted session list + own-account revoke
// ---------------------------------------------------------------------------

test('V6.4 auth lifecycle: session list is redacted to own-account id tails; revoke is own-account only and clears the current cookie', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const secondOwner = createSecondOwner(runtime);
      await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: secondOwner });

      const ownerA = await signIn(runtime.app);
      const ownerB = await signIn(runtime.app);
      const otherC = await signIn(runtime.app, { params: { test_user: '1' } });

      const meA = await (await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).json();
      const meB = await (await getWithCookie(runtime.app, '/api/v1/auth/me', ownerB.cookie)).json();
      const meOther = await (await getWithCookie(runtime.app, '/api/v1/auth/me', otherC.cookie)).json();

      const listRes = await getWithCookie(runtime.app, '/api/v1/auth/sessions', ownerA.cookie);
      assert.equal(listRes.status, 200);
      assert.match(listRes.headers.get('cache-control') ?? '', /no-store/);
      const listBody = await listRes.json();
      assert.equal(Array.isArray(listBody.sessions), true);
      assert.equal(listBody.sessions.length, 2);
      const ids = listBody.sessions.map((s) => s.id).sort();
      assert.deepEqual(ids, [tailOf(meA.session.id), tailOf(meB.session.id)].sort());
      for (const session of listBody.sessions) {
        assert.equal(session.id.length, 8);
        assert.equal(session.idTail, session.id);
        assert.equal(typeof session.current, 'boolean');
        for (const key of ['createdAt', 'lastSeenAt', 'idleExpiresAt', 'absoluteExpiresAt', 'expiresAt']) {
          assert.ok(Number.isFinite(Date.parse(session[key])), `${key} must be an ISO time`);
        }
        assert.equal(session.expiresAt, session.absoluteExpiresAt);
      }
      assert.equal(listBody.sessions.filter((s) => s.current === true).length, 1);
      assert.equal(listBody.sessions.find((s) => s.current === true).id, tailOf(meA.session.id));
      assert.equal(listBody.sessions.some((s) => s.id === tailOf(meOther.session.id)), false);

      // No full id, token, hash, account id or revocation detail leaks in the list.
      const listJson = JSON.stringify(listBody);
      assert.equal(listJson.includes(meA.session.id), false);
      assert.equal(listJson.includes(meB.session.id), false);
      assert.equal(listJson.includes(ownerA.session.value), false);
      assert.equal(listJson.includes(hashAccountToken(ownerA.session.value)), false);
      assert.equal(listJson.includes(meA.principal.accountId), false);
      assert.equal(listJson.includes('token_hash'), false);
      for (const tableRows of Object.values(allTableRows(runtime.db))) {
        assert.equal(JSON.stringify(tableRows).includes(ownerA.session.value), false);
      }

      // Revoke another session of the same account by its exposed tail.
      const revokeOther = await postJson(runtime.app, `/api/v1/auth/sessions/${tailOf(meB.session.id)}/revoke`, {}, { cookie: ownerA.cookie });
      assert.equal(revokeOther.status, 200);
      const revokeOtherBody = await revokeOther.json();
      assert.equal(revokeOtherBody.ok, true);
      assert.equal(revokeOtherBody.revoked, true);
      assert.equal(revokeOtherBody.alreadyRevoked, false);
      assert.equal(revokeOtherBody.current, false);
      assert.equal(revokeOtherBody.signedIn, true);
      assert.equal(setCookieInfo(revokeOther, 'shall_web_session'), null);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerB.cookie)).status, 401);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).status, 200);
      const revokedB = runtime.db.prepare('SELECT revoked_at, revoked_reason FROM shall_account_sessions WHERE id = ?').get(meB.session.id);
      assert.ok(revokedB.revoked_at);
      assert.equal(revokedB.revoked_reason, 'revoked-by-user');

      const afterRevokeList = await (await getWithCookie(runtime.app, '/api/v1/auth/sessions', ownerA.cookie)).json();
      assert.equal(afterRevokeList.sessions.length, 1);
      assert.equal(afterRevokeList.sessions[0].id, tailOf(meA.session.id));
      assert.equal(afterRevokeList.sessions[0].current, true);

      // Another account cannot revoke an owner session by full id or by tail.
      for (const target of [meA.session.id, tailOf(meA.session.id)]) {
        const foreign = await postJson(runtime.app, `/api/v1/auth/sessions/${target}/revoke`, {}, { cookie: otherC.cookie });
        assert.equal(foreign.status, 404);
        assert.equal((await foreign.json()).code, 'session/not-found');
      }
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).status, 200);
      const ownerStillActive = runtime.db.prepare('SELECT revoked_at FROM shall_account_sessions WHERE id = ?').get(meA.session.id);
      assert.equal(ownerStillActive.revoked_at, null);
      // The other account's list still shows only its own session.
      const otherList = await (await getWithCookie(runtime.app, '/api/v1/auth/sessions', otherC.cookie)).json();
      assert.equal(otherList.sessions.length, 1);
      assert.equal(otherList.sessions[0].id, tailOf(meOther.session.id));
      assert.equal(otherList.sessions[0].current, true);

      // Unknown / malformed ids: own-account unknown is 404, malformed is 400.
      assert.equal((await postJson(runtime.app, '/api/v1/auth/sessions/00000000/revoke', {}, { cookie: ownerA.cookie })).status, 404);
      assert.equal((await postJson(runtime.app, '/api/v1/auth/sessions/%25%25/revoke', {}, { cookie: ownerA.cookie })).status, 400);

      // Revoking the current session reflects "cleared": cookie cleared + signedIn:false.
      const revokeCurrent = await postJson(runtime.app, `/api/v1/auth/sessions/${tailOf(meA.session.id)}/revoke`, {}, { cookie: ownerA.cookie });
      assert.equal(revokeCurrent.status, 200);
      const revokeCurrentBody = await revokeCurrent.json();
      assert.equal(revokeCurrentBody.current, true);
      assert.equal(revokeCurrentBody.cleared, true);
      assert.equal(revokeCurrentBody.signedIn, false);
      const cleared = setCookieInfo(revokeCurrent, 'shall_web_session');
      assert.ok(cleared && cleared.value === '' && hasAttribute(cleared, /^Max-Age=0$/i));
      assert.equal(hasAttribute(cleared, /^SameSite=Strict$/i), true);
      const afterCurrent = await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie);
      assert.equal(afterCurrent.status, 401);
      assert.equal((await afterCurrent.json()).code, 'session/revoked');
      assert.equal(runtime.db.prepare('SELECT revoked_reason FROM shall_account_sessions WHERE id = ?').get(meA.session.id).revoked_reason, 'logout-session');

      // No session → 401 on list and revoke; revoke is idempotent on a revoked own row.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/sessions')).status, 401);
      assert.equal((await postJson(runtime.app, `/api/v1/auth/sessions/${tailOf(meA.session.id)}/revoke`, {})).status, 401);
      const again = await postJson(runtime.app, `/api/v1/auth/sessions/${meA.session.id}/revoke`, {}, { cookie: otherC.cookie });
      assert.equal(again.status, 404);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// Server-side lock + reload + re-auth
// ---------------------------------------------------------------------------

test('V6.4 auth lifecycle: lock is a durable server-side state; reload stays locked and only fresh Google re-auth restores access', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const secondOwner = createSecondOwner(runtime);
      await linkIdentity(runtime, { subject: OTHER_USER.sub, ownerUserId: secondOwner });

      const ownerA = await signIn(runtime.app);
      const ownerB = await signIn(runtime.app);
      const meA = await (await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).json();
      const ownerAccountId = meA.principal.accountId;
      const originalSessionId = meA.session.id;

      // Lock requires a session.
      const anonLock = await postJson(runtime.app, '/api/v1/auth/lock', {});
      assert.equal(anonLock.status, 401);
      assert.equal((await anonLock.json()).code, 'auth/not-signed-in');
      const bogusLock = await postJson(runtime.app, '/api/v1/auth/lock', {}, { cookie: 'shall_web_session=not-a-real-token' });
      assert.equal(bogusLock.status, 401);

      const lockRes = await postJson(runtime.app, '/api/v1/auth/lock', { reason: 'inactivity' }, { cookie: ownerA.cookie });
      assert.equal(lockRes.status, 200);
      const lockBody = await lockRes.json();
      assert.equal(lockBody.ok, true);
      assert.equal(lockBody.locked, true);
      assert.equal(lockBody.reauthRequired, true);
      assert.equal(lockBody.signedIn, false);
      assert.equal(lockBody.scope, 'session');
      assert.equal(lockBody.reason, 'inactivity');
      assert.equal(lockBody.session.idTail, tailOf(originalSessionId));
      assert.deepEqual(lockBody.reauth, { start: '/api/v1/auth/google/start', intent: 'reauth' });
      assert.ok(Number.isFinite(Date.parse(lockBody.lockedAt)));

      // The lock marker is durable in the existing session row (no migration).
      const lockedRow = runtime.db.prepare('SELECT * FROM shall_account_sessions WHERE id = ?').get(originalSessionId);
      assert.ok(lockedRow.revoked_at);
      assert.equal(lockedRow.revoked_reason, 'locked');
      // Lock is per-session: the other browser stays signed in.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerB.cookie)).status, 200);
      assert.throws(() => runtime.accountMigration.resolveSession(ownerA.session.value), (error) => error.code === 'session/revoked');

      // "Reload": the old cookie is dead and reports an explicit locked state.
      const reloadMe = await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie);
      assert.equal(reloadMe.status, 401);
      const reloadMeBody = await reloadMe.json();
      assert.equal(reloadMeBody.code, 'session/locked');
      assert.equal(reloadMeBody.locked, true);
      assert.equal(reloadMeBody.reauthRequired, true);
      assert.equal(reloadMeBody.reauth.intent, 'reauth');
      assert.equal(setCookieInfo(reloadMe, 'shall_web_session'), null);

      const reloadStatus = await getWithCookie(runtime.app, '/api/v1/auth/status', ownerA.cookie);
      assert.equal(reloadStatus.status, 200);
      assert.deepEqual(await reloadStatus.json(), {
        configured: true, testMode: true, signedIn: false, locked: true, reauthRequired: true,
      });
      for (const [method, path] of [
        ['GET', '/api/v1/auth/sessions'],
        ['POST', '/api/v1/auth/lock'],
        ['POST', `/api/v1/auth/sessions/${tailOf(originalSessionId)}/revoke`],
      ]) {
        const denied = await runtime.app.request(`http://localhost${path}`, {
          method, headers: { cookie: ownerA.cookie, 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined,
        });
        assert.equal(denied.status, 401, `${method} ${path} must refuse a locked session`);
        assert.equal((await denied.json()).code, 'session/locked');
      }

      // Re-auth must be completed by a FRESH Google verification: a reauth
      // attempt that is switched to the other account is refused and no session is issued.
      const wrongAccountAttempt = await beginAttempt(runtime.app, {
        body: { intent: 'reauth', prompt: 'select_account' }, cookie: ownerA.cookie,
      });
      assert.equal(wrongAccountAttempt.started.intent, 'reauth');
      const authUrl = new URL(wrongAccountAttempt.started.authorizationUrl);
      assert.equal(authUrl.searchParams.get('prompt'), 'select_account');
      const wrongCallback = await completeCallback(runtime.app, wrongAccountAttempt, { test_user: '1' });
      assert.equal(wrongCallback.callbackRes.status, 403);
      assert.equal((await wrongCallback.callbackRes.json()).code, 'auth/reauth-account-mismatch');
      assert.equal(setCookieInfo(wrongCallback.callbackRes, 'shall_web_session'), null);
      assert.equal(runtime.db.prepare('SELECT revoked_reason FROM shall_account_sessions WHERE id = ?').get(originalSessionId).revoked_reason, 'locked');

      // A reauth attempt whose code exchange fails issues no session.
      const badCodeAttempt = await beginAttempt(runtime.app, { body: { intent: 'reauth' }, cookie: ownerA.cookie });
      const badCodeCallbackUrl = await authorizeAtProvider(badCodeAttempt.started);
      badCodeCallbackUrl.searchParams.set('code', 'tampered-code');
      const badCodeRes = await callbackRequest(runtime.app, badCodeCallbackUrl, badCodeAttempt.binding.value);
      assert.equal(badCodeRes.status, 502);
      assert.equal((await badCodeRes.json()).code, 'auth/token-exchange-failed');
      assert.equal(setCookieInfo(badCodeRes, 'shall_web_session'), null);

      // The locked cookie does not resolve in the meantime.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).status, 401);

      // Correct account + real code exchange → a NEW session; the old locked row stays revoked.
      const reauth = await signIn(runtime.app, { body: { intent: 'reauth', prompt: 'select_account' }, cookie: ownerA.cookie });
      assert.equal(reauth.callbackRes.status, 302);
      assert.equal(reauth.session.value === ownerA.session.value, false);
      const restoredMe = await getWithCookie(runtime.app, '/api/v1/auth/me', reauth.cookie);
      assert.equal(restoredMe.status, 200);
      const restoredBody = await restoredMe.json();
      assert.equal(restoredBody.signedIn, true);
      assert.equal(restoredBody.principal.accountId, ownerAccountId);
      assert.notEqual(restoredBody.session.id, originalSessionId);
      const oldRow = runtime.db.prepare('SELECT revoked_at, revoked_reason FROM shall_account_sessions WHERE id = ?').get(originalSessionId);
      assert.ok(oldRow.revoked_at);
      assert.equal(oldRow.revoked_reason, 'locked');
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerA.cookie)).status, 401);

      // Both the untouched other browser and the new re-auth session are active.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', ownerB.cookie)).status, 200);
      const list = await (await getWithCookie(runtime.app, '/api/v1/auth/sessions', reauth.cookie)).json();
      assert.equal(list.sessions.length, 2);
      assert.equal(list.sessions.filter((s) => s.current === true).length, 1);
      assert.equal(list.sessions.find((s) => s.current === true).id, tailOf(restoredBody.session.id));

      // Replay of the consumed reauth callback cannot mint another session.
      const replay = await callbackRequest(runtime.app, reauth.callbackUrl, reauth.binding.value);
      assert.equal(replay.status, 409);
      assert.equal((await replay.json()).code, 'attempt_replayed');
      assert.equal(setCookieInfo(replay, 'shall_web_session'), null);
    });
  } finally { await provider.close(); }
});

test('V6.4 auth lifecycle: re-auth from a valid session rotates it; stale ID tokens are rejected', async () => {
  const provider = await startIdp({ codeTtlMs: 20 * 60 * 1000 });
  try {
    let clockOffset = 0;
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });

      // Step-up re-auth from a valid, signed-in session: fresh verification
      // issues a new session and revokes the previous one.
      const first = await signIn(runtime.app);
      const firstMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', first.cookie)).json();
      const stepUp = await completeCallback(runtime.app, await beginAttempt(runtime.app, { body: { intent: 'reauth' }, cookie: first.cookie }));
      assert.equal(stepUp.callbackRes.status, 302);
      assert.ok(stepUp.session);
      assert.notEqual(stepUp.session.value, first.session.value);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', first.cookie)).status, 401);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', stepUp.cookie)).status, 200);
      const replacedRow = runtime.db.prepare('SELECT revoked_reason FROM shall_account_sessions WHERE id = ?').get(firstMe.session.id);
      assert.equal(replacedRow.revoked_reason, 'reauth-replaced');

      // Freshness: a re-auth ID token older than the 5-minute window is refused
      // even though the attempt itself is still valid.
      const fresh = await signIn(runtime.app);
      const reauthAttempt = await beginAttempt(runtime.app, { body: { intent: 'reauth' }, cookie: fresh.cookie });
      const callbackUrl = await authorizeAtProvider(reauthAttempt.started);
      clockOffset += 5 * 60 * 1000 + 5_000;
      const stale = await callbackRequest(runtime.app, callbackUrl, reauthAttempt.binding.value);
      assert.equal(stale.status, 401);
      assert.equal((await stale.json()).code, 'id_token_too_old');
      assert.equal(setCookieInfo(stale, 'shall_web_session'), null);
      // The old session is still valid (a failed step-up changes nothing).
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', fresh.cookie)).status, 200);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_account_sessions WHERE revoked_reason = 'reauth-replaced'").get().n, 1);

      // Normal sign-in is unaffected by advancing the clock after the window.
      clockOffset = 0;
      const afterStale = await signIn(runtime.app);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', afterStale.cookie)).status, 200);
    }, { authNow: () => Date.now() + clockOffset });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// Unconfigured runtime: the lifecycle routes exist and fail closed
// ---------------------------------------------------------------------------

test('V6.4 auth lifecycle: without auth configuration the new routes exist and fail closed; loopback gate still applies', async () => {
  await withAuthEnv({}, async () => {
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false });
    try {
      const lock = await postJson(runtime.app, '/api/v1/auth/lock', {});
      assert.equal(lock.status, 401);
      assert.equal((await lock.json()).code, 'auth/not-signed-in');
      const list = await getWithCookie(runtime.app, '/api/v1/auth/sessions');
      assert.equal(list.status, 401);
      assert.equal((await list.json()).code, 'auth/not-signed-in');
      const revoke = await postJson(runtime.app, '/api/v1/auth/sessions/sess_deadbeef/revoke', {});
      assert.equal(revoke.status, 401);
      const reauthStart = await postJson(runtime.app, '/api/v1/auth/google/start', { intent: 'reauth' });
      assert.equal(reauthStart.status, 503);
      assert.equal((await reauthStart.json()).code, 'auth/not-configured');
      const logoutAll = await postJson(runtime.app, '/api/v1/auth/logout', { scope: 'all' });
      assert.equal(logoutAll.status, 200);
      assert.deepEqual(await logoutAll.json(), { ok: true, signedIn: false });
      // Legacy local behavior is untouched.
      assert.equal((await runtime.app.request('http://localhost/api/v1/state/summary')).status, 200);
    } finally { runtime.db.close(); }
  });

  // Single-signal test-IdP gating was documented and tested by w46; re-check
  // that the reauth intent does not weaken it.
  const provider = await startIdp();
  try {
    await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1' }, async () => {
      const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
      try {
        const reauth = await postJson(runtime.app, '/api/v1/auth/google/start', { intent: 'reauth' });
        assert.equal(reauth.status, 200);
        const url = new URL((await reauth.json()).authorizationUrl);
        assert.equal(url.origin, 'https://accounts.google.com');
        assert.equal(new URLSearchParams(url.search).get('prompt'), 'select_account');
      } finally { runtime.db.close(); }
    });
  } finally { await provider.close(); }
});

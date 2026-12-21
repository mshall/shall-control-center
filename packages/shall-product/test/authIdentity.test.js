import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import {
  AUTH_CHANNELS,
  AuthIdentityError,
  GOOGLE_OIDC,
  buildGoogleAuthorizationUrl,
  createAuthAttemptStore,
  createPkcePair,
  createRandomNonce,
  createRandomState,
  createSessionStore,
  googleIdentityKey,
  hashSessionToken,
  isAllowedReturnTarget,
  isValidPkceVerifier,
  normalizeReturnTarget,
  pkceChallengeS256,
  resolveGoogleProfileUpdate,
  startLoopbackTestIdentityProvider,
  TEST_ONLY_LOOPBACK_IDP_ENV,
  verifyGoogleIdToken,
  verifyGoogleIdTokenClaims,
  verifyPkceS256,
} from '../src/authIdentity.js';

const CLIENT_ID = '1234567890-test.apps.googleusercontent.com';
const REDIRECT = 'http://127.0.0.1:4567/auth/google/callback';
const CALLBACK_URL = 'http://127.0.0.1:4567/auth/google/callback';
const WEB = AUTH_CHANNELS.WEB;
const DESKTOP = AUTH_CHANNELS.DESKTOP;
const T0 = 1_800_000_000_000;
const NOW_S = Math.floor(T0 / 1000);
const NONCE = 'expected-nonce-1234567890abcdefghijklmnop';

function expectCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof AuthIdentityError, `expected AuthIdentityError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

async function expectReject(promiseOrFn, code) {
  await assert.rejects(
    async () => (typeof promiseOrFn === 'function' ? promiseOrFn() : await promiseOrFn),
    (error) => {
      assert.ok(error instanceof AuthIdentityError, `expected AuthIdentityError, got ${error}`);
      assert.equal(error.code, code);
      return true;
    },
  );
}

function cbUrl(state, options = {}) {
  const { code = 'test-code-123', scope = 'openid email profile', omitCode = false, ...extra } = options;
  const params = new URLSearchParams();
  if (!omitCode) params.set('code', code);
  if (state !== null) params.set('state', state);
  if (scope !== null) params.set('scope', scope);
  for (const [key, value] of Object.entries(extra)) params.set(key, value);
  return `${CALLBACK_URL}?${params.toString()}`;
}

function baseClaims(overrides = {}) {
  return {
    iss: 'https://accounts.google.com',
    aud: CLIENT_ID,
    sub: '109876543210987654321',
    email: 'owner@example.invalid',
    email_verified: true,
    name: 'Owner Person',
    picture: 'https://example.invalid/avatar.png',
    nonce: NONCE,
    iat: NOW_S - 10,
    exp: NOW_S + 300,
    ...overrides,
  };
}

async function startCallbackListener() {
  const received = [];
  const server = createServer((req, res) => {
    received.push(new URL(req.url, `http://${req.headers.host}`).toString());
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('callback received');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  return {
    redirectUri: `http://127.0.0.1:${address.port}/auth/google/callback`,
    received,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

test('PKCE S256 matches the RFC 7636 vector; state and nonce are 256-bit random values', () => {
  assert.equal(
    pkceChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),
    'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
  );
  const pair = createPkcePair();
  assert.equal(pair.method, 'S256');
  assert.equal(pair.verifier.length, 43);
  assert.equal(isValidPkceVerifier(pair.verifier), true);
  assert.equal(pair.challenge, createHash('sha256').update(pair.verifier).digest('base64url'));
  assert.equal(verifyPkceS256(pair.verifier, pair.challenge), true);
  assert.equal(verifyPkceS256(pair.verifier, 'A'.repeat(43)), false);
  assert.equal(verifyPkceS256('too-short', pair.challenge), false);
  assert.equal(verifyPkceS256(`${pair.verifier}x`, pair.challenge), false);
  assert.notEqual(createPkcePair().verifier, pair.verifier);

  const states = new Set(Array.from({ length: 32 }, () => createRandomState()));
  const nonces = new Set(Array.from({ length: 32 }, () => createRandomNonce()));
  assert.equal(states.size, 32);
  assert.equal(nonces.size, 32);
  for (const value of [...states, ...nonces]) assert.match(value, /^[A-Za-z0-9_-]{43}$/);
  expectCode(() => createRandomState(15), 'invalid_config');
  expectCode(() => createRandomState(65), 'invalid_config');
  expectCode(() => createRandomNonce(1), 'invalid_config');
  expectCode(() => pkceChallengeS256('bad'), 'invalid_pkce_verifier');
});

test('Google authorization URL: exact redirect/response_type and only openid email profile (no offline)', () => {
  const pair = createPkcePair();
  const state = createRandomState();
  const nonce = createRandomNonce();
  const base = { clientId: CLIENT_ID, redirectUri: REDIRECT, state, nonce, codeChallenge: pair.challenge };
  const raw = buildGoogleAuthorizationUrl(base);
  const url = new URL(raw);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('scope'), 'openid email profile');
  assert.equal(url.searchParams.get('state'), state);
  assert.equal(url.searchParams.get('nonce'), nonce);
  assert.equal(url.searchParams.get('code_challenge'), pair.challenge);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.has('access_type'), false);
  assert.equal(url.searchParams.has('include_granted_scopes'), false);
  assert.equal(raw.includes('offline'), false);
  for (const key of ['client_secret', 'code_verifier', 'access_token']) assert.equal(url.searchParams.has(key), false);

  const hinted = new URL(
    buildGoogleAuthorizationUrl({
      ...base,
      loginHint: 'owner@example.invalid',
      prompt: 'select_account consent',
      hd: 'Example.COM',
    }),
  );
  assert.equal(hinted.searchParams.get('login_hint'), 'owner@example.invalid');
  assert.equal(hinted.searchParams.get('prompt'), 'select_account consent');
  assert.equal(hinted.searchParams.get('hd'), 'example.com');

  expectCode(
    () => buildGoogleAuthorizationUrl({ ...base, scopes: ['openid', 'email', 'profile', 'offline_access'] }),
    'offline_access_not_allowed',
  );
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, scopes: ['openid', 'email'] }), 'scope_not_allowed');
  expectCode(
    () =>
      buildGoogleAuthorizationUrl({
        ...base,
        scopes: ['openid', 'email', 'profile', 'https://www.googleapis.com/auth/gmail.readonly'],
      }),
    'scope_not_allowed',
  );
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, responseType: 'token' }), 'response_type_not_allowed');
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, responseType: 'id_token' }), 'response_type_not_allowed');
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, codeChallengeMethod: 'plain' }), 'pkce_method_not_allowed');
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, codeChallenge: 'short' }), 'invalid_pkce_challenge');
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, state: 'short' }), 'invalid_state');
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, nonce: 'short' }), 'invalid_nonce');
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, clientId: 'not-a-google-client' }), 'invalid_client_id');
  expectCode(
    () => buildGoogleAuthorizationUrl({ ...base, authorizationEndpoint: 'https://evil.example/auth' }),
    'invalid_authorization_endpoint',
  );
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, redirectUri: 'http://evil.example/callback' }), 'invalid_redirect_uri');
  expectCode(
    () => buildGoogleAuthorizationUrl({ ...base, redirectUri: 'http://localhost.evil.example/callback' }),
    'invalid_redirect_uri',
  );
  expectCode(
    () => buildGoogleAuthorizationUrl({ ...base, redirectUri: 'http://localhost:4567/cb#frag' }),
    'invalid_redirect_uri',
  );
  expectCode(() => buildGoogleAuthorizationUrl({ ...base, prompt: 'none select_account' }), 'invalid_prompt');
  // https redirects are fine; loopback http endpoints are allowed only for the test-only IdP
  assert.ok(
    buildGoogleAuthorizationUrl({
      ...base,
      redirectUri: 'https://app.example.invalid/auth/google/callback',
    }).startsWith(GOOGLE_OIDC.authorizationEndpoint),
  );
  assert.ok(
    buildGoogleAuthorizationUrl({ ...base, authorizationEndpoint: 'http://127.0.0.1:9000/o/oauth2/v2/auth' }).startsWith(
      'http://127.0.0.1:9000/',
    ),
  );
});

test('returnTo targets are allowlisted local paths only (no open redirects)', () => {
  const allowed = ['/v3', '/v6'];
  for (const value of ['/v3', '/v3/account', '/v3/settings?section=security', '/v6/workspaces?tab=recent']) {
    assert.equal(isAllowedReturnTarget(value, allowed), true, value);
  }
  for (const value of [
    'https://evil.example/v3',
    '//evil.example/v3',
    '/\\evil.example',
    'javascript:alert(1)',
    '/v3evil',
    '/v3/../admin',
    '/v3/%2e%2e/admin',
    '/v3/%2F%2Fevil.example',
    '/admin',
    '/v3#frag',
    '/v3\r\nLocation: https://evil.example',
    '',
    '/v6//x',
    '/v3/%5c..%5cadmin',
  ]) {
    assert.equal(isAllowedReturnTarget(value, allowed), false, JSON.stringify(value));
  }
  assert.equal(normalizeReturnTarget(undefined, { allowedPaths: allowed }), '/v3');
  assert.equal(normalizeReturnTarget('/v6/x', { allowedPaths: allowed }), '/v6/x');
  expectCode(
    () => normalizeReturnTarget('https://evil.example', { allowedPaths: allowed }),
    'return_target_not_allowed',
  );
  expectCode(() => normalizeReturnTarget(undefined, { allowedPaths: ['/account'] }), 'return_target_not_allowed');
  assert.equal(normalizeReturnTarget(undefined, { allowedPaths: ['/account'], fallback: '/account' }), '/account');
  assert.equal(isAllowedReturnTarget('/account/settings', ['/account']), true);
  expectCode(() => isAllowedReturnTarget('/v3', []), 'invalid_config');
  expectCode(() => isAllowedReturnTarget('/v3', ['//evil.example']), 'invalid_config');
});

test('authorization attempt: state/PKCE/nonce binding, single use, wrong binding/channel refused quietly', () => {
  const store = createAuthAttemptStore({ allowedReturnTargets: ['/v3'], ttlMs: 60_000 });
  const started = store.beginAuthorization({
    returnTo: '/v3/account?tab=security',
    redirectUri: REDIRECT,
    channel: WEB,
    binding: 'browser-cookie-one',
    now: T0,
  });
  assert.match(started.state, /^[A-Za-z0-9_-]{43}$/);
  assert.match(started.nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(started.state, started.nonce);
  assert.equal(started.codeChallenge, pkceChallengeS256(started.codeVerifier));
  assert.equal(started.expiresAt, T0 + 60_000);
  assert.equal(started.returnTo, '/v3/account?tab=security');
  const pendingView = store.peek(started.attemptId);
  assert.equal(pendingView.status, 'pending');
  assert.equal(pendingView.bindingRequired, true);
  const viewJson = JSON.stringify(pendingView);
  for (const secret of [started.state, started.nonce, started.codeVerifier]) {
    assert.equal(viewJson.includes(secret), false);
  }
  assert.equal('codeVerifier' in pendingView, false);

  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl('not-this-state'),
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'state_mismatch',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: `${CALLBACK_URL}?code=abc&scope=openid+email+profile`,
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'missing_state',
  );
  assert.equal(store.peek(started.attemptId).status, 'pending');

  // wrong binding or wrong channel never burns the attempt
  expectCode(
    () => store.handleCallback({ callbackUrl: cbUrl(started.state), binding: 'other-browser', channel: WEB, now: T0 + 5 }),
    'callback_binding_mismatch',
  );
  expectCode(
    () => store.handleCallback({ callbackUrl: cbUrl(started.state), channel: WEB, now: T0 + 5 }),
    'callback_binding_mismatch',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(started.state),
        binding: 'browser-cookie-one',
        channel: DESKTOP,
        now: T0 + 5,
      }),
    'channel_mismatch',
  );
  assert.equal(store.peek(started.attemptId).status, 'pending');

  // malformed callbacks are refused without consuming
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(started.state, { omitCode: true }),
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'missing_code',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(started.state, { scope: 'openid email profile offline_access' }),
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'offline_access_not_allowed',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(started.state, { scope: 'openid email' }),
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'scope_not_allowed',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: `${CALLBACK_URL}?code=a&code=b&state=${started.state}&scope=openid+email+profile`,
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'duplicate_parameter',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(started.state, { iss: 'https://evil.example' }),
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 5,
      }),
    'callback_issuer_invalid',
  );
  assert.equal(store.peek(started.attemptId).status, 'pending');

  const grant = store.handleCallback({
    callbackUrl: cbUrl(started.state, { iss: 'https://accounts.google.com' }),
    binding: 'browser-cookie-one',
    channel: WEB,
    now: T0 + 5,
  });
  assert.equal(grant.code, 'test-code-123');
  assert.equal(grant.codeVerifier, started.codeVerifier);
  assert.equal(grant.codeChallenge, started.codeChallenge);
  assert.equal(grant.nonce, started.nonce);
  assert.equal(grant.redirectUri, REDIRECT);
  assert.equal(grant.returnTo, '/v3/account?tab=security');
  assert.equal(grant.channel, WEB);
  assert.deepEqual([...grant.scope], ['openid', 'email', 'profile']);
  assert.equal(store.peek(started.attemptId).status, 'consumed');
  assert.equal(store.peek(started.attemptId).consumedAt, T0 + 5);
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(started.state),
        binding: 'browser-cookie-one',
        channel: WEB,
        now: T0 + 6,
      }),
    'attempt_replayed',
  );
  expectCode(() => store.cancel(started.attemptId, { binding: 'browser-cookie-one', now: T0 + 6 }), 'attempt_replayed');

  // params-object input and reordered scope work too; default returnTo is /v3
  const second = store.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 + 10 });
  const grant2 = store.handleCallback({
    params: { code: 'second-code', state: second.state, scope: 'profile email openid' },
    channel: WEB,
    now: T0 + 11,
  });
  assert.equal(grant2.returnTo, '/v3');
  assert.equal(grant2.code, 'second-code');
});

test('attempts expire, can be cancelled, and late/replayed callbacks are refused', () => {
  const store = createAuthAttemptStore({ allowedReturnTargets: ['/v3'], ttlMs: 1_000 });
  const expiring = store.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 });
  expectCode(
    () => store.handleCallback({ callbackUrl: cbUrl(expiring.state), channel: WEB, now: T0 + 1_000 }),
    'attempt_expired',
  );
  assert.equal(store.peek(expiring.attemptId).status, 'expired');
  expectCode(
    () => store.handleCallback({ callbackUrl: cbUrl(expiring.state), channel: WEB, now: T0 + 1_001 }),
    'attempt_expired',
  );
  const before = store.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 });
  assert.equal(
    store.handleCallback({ callbackUrl: cbUrl(before.state), channel: WEB, now: T0 + 999 }).code,
    'test-code-123',
  );

  const cancellable = store.beginAuthorization({
    redirectUri: REDIRECT,
    channel: WEB,
    binding: 'b1',
    now: T0 + 2_000,
  });
  expectCode(() => store.cancel(cancellable.state, { binding: 'b2', now: T0 + 2_010 }), 'callback_binding_mismatch');
  const cancelled = store.cancel(cancellable.state, { binding: 'b1', now: T0 + 2_010 });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.cancelledAt, T0 + 2_010);
  assert.equal(store.cancel(cancellable.state, { binding: 'b1', now: T0 + 2_020 }).status, 'cancelled');
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(cancellable.state),
        binding: 'b1',
        channel: WEB,
        now: T0 + 2_030,
      }),
    'attempt_cancelled',
  );

  // an old callback state can never complete a newer attempt (fresh state+nonce)
  const older = store.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, binding: 'b1', now: T0 + 3_000 });
  store.handleCallback({ callbackUrl: cbUrl(older.state), binding: 'b1', channel: WEB, now: T0 + 3_001 });
  const newer = store.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, binding: 'b1', now: T0 + 3_002 });
  assert.notEqual(newer.state, older.state);
  assert.notEqual(newer.nonce, older.nonce);
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(older.state),
        binding: 'b1',
        channel: WEB,
        now: T0 + 3_003,
      }),
    'attempt_replayed',
  );
  assert.equal(store.peek(newer.attemptId).status, 'pending');
  assert.equal(
    store.handleCallback({ callbackUrl: cbUrl(newer.state), binding: 'b1', channel: WEB, now: T0 + 3_004 }).code,
    'test-code-123',
  );

  // bulk expiry + prune
  const pruneStore = createAuthAttemptStore({ allowedReturnTargets: ['/v3'], ttlMs: 100 });
  const a = pruneStore.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 });
  const b = pruneStore.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 });
  assert.equal(pruneStore.expireDue(T0 + 100), 2);
  assert.equal(pruneStore.peek(a.attemptId).status, 'expired');
  assert.equal(pruneStore.peek(b.attemptId).expiredAt, T0 + 100);
  assert.equal(pruneStore.prune({ now: T0 + 100 + 3_600_000 - 1 }), 0);
  assert.equal(pruneStore.prune({ now: T0 + 100 + 3_600_000 }), 2);
  assert.equal(pruneStore.peek(a.attemptId), null);

  // capacity guard: a failed URL build leaves no attempt behind
  const one = createAuthAttemptStore({ allowedReturnTargets: ['/v3'], maxPending: 1 });
  expectCode(
    () => one.beginGoogleAuthorization({ clientId: 'bad-client', redirectUri: REDIRECT, channel: WEB, now: T0 }),
    'invalid_client_id',
  );
  const ok = one.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 });
  expectCode(() => one.beginAuthorization({ redirectUri: REDIRECT, channel: WEB, now: T0 + 1 }), 'too_many_pending_attempts');
  assert.ok(ok.attemptId);
  const two = createAuthAttemptStore({ allowedReturnTargets: ['/v3'] });
  expectCode(() => two.beginAuthorization({ redirectUri: REDIRECT, channel: 'tv', now: T0 }), 'invalid_channel');
  expectCode(
    () => two.beginAuthorization({ redirectUri: 'http://evil.example/cb', channel: WEB, now: T0 }),
    'invalid_redirect_uri',
  );
  expectCode(
    () => two.beginAuthorization({ returnTo: 'https://evil.example/v3', redirectUri: REDIRECT, channel: WEB, now: T0 }),
    'return_target_not_allowed',
  );
});

test('beginGoogleAuthorization builds a bounded URL; denial closes only the matching bound attempt', () => {
  const store = createAuthAttemptStore({ allowedReturnTargets: ['/v3'] });
  const HTTP_TEST_ENDPOINT = 'http://127.0.0.1:9999/o/oauth2/v2/auth';
  const started = store.beginGoogleAuthorization({
    clientId: CLIENT_ID,
    redirectUri: REDIRECT,
    returnTo: '/v3/account',
    channel: WEB,
    binding: 'binding-1',
    loginHint: 'owner@example.invalid',
    authorizationEndpoint: HTTP_TEST_ENDPOINT,
    now: T0,
  });
  assert.ok(started.url.startsWith(`${HTTP_TEST_ENDPOINT}?`));
  const url = new URL(started.url);
  assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(url.searchParams.get('scope'), 'openid email profile');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('login_hint'), 'owner@example.invalid');
  assert.equal(url.searchParams.has('access_type'), false);
  assert.equal(store.peek(started.attemptId).status, 'pending');
  const urlState = url.searchParams.get('state');
  const urlNonce = url.searchParams.get('nonce');
  assert.match(urlState, /^[A-Za-z0-9_-]{43}$/);
  assert.match(urlNonce, /^[A-Za-z0-9_-]{43}$/);
  const earlyGrant = store.handleCallback({
    callbackUrl: cbUrl(urlState),
    binding: 'binding-1',
    channel: WEB,
    now: T0 + 1,
  });
  assert.equal(url.searchParams.get('code_challenge'), pkceChallengeS256(earlyGrant.codeVerifier));

  const pending = store.beginAuthorization({
    redirectUri: REDIRECT,
    channel: WEB,
    binding: 'binding-2',
    now: T0 + 10,
  });
  // a denial with the wrong binding must not cancel the attempt
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: `${CALLBACK_URL}?error=access_denied&state=${pending.state}`,
        binding: 'wrong',
        channel: WEB,
        now: T0 + 11,
      }),
    'callback_binding_mismatch',
  );
  assert.equal(store.peek(pending.attemptId).status, 'pending');
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: `${CALLBACK_URL}?error=access_denied&error_description=user+cancelled&state=${pending.state}`,
        binding: 'binding-2',
        channel: WEB,
        now: T0 + 12,
      }),
    'authorization_denied',
  );
  assert.equal(store.peek(pending.attemptId).status, 'cancelled');
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: cbUrl(pending.state),
        binding: 'binding-2',
        channel: WEB,
        now: T0 + 13,
      }),
    'attempt_cancelled',
  );
  expectCode(
    () =>
      store.handleCallback({
        callbackUrl: `${CALLBACK_URL}?error=access_denied&state=unknown-state-value`,
        channel: WEB,
        now: T0 + 14,
      }),
    'authorization_denied',
  );
});

test('ID token claims: issuer, audience, azp, exp, nbf, iat, nonce and sub are enforced', () => {
  const opts = { clientId: CLIENT_ID, nonce: NONCE, now: T0 };
  const identity = verifyGoogleIdTokenClaims(baseClaims(), opts);
  assert.equal(identity.identityKey, 'google:109876543210987654321');
  assert.equal(identity.subject, '109876543210987654321');
  assert.equal(identity.issuer, 'https://accounts.google.com');
  assert.equal(identity.email, 'owner@example.invalid');
  assert.equal(identity.emailVerified, true);
  assert.equal(identity.displayName, 'Owner Person');
  assert.equal(identity.avatarUrl, 'https://example.invalid/avatar.png');
  assert.equal(verifyGoogleIdTokenClaims(baseClaims({ iss: 'accounts.google.com' }), opts).issuer, 'accounts.google.com');

  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ iss: 'https://evil.example' }), opts), 'id_token_issuer_invalid');
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ iss: 'https://accounts.google.com/' }), opts),
    'id_token_issuer_invalid',
  );
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ aud: 'other-client.apps.googleusercontent.com' }), opts),
    'id_token_audience_invalid',
  );
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ aud: [] }), opts), 'id_token_audience_invalid');
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ aud: [CLIENT_ID, 'other.apps.googleusercontent.com'] }), opts),
    'id_token_azp_missing',
  );
  assert.equal(
    verifyGoogleIdTokenClaims(
      baseClaims({ aud: [CLIENT_ID, 'other.apps.googleusercontent.com'], azp: CLIENT_ID }),
      opts,
    ).identityKey,
    identity.identityKey,
  );
  expectCode(
    () =>
      verifyGoogleIdTokenClaims(
        baseClaims({ aud: [CLIENT_ID, 'other.apps.googleusercontent.com'], azp: 'other.apps.googleusercontent.com' }),
        opts,
      ),
    'id_token_azp_invalid',
  );
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims(), { ...opts, requireAzp: true }), 'id_token_azp_missing');
  assert.equal(
    verifyGoogleIdTokenClaims(baseClaims({ azp: CLIENT_ID }), { ...opts, requireAzp: true }).identityKey,
    identity.identityKey,
  );
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ azp: 'other.apps.googleusercontent.com' }), opts),
    'id_token_azp_invalid',
  );

  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ exp: NOW_S }), opts), 'id_token_expired');
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ exp: NOW_S - 1 }), opts), 'id_token_expired');
  assert.equal(verifyGoogleIdTokenClaims(baseClaims({ exp: NOW_S }), { ...opts, now: T0 - 1 }).expiresAt, NOW_S * 1000);
  assert.ok(
    verifyGoogleIdTokenClaims(baseClaims({ exp: NOW_S }), { ...opts, now: T0 + 3_999, clockSkewMs: 4_000 }).email,
  );
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ exp: NOW_S }), { ...opts, now: T0 + 4_000, clockSkewMs: 4_000 }),
    'id_token_expired',
  );
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ exp: undefined }), opts), 'id_token_expiry_invalid');
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ exp: 'soon' }), opts), 'id_token_expiry_invalid');

  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ nbf: NOW_S + 30 }), opts), 'id_token_not_yet_valid');
  assert.ok(verifyGoogleIdTokenClaims(baseClaims({ nbf: NOW_S - 1 }), opts).identityKey);
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ nbf: 'x' }), opts), 'id_token_nbf_invalid');

  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ iat: NOW_S + 60 }), opts), 'id_token_issued_in_future');
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ iat: NOW_S - 100 }), { ...opts, maxTokenAgeMs: 50_000 }),
    'id_token_too_old',
  );
  assert.ok(
    verifyGoogleIdTokenClaims(baseClaims({ iat: NOW_S - 40 }), { ...opts, maxTokenAgeMs: 50_000 }).identityKey,
  );
  const noIat = baseClaims();
  delete noIat.iat;
  expectCode(() => verifyGoogleIdTokenClaims(noIat, { ...opts, maxTokenAgeMs: 50_000 }), 'id_token_iat_missing');

  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ nonce: `${NONCE}x` }), opts), 'id_token_nonce_mismatch');
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ nonce: 'A'.repeat(43) }), opts), 'id_token_nonce_mismatch');
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ nonce: undefined }), opts), 'id_token_nonce_mismatch');

  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ sub: undefined }), opts), 'id_token_subject_invalid');
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims({ sub: 'owner@example.invalid' }), opts),
    'id_token_subject_invalid',
  );
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims({ sub: 'has spaces' }), opts), 'id_token_subject_invalid');
  expectCode(() => googleIdentityKey('owner@example.invalid'), 'id_token_subject_invalid');
  assert.equal(googleIdentityKey('abc-123'), 'google:abc-123');

  // same sub = same identity even when email/name/avatar change; identity is never email
  const otherSub = verifyGoogleIdTokenClaims(
    baseClaims({
      sub: 'abc-123',
      email: 'different@example.invalid',
      name: 'Different Person',
      picture: 'https://example.invalid/other.png',
    }),
    opts,
  );
  assert.notEqual(otherSub.identityKey, identity.identityKey);
  assert.equal(otherSub.identityKey, 'google:abc-123');
  for (const value of [identity.identityKey, otherSub.identityKey]) assert.equal(value.includes('@'), false);

  // email_verified: false, string, or malformed email never yields a verified email
  const unverified = verifyGoogleIdTokenClaims(baseClaims({ email_verified: false }), opts);
  assert.equal(unverified.email, null);
  assert.equal(unverified.emailVerified, false);
  assert.equal(unverified.hasUnverifiedEmail, true);
  assert.equal(unverified.identityKey, identity.identityKey);
  assert.equal(verifyGoogleIdTokenClaims(baseClaims({ email_verified: 'true' }), opts).emailVerified, false);
  assert.equal(
    verifyGoogleIdTokenClaims(baseClaims({ email_verified: true, email: 'not-an-email' }), opts).email,
    null,
  );
  expectCode(
    () => verifyGoogleIdTokenClaims(baseClaims(), { ...opts, clientId: 'bad' }),
    'invalid_client_id',
  );
  expectCode(() => verifyGoogleIdTokenClaims(baseClaims(), { ...opts, nonce: '' }), 'invalid_nonce');
});

test('verifyGoogleIdToken requires RS256, a key id, and an injected signature verifier returning true', async () => {
  const payload = baseClaims();
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const make = (header, claims) => `${encode(header)}.${encode(claims)}.${Buffer.alloc(64, 7).toString('base64url')}`;
  const calls = [];
  const okVerifier = async (input) => {
    calls.push(input);
    return true;
  };
  const valid = await verifyGoogleIdToken({
    idToken: make({ alg: 'RS256', typ: 'JWT', kid: 'test-kid' }, payload),
    clientId: CLIENT_ID,
    nonce: NONCE,
    verifySignature: okVerifier,
    now: T0,
  });
  assert.equal(valid.identityKey, `google:${payload.sub}`);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].header.kid, 'test-kid');
  assert.equal(calls[0].header.alg, 'RS256');
  assert.equal(Buffer.isBuffer(calls[0].signature), true);
  assert.equal(calls[0].signingInput.split('.').length, 2);
  assert.deepEqual(Object.keys(calls[0].header).sort(), ['alg', 'kid', 'typ']);

  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: make({ alg: 'RS256', kid: 'k' }, payload),
        clientId: CLIENT_ID,
        nonce: NONCE,
        now: T0,
      }),
    'signature_verifier_required',
  );
  for (const alg of ['none', 'HS256', 'RS384']) {
    await expectReject(
      () =>
        verifyGoogleIdToken({
          idToken: make({ alg, kid: 'k' }, payload),
          clientId: CLIENT_ID,
          nonce: NONCE,
          verifySignature: okVerifier,
          now: T0,
        }),
      'id_token_alg_not_allowed',
    );
  }
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: make({ alg: 'RS256' }, payload),
        clientId: CLIENT_ID,
        nonce: NONCE,
        verifySignature: okVerifier,
        now: T0,
      }),
    'id_token_missing_key_id',
  );
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: make({ alg: 'RS256', kid: 'k', crit: ['x'] }, payload),
        clientId: CLIENT_ID,
        nonce: NONCE,
        verifySignature: okVerifier,
        now: T0,
      }),
    'id_token_header_unsupported',
  );
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: 'not-a-jwt',
        clientId: CLIENT_ID,
        nonce: NONCE,
        verifySignature: okVerifier,
        now: T0,
      }),
    'id_token_malformed',
  );
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: `${encode({ alg: 'RS256', kid: 'k' })}.not-json.sig`,
        clientId: CLIENT_ID,
        nonce: NONCE,
        verifySignature: okVerifier,
        now: T0,
      }),
    'id_token_malformed',
  );
  for (const verifier of [
    async () => false,
    async () => 'yes',
    async () => 1,
    async () => {
      throw new Error('jwks unreachable');
    },
  ]) {
    await expectReject(
      () =>
        verifyGoogleIdToken({
          idToken: make({ alg: 'RS256', kid: 'k' }, payload),
          clientId: CLIENT_ID,
          nonce: NONCE,
          verifySignature: verifier,
          now: T0,
        }),
      'id_token_signature_invalid',
    );
  }
  // claims are still checked after a passing signature
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: make({ alg: 'RS256', kid: 'k' }, { ...payload, nonce: 'wrong-nonce-aaaaaaaaaaaaaaaaaaaaaaaaaaaa' }),
        clientId: CLIENT_ID,
        nonce: NONCE,
        verifySignature: okVerifier,
        now: T0,
      }),
    'id_token_nonce_mismatch',
  );
  // a failing signature wins over bad claims (claims are never trusted first)
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: make({ alg: 'RS256', kid: 'k' }, { ...payload, iss: 'https://evil.example' }),
        clientId: CLIENT_ID,
        nonce: NONCE,
        verifySignature: async () => false,
        now: T0,
      }),
    'id_token_signature_invalid',
  );
});

test('profile updates apply verified email only and stay keyed by stable sub', () => {
  const claims = baseClaims();
  const key = googleIdentityKey(claims.sub);
  const updated = resolveGoogleProfileUpdate(claims, {
    existing: { identityKey: key, email: 'old@example.invalid', emailVerified: true },
  });
  assert.equal(updated.identityKey, key);
  assert.equal(updated.apply.email, 'owner@example.invalid');
  assert.equal(updated.apply.emailVerified, true);
  assert.equal(updated.apply.displayName, 'Owner Person');
  assert.equal(updated.apply.avatarUrl, 'https://example.invalid/avatar.png');
  assert.deepEqual([...updated.skipped], []);
  assert.deepEqual(Object.keys(updated.apply).sort(), ['avatarUrl', 'displayName', 'email', 'emailVerified']);

  const existing = {
    identityKey: key,
    email: 'existing@example.invalid',
    emailVerified: true,
    displayName: 'Old Name',
  };
  const unverified = resolveGoogleProfileUpdate(
    baseClaims({ email: 'attacker@example.invalid', email_verified: false, name: 'New Name' }),
    { existing },
  );
  assert.equal('email' in unverified.apply, false);
  assert.equal('emailVerified' in unverified.apply, false);
  assert.deepEqual([...unverified.skipped], ['email_unverified']);
  const merged = { ...existing, ...unverified.apply };
  assert.equal(merged.email, 'existing@example.invalid');
  assert.equal(merged.emailVerified, true);
  assert.equal(merged.displayName, 'New Name');

  assert.equal('email' in resolveGoogleProfileUpdate(baseClaims({ email_verified: 'true' })).apply, false);
  // a matching email on a different subject can never be used to link/update the account
  expectCode(
    () => resolveGoogleProfileUpdate(claims, { existing: { identityKey: 'google:somebody-else', email: claims.email } }),
    'identity_key_mismatch',
  );
  const bad = resolveGoogleProfileUpdate(
    baseClaims({ picture: 'http://insecure.example/a.png', name: 'x'.repeat(201) }),
    {},
  );
  assert.equal('avatarUrl' in bad.apply, false);
  assert.equal('displayName' in bad.apply, false);
  assert.deepEqual([...bad.skipped].sort(), ['avatar_rejected', 'name_rejected']);

  // the normalized identity from verifyGoogleIdTokenClaims is accepted directly
  const opts = { clientId: CLIENT_ID, nonce: NONCE, now: T0 };
  const verifiedIdentity = verifyGoogleIdTokenClaims(baseClaims(), opts);
  const viaIdentity = resolveGoogleProfileUpdate(verifiedIdentity, { existing });
  assert.equal(viaIdentity.identityKey, key);
  assert.equal(viaIdentity.apply.email, 'owner@example.invalid');
  assert.equal(viaIdentity.apply.emailVerified, true);
  assert.equal(viaIdentity.apply.displayName, 'Owner Person');
  const unverifiedIdentity = verifyGoogleIdTokenClaims(baseClaims({ email_verified: false }), opts);
  const viaUnverified = resolveGoogleProfileUpdate(unverifiedIdentity, { existing });
  assert.equal('email' in viaUnverified.apply, false);
  assert.deepEqual([...viaUnverified.skipped], ['email_unverified']);
  expectCode(
    () => resolveGoogleProfileUpdate({ ...verifiedIdentity, identityKey: 'google:wrong' }),
    'invalid_identity_key',
  );
});

test('sessions store only token hashes and enforce named channel isolation', () => {
  const store = createSessionStore({ idleTtlMs: 10_000, absoluteTtlMs: 100_000, reAuthWindowMs: 1_000 });
  const issued = store.issue({ userId: 'user-1', identityKey: googleIdentityKey('sub-1'), channel: WEB, now: T0 });
  const { token, session } = issued;
  assert.match(token, /^shsess_[A-Za-z0-9_-]{43}$/);
  assert.equal(session.channel, WEB);
  assert.equal(session.identityKey, 'google:sub-1');
  assert.equal(session.status, 'active');
  assert.equal(session.createdAt, T0);
  assert.equal(session.lastSeenAt, T0);
  assert.equal(session.absoluteExpiresAt, T0 + 100_000);
  assert.equal('tokenHash' in session, false);
  const expectedHash = `sha256:${createHash('sha256').update(token).digest('hex')}`;
  assert.equal(hashSessionToken(token), expectedHash);
  const snapshot = store.snapshot();
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].tokenHash, expectedHash);
  assert.equal(JSON.stringify(snapshot).includes(token), false);
  assert.equal(JSON.stringify(session).includes(token), false);
  for (const value of Object.values(snapshot[0])) assert.notEqual(value, token);
  assert.notEqual(expectedHash, token);

  const authed = store.authenticate(token, { channel: WEB, now: T0 + 100 });
  assert.equal(authed.id, session.id);
  assert.equal(authed.lastSeenAt, T0 + 100);
  expectCode(() => store.authenticate(token, { channel: DESKTOP, now: T0 + 100 }), 'session_channel_mismatch');
  expectCode(
    () => store.authenticate('shsess_not-a-real-token', { channel: WEB, now: T0 + 100 }),
    'session_invalid',
  );
  expectCode(() => store.authenticate(token, { channel: 'tv', now: T0 + 100 }), 'invalid_channel');
  expectCode(
    () => store.issue({ userId: 'user-1', identityKey: 'owner@example.invalid', channel: WEB, now: T0 + 100 }),
    'invalid_identity_key',
  );
  expectCode(
    () => store.issue({ userId: 'user-1', identityKey: 'google:owner@example.invalid', channel: WEB, now: T0 + 100 }),
    'invalid_identity_key',
  );
  expectCode(
    () => store.issue({ userId: 'user-1', identityKey: 'google:sub-1', channel: 'tv', now: T0 + 100 }),
    'invalid_channel',
  );

  const desktop = store.issue({ userId: 'user-1', identityKey: 'google:sub-1', channel: DESKTOP, now: T0 + 50 });
  expectCode(() => store.authenticate(desktop.token, { channel: WEB, now: T0 + 150 }), 'session_channel_mismatch');
  assert.equal(store.authenticate(desktop.token, { channel: DESKTOP, now: T0 + 150 }).channel, DESKTOP);

  const onlyDesktop = createSessionStore({ channels: [DESKTOP] });
  expectCode(
    () => onlyDesktop.issue({ userId: 'u', identityKey: 'google:s', channel: WEB, now: T0 }),
    'invalid_channel',
  );
  onlyDesktop.issue({ userId: 'u', identityKey: 'google:s', channel: DESKTOP, now: T0 });
});

test('rotation invalidates the old token; reuse revokes the session; idle and absolute TTLs hold', () => {
  const store = createSessionStore({ idleTtlMs: 1_000, absoluteTtlMs: 10_000, reAuthWindowMs: 1_000 });
  const first = store.issue({ userId: 'u', identityKey: googleIdentityKey('sub-1'), channel: WEB, now: T0 });
  const rotated = store.rotate(first.token, { channel: WEB, now: T0 + 400 });
  assert.notEqual(rotated.token, first.token);
  assert.equal(rotated.session.rotationCount, 1);
  assert.equal(rotated.session.createdAt, T0);
  assert.equal(rotated.session.absoluteExpiresAt, T0 + 10_000);
  assert.equal(rotated.session.lastSeenAt, T0 + 400);
  assert.notEqual(hashSessionToken(rotated.token), hashSessionToken(first.token));
  assert.equal(JSON.stringify(store.snapshot()).includes(rotated.token), false);
  assert.equal(JSON.stringify(store.snapshot()).includes(first.token), false);
  // presenting a rotated token is reuse: the whole session family is revoked
  expectCode(() => store.authenticate(first.token, { channel: WEB, now: T0 + 500 }), 'session_token_reused');
  expectCode(() => store.authenticate(rotated.token, { channel: WEB, now: T0 + 500 }), 'session_revoked');
  assert.equal(store.getSession(first.session.id, { now: T0 + 500 }).status, 'revoked');
  expectCode(() => store.rotate(rotated.token, { channel: WEB, now: T0 + 500 }), 'session_revoked');

  // with reuse detection off the old token is simply invalid; the new one survives
  const plain = createSessionStore({ idleTtlMs: 1_000, absoluteTtlMs: 10_000, detectRotationReuse: false });
  const a = plain.issue({ userId: 'u', identityKey: 'google:sub-1', channel: WEB, now: T0 });
  const b = plain.rotate(a.token, { channel: WEB, now: T0 + 100 });
  expectCode(() => plain.authenticate(a.token, { channel: WEB, now: T0 + 200 }), 'session_invalid');
  assert.equal(plain.authenticate(b.token, { channel: WEB, now: T0 + 200 }).id, a.session.id);
  expectCode(() => plain.rotate(a.token, { channel: WEB, now: T0 + 200 }), 'session_invalid');
  expectCode(() => plain.rotate(b.token, { channel: DESKTOP, now: T0 + 200 }), 'session_channel_mismatch');

  // idle TTL boundary is >= idleTtlMs since the last activity
  const idle = createSessionStore({ idleTtlMs: 1_000, absoluteTtlMs: 100_000 });
  const s = idle.issue({ userId: 'u', identityKey: 'google:sub-1', channel: WEB, now: T0 });
  assert.equal(idle.authenticate(s.token, { channel: WEB, now: T0 + 999 }).lastSeenAt, T0 + 999);
  assert.equal(idle.authenticate(s.token, { channel: WEB, now: T0 + 1_998 }).lastSeenAt, T0 + 1_998);
  expectCode(() => idle.authenticate(s.token, { channel: WEB, now: T0 + 2_998 }), 'session_expired_idle');
  assert.equal(idle.getSession(s.session.id, { now: T0 + 2_998 }).status, 'expired_idle');
  const noTouch = idle.issue({ userId: 'u2', identityKey: 'google:sub-2', channel: WEB, now: T0 });
  idle.authenticate(noTouch.token, { channel: WEB, now: T0 + 999, touch: false });
  expectCode(() => idle.authenticate(noTouch.token, { channel: WEB, now: T0 + 1_000 }), 'session_expired_idle');

  // absolute TTL is fixed at issue and never extended by activity, rotation or re-auth
  const abs = createSessionStore({ idleTtlMs: 1_000, absoluteTtlMs: 2_000, detectRotationReuse: false });
  const fixed = abs.issue({ userId: 'u', identityKey: 'google:sub-1', channel: WEB, now: T0 });
  abs.authenticate(fixed.token, { channel: WEB, now: T0 + 500 });
  const r = abs.rotate(fixed.token, { channel: WEB, now: T0 + 700 });
  assert.equal(r.session.absoluteExpiresAt, T0 + 2_000);
  abs.authenticate(r.token, { channel: WEB, now: T0 + 1_400 });
  expectCode(() => abs.authenticate(r.token, { channel: WEB, now: T0 + 2_000 }), 'session_expired_absolute');
  assert.equal(abs.getSession(fixed.session.id, { now: T0 + 2_000 }).status, 'expired_absolute');
});

test('lock requires fresh re-auth inside the window and rotates; sign-out-everywhere revokes every channel', () => {
  const store = createSessionStore({
    idleTtlMs: 10_000,
    absoluteTtlMs: 100_000,
    reAuthWindowMs: 500,
    detectRotationReuse: false,
  });
  const a = store.issue({ userId: 'user-1', identityKey: googleIdentityKey('sub-1'), channel: WEB, now: T0 });
  const b = store.issue({ userId: 'user-1', identityKey: googleIdentityKey('sub-2'), channel: DESKTOP, now: T0 });
  const other = store.issue({ userId: 'user-2', identityKey: googleIdentityKey('sub-3'), channel: WEB, now: T0 });

  const locked = store.lock(a.session.id, { now: T0 + 10 });
  assert.equal(locked.locked, true);
  assert.equal(locked.status, 'locked');
  expectCode(() => store.authenticate(a.token, { channel: WEB, now: T0 + 20 }), 'session_locked');
  assert.equal(store.authenticate(b.token, { channel: DESKTOP, now: T0 + 20 }).status, 'active');

  expectCode(
    () => store.reauth(a.session.id, { reauthenticatedAt: T0 - 600, now: T0 + 20 }),
    'reauth_required',
  );
  expectCode(() => store.reauth(a.session.id, { reauthenticatedAt: T0 + 30, now: T0 + 20 }), 'reauth_required');
  expectCode(() => store.reauth(a.session.id, { reauthenticatedAt: undefined, now: T0 + 20 }), 'reauth_required');
  assert.equal(store.getSession(a.session.id, { now: T0 + 20 }).locked, true);
  const fresh = store.reauth(a.session.id, { reauthenticatedAt: T0 + 15, now: T0 + 20 });
  assert.equal(fresh.session.locked, false);
  assert.equal(fresh.session.status, 'active');
  assert.equal(fresh.session.lastReauthAt, T0 + 15);
  assert.notEqual(fresh.token, a.token);
  expectCode(() => store.authenticate(a.token, { channel: WEB, now: T0 + 21 }), 'session_invalid');
  assert.equal(store.authenticate(fresh.token, { channel: WEB, now: T0 + 21 }).id, a.session.id);

  assert.equal(store.assertRecentReauth(a.session.id, { now: T0 + 515, maxAgeMs: 500 }).reauthenticatedAt, T0 + 15);
  expectCode(
    () => store.assertRecentReauth(a.session.id, { now: T0 + 516, maxAgeMs: 500 }),
    'reauth_required',
  );
  assert.ok(store.assertRecentReauth(b.session.id, { now: T0 + 500 }).sessionId);
  expectCode(() => store.assertRecentReauth(b.session.id, { now: T0 + 501 }), 'reauth_required');

  assert.equal(store.listSessions('user-1', { now: T0 + 30 }).length, 2);
  const out = store.signOutEverywhere('user-1', { now: T0 + 40 });
  assert.equal(out.revokedCount, 2);
  assert.deepEqual([...out.sessionIds].sort(), [a.session.id, b.session.id].sort());
  expectCode(() => store.authenticate(fresh.token, { channel: WEB, now: T0 + 41 }), 'session_revoked');
  expectCode(() => store.authenticate(b.token, { channel: DESKTOP, now: T0 + 41 }), 'session_revoked');
  assert.equal(store.authenticate(other.token, { channel: WEB, now: T0 + 41 }).status, 'active');
  assert.equal(store.signOutEverywhere('user-1', { now: T0 + 42 }).revokedCount, 0);
  assert.equal(store.listSessions('user-1', { includeRevoked: true, now: T0 + 42 }).length, 2);
  assert.equal(store.listSessions('user-1', { now: T0 + 42 }).length, 0);
  expectCode(
    () => store.reauth(a.session.id, { reauthenticatedAt: T0 + 30, now: T0 + 43 }),
    'session_revoked',
  );
  const revoked = store.revokeByToken(other.token, { now: T0 + 44 });
  assert.equal(revoked.revoked, true);
  expectCode(() => store.authenticate(other.token, { channel: WEB, now: T0 + 45 }), 'session_revoked');
  expectCode(() => store.revoke('missing-session', { now: T0 + 46 }), 'session_invalid');

  const exp = store.issue({ userId: 'user-3', identityKey: 'google:sub-4', channel: WEB, now: T0 });
  expectCode(
    () => store.reauth(exp.session.id, { reauthenticatedAt: T0 + 10_000 - 10, now: T0 + 10_000 }),
    'session_expired_idle',
  );
});

test('test-only loopback IdP refuses to start unless SHALL_TEST_ONLY_IDP=1', async () => {
  const prior = process.env[TEST_ONLY_LOOPBACK_IDP_ENV];
  delete process.env[TEST_ONLY_LOOPBACK_IDP_ENV];
  try {
    await expectReject(
      () => startLoopbackTestIdentityProvider({ redirectUri: REDIRECT }),
      'test_only_idp_disabled',
    );
  } finally {
    if (prior !== undefined) process.env[TEST_ONLY_LOOPBACK_IDP_ENV] = prior;
  }
});

test('loopback test IdP end-to-end: authorize, bound callback, PKCE exchange, RS256 token, identity', async (t) => {
  const callback = await startCallbackListener();
  t.after(() => callback.close());
  const clock = { ms: T0 };
  const user = {
    sub: 'test-google-subject-0001',
    email: 'owner@example.invalid',
    email_verified: true,
    name: 'Owner Person',
    picture: 'https://example.invalid/avatar.png',
  };

  const prior = process.env[TEST_ONLY_LOOPBACK_IDP_ENV];
  process.env[TEST_ONLY_LOOPBACK_IDP_ENV] = '1';
  let provider;
  try {
    provider = await startLoopbackTestIdentityProvider({
      redirectUri: callback.redirectUri,
      users: [user],
      clock: () => clock.ms,
      codeTtlMs: 60_000,
      idTokenTtlMs: 300_000,
    });
  } finally {
    if (prior === undefined) delete process.env[TEST_ONLY_LOOPBACK_IDP_ENV];
    else process.env[TEST_ONLY_LOOPBACK_IDP_ENV] = prior;
  }
  t.after(() => provider.close());

  assert.equal(provider.testOnly, true);
  assert.equal(provider.issuer, 'https://accounts.google.com');
  assert.ok(provider.baseUrl.startsWith('http://127.0.0.1:'));

  const clientId = provider.clientId;
  const store = createAuthAttemptStore({ allowedReturnTargets: ['/v3'], ttlMs: 60_000 });
  const binding = 'loopback-test-browser-binding';
  const started = store.beginGoogleAuthorization({
    clientId,
    redirectUri: callback.redirectUri,
    returnTo: '/v3/account',
    channel: WEB,
    binding,
    authorizationEndpoint: provider.authorizationEndpoint,
    loginHint: 'owner@example.invalid',
    now: clock.ms,
  });
  assert.ok(started.url.startsWith(provider.authorizationEndpoint));

  const authResponse = await fetch(started.url, { redirect: 'manual' });
  assert.equal(authResponse.status, 302);
  const location = authResponse.headers.get('location');
  assert.ok(location.startsWith(callback.redirectUri));
  const callbackResponse = await fetch(location, { redirect: 'manual' });
  assert.equal(callbackResponse.status, 200);
  assert.equal(callback.received.length, 1);
  assert.equal(callback.received[0].startsWith(callback.redirectUri), true);

  const grant = store.handleCallback({
    callbackUrl: callback.received[0],
    binding,
    channel: WEB,
    now: clock.ms,
  });
  assert.equal(grant.returnTo, '/v3/account');
  assert.equal(grant.channel, WEB);
  assert.equal(grant.nonce, new URL(started.url).searchParams.get('nonce'));
  assert.equal(grant.codeVerifier.length, 43);
  assert.equal(store.peek(started.attemptId).status, 'consumed');
  expectCode(
    () => store.handleCallback({ callbackUrl: callback.received[0], binding, channel: WEB, now: clock.ms }),
    'attempt_replayed',
  );

  const tokenRequest = (code, verifier) =>
    fetch(provider.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: callback.redirectUri,
        client_id: clientId,
        code_verifier: verifier,
      }).toString(),
    });
  const tokenResponse = await tokenRequest(grant.code, grant.codeVerifier);
  assert.equal(tokenResponse.status, 200);
  const tokens = await tokenResponse.json();
  assert.equal(tokens.token_type, 'Bearer');
  assert.equal(tokens.scope, 'openid email profile');
  assert.equal(tokens.id_token.split('.').length, 3);
  const replayExchange = await tokenRequest(grant.code, grant.codeVerifier);
  assert.equal(replayExchange.status, 400);
  assert.equal((await replayExchange.json()).error, 'invalid_grant');

  const identity = await verifyGoogleIdToken({
    idToken: tokens.id_token,
    clientId,
    nonce: grant.nonce,
    verifySignature: provider.verifySignature,
    now: clock.ms,
  });
  assert.equal(identity.identityKey, `google:${user.sub}`);
  assert.equal(identity.provider, 'google');
  assert.equal(identity.email, user.email);
  assert.equal(identity.emailVerified, true);
  assert.equal(identity.displayName, user.name);
  assert.equal(identity.avatarUrl, user.picture);
  assert.equal(identity.issuer, 'https://accounts.google.com');
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: tokens.id_token,
        clientId,
        nonce: 'different-nonce-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        verifySignature: provider.verifySignature,
        now: clock.ms,
      }),
    'id_token_nonce_mismatch',
  );

  const [headerPart, payloadPart, signaturePart] = tokens.id_token.split('.');
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')), sub: 'somebody-else' }),
  ).toString('base64url');
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: `${headerPart}.${tamperedPayload}.${signaturePart}`,
        clientId,
        nonce: grant.nonce,
        verifySignature: provider.verifySignature,
        now: clock.ms,
      }),
    'id_token_signature_invalid',
  );

  const jwks = await (await fetch(provider.jwksUri)).json();
  assert.equal(jwks.keys.length, 1);
  assert.equal(jwks.keys[0].alg, 'RS256');
  assert.equal(jwks.keys[0].kid, JSON.parse(Buffer.from(headerPart, 'base64url').toString('utf8')).kid);
  assert.equal('d' in jwks.keys[0], false);

  // validly signed tokens with wrong nonce/issuer/audience/azp/exp/nbf still fail claim checks
  const signed = (claims) => provider.signTestIdToken({ nonce: grant.nonce, ...claims });
  const verifySigned = (idToken) =>
    verifyGoogleIdToken({
      idToken,
      clientId,
      nonce: grant.nonce,
      verifySignature: provider.verifySignature,
      now: clock.ms,
    });
  await expectReject(() => verifySigned(signed({ nonce: 'not-the-nonce-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })), 'id_token_nonce_mismatch');
  await expectReject(() => verifySigned(signed({ iss: 'https://evil.example' })), 'id_token_issuer_invalid');
  await expectReject(() => verifySigned(signed({ aud: 'other-client.apps.googleusercontent.com' })), 'id_token_audience_invalid');
  await expectReject(
    () => verifySigned(signed({ aud: [clientId, 'other-client.apps.googleusercontent.com'] })),
    'id_token_azp_missing',
  );
  await expectReject(
    () =>
      verifySigned(
        signed({ aud: [clientId, 'other-client.apps.googleusercontent.com'], azp: 'other-client.apps.googleusercontent.com' }),
      ),
    'id_token_azp_invalid',
  );
  await expectReject(
    () => verifySigned(signed({ exp: Math.floor(clock.ms / 1000) - 1 })),
    'id_token_expired',
  );
  await expectReject(
    () => verifySigned(signed({ nbf: Math.floor(clock.ms / 1000) + 30 })),
    'id_token_not_yet_valid',
  );
  assert.equal(
    (
      await verifySigned(
        signed({ aud: [clientId, 'other-client.apps.googleusercontent.com'], azp: clientId }),
      )
    ).identityKey,
    `google:${user.sub}`,
  );

  // PKCE: wrong verifier is refused and burns the code; offline access is refused at authorize
  const second = store.beginGoogleAuthorization({
    clientId,
    redirectUri: callback.redirectUri,
    channel: WEB,
    binding,
    authorizationEndpoint: provider.authorizationEndpoint,
    now: clock.ms,
  });
  const secondLocation = (await fetch(second.url, { redirect: 'manual' })).headers.get('location');
  assert.ok(secondLocation.startsWith(callback.redirectUri));
  const grant2 = store.handleCallback({ callbackUrl: secondLocation, binding, channel: WEB, now: clock.ms });
  const wrongPkce = await tokenRequest(grant2.code, createPkcePair().verifier);
  assert.equal(wrongPkce.status, 400);
  assert.equal((await wrongPkce.json()).error, 'invalid_grant');
  const burned = await tokenRequest(grant2.code, grant2.codeVerifier);
  assert.equal(burned.status, 400);
  const offlineAttempt = await fetch(`${second.url}&access_type=offline`, { redirect: 'manual' });
  assert.equal(offlineAttempt.status, 400);
  await expectReject(
    () =>
      verifyGoogleIdToken({
        idToken: tokens.id_token,
        clientId,
        nonce: grant.nonce,
        verifySignature: provider.verifySignature,
        now: clock.ms + 300_000,
      }),
    'id_token_expired',
  );

  // provider-side denial redirect is bound to state and cancels only that attempt
  const third = store.beginGoogleAuthorization({
    clientId,
    redirectUri: callback.redirectUri,
    channel: WEB,
    binding,
    authorizationEndpoint: provider.authorizationEndpoint,
    now: clock.ms,
  });
  const deniedLocation = (await fetch(`${third.url}&test_deny=1`, { redirect: 'manual' })).headers.get('location');
  assert.ok(deniedLocation.includes('error=access_denied'));
  expectCode(
    () => store.handleCallback({ callbackUrl: deniedLocation, binding, channel: WEB, now: clock.ms }),
    'authorization_denied',
  );
  assert.equal(store.peek(third.attemptId).status, 'cancelled');
});

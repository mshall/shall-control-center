// V6.5 §6 — browser-return reliability for provider OAuth callbacks.
//
// Regression: the first-party session cookie is SameSite=Strict, so a provider's
// top-level redirect back to the loopback callback carries no session cookie in
// a real browser. Begin now sets a narrow HttpOnly SameSite=Lax binding cookie
// (Path=/api/v1/plugins/connections, Max-Age = attempt TTL) whose SHA-256 hash
// is stored against the state-indexed attempt. These tests drive the real Hono
// routes through app.request, a real gated loopback identity provider for the
// session, and the real gated loopback OAuth provider for the PKCE exchange.
// No vendor network, no real keychain; every value is a synthetic fixture.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';
import {
  ConnectionError, CONNECTION_ERROR_CODES, createConnectionLifecycle, defineProviderFlow,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const BINDING_COOKIE = 'shall_plugin_connection_binding';
const BINDING_PATH = '/api/v1/plugins/connections';
const FIXTURE_PROVIDER = 'fixture-required';
const LIFECYCLE_PROVIDER = 'fixture-lifecycle';
const LOOPBACK_PROVIDER = 'fixture-loopback-browser';

// ---------------------------------------------------------------------------
// Generic fixtures / helpers
// ---------------------------------------------------------------------------

function flowDefinition(providerId, overrides = {}) {
  return {
    providerId,
    displayName: `Fixture Provider ${providerId}`,
    authorizationEndpoint: `https://${providerId}.fixture.invalid/oauth/authorize`,
    tokenEndpoint: `https://${providerId}.fixture.invalid/oauth/token`,
    clientId: 'fixture-public-client-id',
    redirectUri: `https://localhost/api/v1/plugins/connections/${providerId}/callback`,
    scopes: { requested: ['read:account', 'write:projects'] },
    capabilities: [
      { id: 'account.read', title: 'Read the account', requiresScopes: ['read:account'] },
      { id: 'projects.write', title: 'Write projects', requiresScopes: ['write:projects'] },
    ],
    ...overrides,
  };
}

function memoryVaultEnvironment() {
  const store = createMemoryCredentialStore();
  const created = [];
  return {
    store,
    created,
    factory: ({ userKey, workspaceId, providerId }) => {
      const vault = createCredentialVault({ store });
      created.push({ userKey, workspaceId, providerId, vault });
      return vault;
    },
  };
}

async function call(app, method, path, { body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(path.startsWith('http') ? path : `http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* HTML / plain text */ }
  return { res, status: res.status, text, json };
}

async function begin(app, { provider = FIXTURE_PROVIDER, body = {}, headers = {} } = {}) {
  const result = await call(app, 'POST', `/api/v1/plugins/connections/${provider}/begin`, {
    body: { returnTarget: { windowId: 'fixture-window', route: '/v3' }, ...body },
    headers,
  });
  if (result.status !== 200) return { ...result, state: null };
  const state = new URL(result.json.authorizationUrl).searchParams.get('state');
  return { ...result, state };
}

function callbackPath(state, { provider = FIXTURE_PROVIDER, extra = '' } = {}) {
  return `/api/v1/plugins/connections/${provider}/callback?code=fixture-auth-code&state=${encodeURIComponent(state ?? '')}${extra}`;
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0 || pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

function cookieAttributes(info) {
  const map = new Map();
  for (const attribute of info.attributes) {
    const eq = attribute.indexOf('=');
    map.set(eq < 0 ? attribute.toLowerCase() : attribute.slice(0, eq).toLowerCase(), eq < 0 ? true : attribute.slice(eq + 1));
  }
  return map;
}

async function withEnv(overrides, run) {
  const saved = {};
  for (const [key, value] of Object.entries(overrides)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try { return await run(); }
  finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function makeLifecycle({ now = null, attemptTtlMs = null } = {}) {
  const flow = defineProviderFlow(flowDefinition(LIFECYCLE_PROVIDER));
  const vault = createCredentialVault({ store: createMemoryCredentialStore() });
  const lifecycle = createConnectionLifecycle({
    flows: [flow],
    vault,
    ...(now ? { now } : {}),
    ...(attemptTtlMs ? { attemptTtlMs } : {}),
    verifyAuthorization: async () => ({
      identity: { subject: 'fixture-subject' },
      grantedScopes: ['read:account', 'write:projects'],
      credentials: { accessToken: 'fixture-access-token' },
      expiresIn: 3600,
    }),
  });
  return { lifecycle, flow };
}

async function startLifecycleAttempt(lifecycle) {
  const started = await lifecycle.beginAuthorization({
    providerId: LIFECYCLE_PROVIDER,
    userKey: 'fixture-user',
    workspaceId: 'fixture-workspace',
    returnTarget: { windowId: 'fixture-window', route: '/v3' },
  });
  assert.equal(started.ok, true);
  const state = new URL(started.authorizationUrl).searchParams.get('state');
  return {
    state,
    callbackUrl: `https://localhost/api/v1/plugins/connections/${LIFECYCLE_PROVIDER}/callback?code=fixture-code&state=${encodeURIComponent(state)}`,
  };
}

function assertAttemptContext(outcome, providerId = LIFECYCLE_PROVIDER) {
  assert.equal(outcome.ok, false);
  assert.equal(outcome.providerId, providerId);
  assert.deepEqual(outcome.returnTarget, { windowId: 'fixture-window', route: '/v3' });
}

// ---------------------------------------------------------------------------
// 1. defineProviderFlow: omitted / empty `scopes.required` is valid
// ---------------------------------------------------------------------------

test('V6.5 provider callback: defineProviderFlow accepts omitted/empty required scopes and preserves validation', async () => {
  const omitted = defineProviderFlow(flowDefinition('fixture-omitted-required'));
  assert.deepEqual(omitted.scopes.required, []);
  assert.deepEqual(omitted.scopes.requested, ['read:account', 'write:projects']);

  const empty = defineProviderFlow(flowDefinition('fixture-empty-required', {
    scopes: { requested: ['read:account', 'write:projects'], required: [] },
  }));
  assert.deepEqual(empty.scopes.required, []);

  const explicit = defineProviderFlow(flowDefinition('fixture-explicit-required', {
    scopes: { requested: ['read:account', 'write:projects'], required: ['read:account'] },
  }));
  assert.deepEqual(explicit.scopes.required, ['read:account']);

  const isInvalidRequest = (error) => error instanceof ConnectionError
    && error.code === CONNECTION_ERROR_CODES.INVALID_REQUEST;

  for (const required of ['read:account', null, 3, { 0: 'read:account' }]) {
    assert.throws(
      () => defineProviderFlow(flowDefinition('fixture-bad-required', {
        scopes: { requested: ['read:account'], required },
      })),
      isInvalidRequest,
      `required=${JSON.stringify(required)} must stay invalid`,
    );
  }
  assert.throws(
    () => defineProviderFlow(flowDefinition('fixture-required-not-requested', {
      scopes: { requested: ['read:account'], required: ['write:projects'] },
    })),
    isInvalidRequest,
    'a required scope must still be listed in requested',
  );
  assert.throws(
    () => defineProviderFlow(flowDefinition('fixture-empty-requested', {
      scopes: { requested: [], required: [] },
    })),
    isInvalidRequest,
    'requested scopes must still be non-empty',
  );
  assert.throws(
    () => defineProviderFlow(flowDefinition('fixture-empty-capability-scopes', {
      capabilities: [{ id: 'account.read', title: 'Read account', requiresScopes: [] }],
    })),
    isInvalidRequest,
    'capability requiresScopes validation is unchanged',
  );

  // createConnectionLifecycle re-defines every flow; it used to throw for a
  // flow with no required scope, which made such flows impossible to use.
  const vault = createCredentialVault({ store: createMemoryCredentialStore() });
  const lifecycle = createConnectionLifecycle({
    flows: [omitted],
    vault,
    verifyAuthorization: async () => ({
      identity: { subject: 'fixture-subject' },
      grantedScopes: ['read:account'],
      credentials: { accessToken: 'fixture-access-token' },
    }),
  });
  const started = await lifecycle.beginAuthorization({
    providerId: 'fixture-omitted-required',
    userKey: 'fixture-user',
    workspaceId: 'fixture-workspace',
    returnTarget: { windowId: 'fixture-window', route: '/v3' },
  });
  assert.equal(started.ok, true, 'a lifecycle with an empty/omitted required list must construct and begin');
});

// ---------------------------------------------------------------------------
// 2. completeAuthorization thrown binding failures keep providerId/returnTarget
// ---------------------------------------------------------------------------

test('V6.5 provider callback: thrown completeAuthorization failures keep safe providerId/returnTarget context', async () => {
  const { lifecycle } = makeLifecycle();
  const first = await startLifecycleAttempt(lifecycle);

  const wrongProvider = await lifecycle.completeAuthorization({
    callback: first.callbackUrl, windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: 'other-provider',
  });
  assert.equal(wrongProvider.error.code, 'provider_mismatch');
  assertAttemptContext(wrongProvider);

  const wrongWindow = await lifecycle.completeAuthorization({
    callback: first.callbackUrl, windowId: 'other-window', activeUserKey: 'fixture-user', providerId: LIFECYCLE_PROVIDER,
  });
  assert.equal(wrongWindow.error.code, 'return_target_mismatch');
  assertAttemptContext(wrongWindow);

  const wrongCallback = await lifecycle.completeAuthorization({
    callback: `https://evil.example/callback?code=fixture-code&state=${encodeURIComponent(first.state)}`,
    windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: LIFECYCLE_PROVIDER,
  });
  assert.equal(wrongCallback.error.code, 'callback_mismatch');
  assertAttemptContext(wrongCallback);

  // The rejected bindings above must not have consumed the still-valid attempt.
  const completed = await lifecycle.completeAuthorization({
    callback: first.callbackUrl, windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: LIFECYCLE_PROVIDER,
  });
  assert.equal(completed.ok, true, JSON.stringify(completed));
  assert.equal(completed.status, 'Connected');
  assert.equal(completed.providerId, LIFECYCLE_PROVIDER);
  assert.deepEqual(completed.returnTarget, { windowId: 'fixture-window', route: '/v3' });

  const replayed = await lifecycle.completeAuthorization({
    callback: first.callbackUrl, windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: LIFECYCLE_PROVIDER,
  });
  assert.equal(replayed.error.code, 'attempt_replayed');
  assertAttemptContext(replayed);

  // Errors before an attempt is identified must not fabricate context.
  const missingState = await lifecycle.completeAuthorization({
    callback: `https://localhost/api/v1/plugins/connections/${LIFECYCLE_PROVIDER}/callback?code=fixture-code`,
    windowId: 'fixture-window', activeUserKey: 'fixture-user',
  });
  assert.equal(missingState.error.code, 'missing_state');
  assert.equal(missingState.providerId, undefined);
  assert.equal(missingState.returnTarget, undefined);
  const unknownState = await lifecycle.completeAuthorization({
    callback: `https://localhost/api/v1/plugins/connections/${LIFECYCLE_PROVIDER}/callback?code=fixture-code&state=fixture-unknown-state`,
    windowId: 'fixture-window', activeUserKey: 'fixture-user',
  });
  assert.equal(unknownState.error.code, 'state_mismatch');
  assert.equal(unknownState.providerId, undefined);
  assert.equal(unknownState.returnTarget, undefined);

  // user_switched and attempt_expired are thrown too: both now carry context.
  const { lifecycle: switchedLifecycle } = makeLifecycle();
  const switchedAttempt = await startLifecycleAttempt(switchedLifecycle);
  const switched = await switchedLifecycle.completeAuthorization({
    callback: switchedAttempt.callbackUrl, windowId: 'fixture-window', activeUserKey: 'other-user', providerId: LIFECYCLE_PROVIDER,
  });
  assert.equal(switched.error.code, 'user_switched');
  assertAttemptContext(switched);

  let now = 1_700_000_000_000;
  const { lifecycle: expiringLifecycle } = makeLifecycle({ now: () => now, attemptTtlMs: 10_000 });
  const expiringAttempt = await startLifecycleAttempt(expiringLifecycle);
  now += 10_000;
  const expired = await expiringLifecycle.completeAuthorization({
    callback: expiringAttempt.callbackUrl, windowId: 'fixture-window', activeUserKey: 'fixture-user', providerId: LIFECYCLE_PROVIDER,
  });
  assert.equal(expired.error.code, 'attempt_expired');
  assertAttemptContext(expired);
});

// ---------------------------------------------------------------------------
// 3. Real gated loopback provider + browser-style top-level callback
// ---------------------------------------------------------------------------

const AUTH_CLIENT_ID = '1234567890-w76test.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w76-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43174/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w76-owner', email: 'w76-owner@example.invalid', email_verified: true,
  name: 'W76 Owner', picture: 'https://example.invalid/w76-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w76-second', email: 'w76-second@example.invalid', email_verified: true,
  name: 'W76 Second', picture: 'https://example.invalid/w76-second.png',
});

async function signIn(app, { params = {} } = {}) {
  const startRes = await call(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${startRes.text}`);
  const binding = setCookieInfo(startRes.res, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startRes.json.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w76-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: AUTH_ISSUER, subject,
    idempotencyKey: key ?? `w76-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w76-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w76_second';
  const userId = 'u_w76_second_owner';
  const workspaceId = 'w_w76_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W76 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w76-second@example.invalid', 'W76 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W76 Second Workspace');
  return { orgId, userId, workspaceId };
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: AUTH_CLIENT_ID, redirectUri: AUTH_REDIRECT_URI, clientSecret: AUTH_CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: AUTH_ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function startLoopbackProvider(t) {
  const state = { authorizeRequests: [], tokenRequests: [], codes: new Map(), tokens: new Map(), counter: 0 };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/authorize') {
      const query = Object.fromEntries(url.searchParams);
      state.authorizeRequests.push(query);
      const redirectUri = query.redirect_uri;
      let location;
      if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !query.code_challenge
        || query.code_challenge.length !== 43) {
        location = `${redirectUri}?error=invalid_request&state=${encodeURIComponent(query.state ?? '')}`;
      } else {
        state.counter += 1;
        const code = `fixture-loopback-code-${state.counter}`;
        state.codes.set(code, {
          challenge: query.code_challenge, redirectUri, scope: query.scope ?? '',
          clientId: query.client_id ?? '', nonce: query.nonce ?? '',
        });
        location = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(query.state ?? '')}&scope=${encodeURIComponent(query.scope ?? '')}`;
      }
      res.writeHead(302, { location }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const body = new URLSearchParams(await readRequestBody(req));
      state.tokenRequests.push({
        grantType: body.get('grant_type'), code: body.get('code'),
        redirectUri: body.get('redirect_uri'), clientId: body.get('client_id'),
        hasVerifier: typeof body.get('code_verifier') === 'string' && body.get('code_verifier').length > 0,
      });
      const pending = state.codes.get(body.get('code'));
      const verifier = body.get('code_verifier') ?? '';
      const matches = Boolean(pending) && createHash('sha256').update(verifier).digest('base64url') === pending.challenge;
      if (!pending || body.get('grant_type') !== 'authorization_code' || body.get('redirect_uri') !== pending.redirectUri
        || body.get('client_id') !== pending.clientId || !matches) {
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }
      state.codes.delete(body.get('code'));
      state.counter += 1;
      const accessToken = `fixture-loopback-access-token-${state.counter}`;
      state.tokens.set(accessToken, { sub: 'fixture-loopback-subject' });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        token_type: 'Bearer',
        access_token: accessToken,
        refresh_token: `fixture-loopback-refresh-token-${state.counter}`,
        expires_in: 3600,
        scope: pending.scope,
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/userinfo') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      if (!state.tokens.has(token)) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        sub: 'fixture-loopback-subject',
        preferred_username: 'fixture-loopback-user',
        email: 'fixture-loopback@example.invalid',
        name: 'Fixture Loopback User',
      }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { origin, state };
}

function loopbackDescriptor(loop) {
  return {
    providerId: LOOPBACK_PROVIDER,
    displayName: 'Fixture Loopback Provider (browser)',
    clientId: 'fixture-loopback-public-client',
    authorizationEndpoint: `${loop.origin}/authorize`,
    tokenEndpoint: `${loop.origin}/token`,
    userinfoEndpoint: `${loop.origin}/userinfo`,
    redirectUri: `${loop.origin}/api/v1/plugins/connections/${LOOPBACK_PROVIDER}/callback`,
    scopes: ['account.read', 'account.write'],
    capabilities: [
      { id: 'account.read', title: 'Read the loopback account', requiresScopes: ['account.read'] },
      { id: 'account.write', title: 'Write the loopback account', requiresScopes: ['account.write'] },
    ],
  };
}

function authEnv(idp) {
  return {
    SHALL_GOOGLE_CLIENT_ID: idp.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: AUTH_CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1',
    SHALL_AUTH_TEST_DATA: '1',
    SHALL_AUTH_COOKIE_SECURE: undefined,
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: '1',
    SHALL_PLUGIN_CONNECTION_TEST_DATA: '1',
    NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  };
}

async function authorizeAtProvider(authorizationUrl, providerOrigin) {
  const authUrl = new URL(authorizationUrl);
  assert.equal(authUrl.origin, providerOrigin);
  const authorize = await fetch(authUrl, { redirect: 'manual' });
  assert.equal(authorize.status, 302);
  const location = authorize.headers.get('location');
  assert.ok(location, 'loopback provider must redirect to the runtime callback');
  return { authorize, location };
}

test('V6.5 provider callback: a top-level provider redirect completes with only the Lax binding cookie (no Strict session) and returns to /v3', async (t) => {
  const idp = await startIdp();
  t.after(() => idp.close());
  const loop = await startLoopbackProvider(t);
  const descriptor = loopbackDescriptor(loop);
  const vaultEnv = memoryVaultEnvironment();

  await withEnv(authEnv(idp), async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
      authTestIdp: idp,
    });
    try {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const owner = await signIn(runtime.app);

      const started = await begin(runtime.app, {
        provider: LOOPBACK_PROVIDER,
        headers: { cookie: owner.cookie },
        body: { returnTarget: { windowId: 'browser-window', route: '/v3' } },
      });
      assert.equal(started.status, 200, started.text);
      assert.equal(started.state.length, 43);

      const binding = setCookieInfo(started.res, BINDING_COOKIE);
      assert.ok(binding, 'begin must set the attempt-binding cookie');
      const attrs = cookieAttributes(binding);
      assert.equal(attrs.get('path'), BINDING_PATH);
      assert.equal(attrs.get('httponly'), true);
      assert.equal(String(attrs.get('samesite')).toLowerCase(), 'lax');
      assert.equal(attrs.has('secure'), false, 'loopback http callback must not force Secure');
      const maxAge = Number(attrs.get('max-age'));
      assert.ok(maxAge >= 599 && maxAge <= 600, `Max-Age must mirror the 10-minute attempt TTL (got ${maxAge})`);
      assert.equal(binding.value.length, 43);
      assert.notEqual(binding.value, started.state);
      assert.equal(started.text.includes(binding.value), false, 'the begin JSON must not echo the raw binding value');

      // Still 401 without a session unless this is the callback path AND the
      // state-indexed attempt matches this binding cookie's hash.
      const unrelated = await call(runtime.app, 'GET',
        callbackPath('fixture-unrelated-state', { provider: LOOPBACK_PROVIDER }));
      assert.equal(unrelated.status, 401, unrelated.text);
      assert.equal(unrelated.json.code, 'auth/not-signed-in');

      const unrelatedWithBinding = await call(runtime.app, 'GET',
        callbackPath('fixture-unrelated-state', { provider: LOOPBACK_PROVIDER }),
        { headers: { cookie: `${BINDING_COOKIE}=${binding.value}` } });
      assert.equal(unrelatedWithBinding.status, 401, unrelatedWithBinding.text);

      const wrongCookie = await call(runtime.app, 'GET', callbackPath(started.state, { provider: LOOPBACK_PROVIDER }),
        { headers: { cookie: `${BINDING_COOKIE}=${randomBytes(32).toString('base64url')}` } });
      assert.equal(wrongCookie.status, 401, wrongCookie.text);
      assert.equal(wrongCookie.json.code, 'auth/not-signed-in');

      for (const [method, path] of [
        ['GET', '/api/v1/plugins/connections'],
        ['GET', '/api/v1/plugins/connections/status'],
        ['POST', `/api/v1/plugins/connections/${LOOPBACK_PROVIDER}/begin`],
      ]) {
        const res = await call(runtime.app, method, path, {
          headers: { cookie: `${BINDING_COOKIE}=${binding.value}` },
          body: method === 'POST' ? { returnTarget: { windowId: 'browser-window' } } : undefined,
        });
        assert.equal(res.status, 401, `${method} ${path} must not use the binding cookie`);
      }
      assert.equal(vaultEnv.store.size, 0, 'rejected callbacks must not store credentials');

      // Real loopback provider authorization: a 302 to the runtime callback.
      const { location } = await authorizeAtProvider(started.json.authorizationUrl, loop.origin);
      assert.ok(location.startsWith(descriptor.redirectUri));
      assert.equal(loop.state.authorizeRequests.length, 1);
      assert.equal(loop.state.authorizeRequests[0].code_challenge_method, 'S256');
      assert.equal(loop.state.authorizeRequests[0].state, started.state);

      // The browser follows the provider's top-level redirect. A real browser
      // sends the SameSite=Lax binding cookie here but NOT the Strict session
      // cookie; we send exactly the binding cookie and Accept: text/html.
      const browserCallback = await call(runtime.app, 'GET', location, {
        headers: {
          cookie: `${BINDING_COOKIE}=${binding.value}`,
          accept: 'text/html,application/xhtml+xml',
          'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
        },
      });
      assert.equal(browserCallback.status, 200, browserCallback.text);
      assert.match(browserCallback.res.headers.get('content-type') ?? '', /text\/html/);
      assert.equal(browserCallback.res.headers.get('cache-control'), 'no-store');
      assert.match(browserCallback.text, /Account connected/);
      assert.match(browserCallback.text, /Fixture Loopback User/);
      assert.match(browserCallback.text, /href="\/v3"/);
      assert.equal(loop.state.tokenRequests.length, 1);
      assert.equal(loop.state.tokenRequests[0].grantType, 'authorization_code');
      assert.equal(loop.state.tokenRequests[0].hasVerifier, true);
      assert.equal(loop.state.codes.size, 0, 'the loopback provider consumed its single-use code');
      assert.equal(vaultEnv.store.size, 1);

      const issuedTokens = [...loop.state.tokens.keys()];
      assert.equal(issuedTokens.length, 1);
      for (const forbidden of [binding.value, started.state, 'fixture-loopback-code-1', ...issuedTokens]) {
        assert.equal(browserCallback.text.includes(forbidden), false,
          `the HTML callback page must never contain a raw cookie/state/code/token value (${forbidden.slice(0, 8)}…)`);
      }

      const cleared = setCookieInfo(browserCallback.res, BINDING_COOKIE);
      assert.ok(cleared, 'the callback response must clear the binding cookie');
      assert.equal(cleared.value, '');
      const clearedAttrs = cookieAttributes(cleared);
      assert.equal(clearedAttrs.get('path'), BINDING_PATH);
      assert.equal(clearedAttrs.get('httponly'), true);
      assert.equal(String(clearedAttrs.get('samesite')).toLowerCase(), 'lax');
      assert.equal(clearedAttrs.get('max-age'), '0');

      // After the callback response the browser is back in the app at /v3,
      // where its SameSite=Strict session cookie is sent again and works.
      const returnedToV3 = await call(runtime.app, 'GET', '/v3', { headers: { cookie: owner.cookie } });
      assert.equal(returnedToV3.status, 200);
      assert.match(returnedToV3.res.headers.get('content-type') ?? '', /text\/html/);
      const list = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: owner.cookie } });
      assert.equal(list.status, 200, list.text);
      assert.equal(list.json.connections.length, 1);
      const connection = list.json.connections[0];
      assert.equal(connection.status, 'Connected');
      assert.equal(connection.account.subject, 'fixture-loopback-subject');
      assert.deepEqual(connection.grantedScopes, ['account.read', 'account.write']);
      assert.equal(list.text.includes('fixture-loopback-access-token'), false);
      const stored = await vaultEnv.created[0].vault.getSecret(connection.id);
      assert.match(stored.accessToken, /^fixture-loopback-access-token-/);

      // A replay of the consumed callback with the old binding value reaches
      // the lifecycle (state is known) but is still refused single-use.
      const replay = await call(runtime.app, 'GET', location, {
        headers: { cookie: `${BINDING_COOKIE}=${binding.value}` },
      });
      assert.equal(replay.status, 409, replay.text);
      assert.equal(replay.json.code, 'attempt_replayed');
      assert.equal(loop.state.tokenRequests.length, 1, 'a replay never re-runs the token exchange');
      const afterReplay = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: owner.cookie } });
      assert.equal(afterReplay.json.connections.length, 1);

      // An invalid/stale session cookie does not block a valid binding
      // admission: the gate falls back to the binding on a 401 session failure.
      const secondStart = await begin(runtime.app, {
        provider: LOOPBACK_PROVIDER,
        headers: { cookie: owner.cookie },
        body: { returnTarget: { windowId: 'browser-window-2', route: '/v3' } },
      });
      assert.equal(secondStart.status, 200, secondStart.text);
      const secondBinding = setCookieInfo(secondStart.res, BINDING_COOKIE);
      assert.ok(secondBinding);
      const secondAuthorize = await authorizeAtProvider(secondStart.json.authorizationUrl, loop.origin);
      const staleSessionCallback = await call(runtime.app, 'GET', secondAuthorize.location, {
        headers: { cookie: `shall_web_session=fixture-not-a-real-session; ${BINDING_COOKIE}=${secondBinding.value}` },
      });
      assert.equal(staleSessionCallback.status, 200, staleSessionCallback.text);
      assert.equal(staleSessionCallback.json.status, 'Connected');
      const listAfterReauth = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: owner.cookie } });
      assert.equal(listAfterReauth.json.connections.length, 1, 're-auth of the same subject updates the record in place');

      // A locked session keeps its 423 even when the binding cookie is present.
      const thirdStart = await begin(runtime.app, {
        provider: LOOPBACK_PROVIDER,
        headers: { cookie: owner.cookie },
        body: { returnTarget: { windowId: 'browser-window-3', route: '/v3' } },
      });
      assert.equal(thirdStart.status, 200, thirdStart.text);
      const thirdBinding = setCookieInfo(thirdStart.res, BINDING_COOKIE);
      assert.ok(thirdBinding);
      const lock = await call(runtime.app, 'POST', '/api/v1/auth/lock', {
        headers: { cookie: owner.cookie }, body: { reason: 'inactivity' },
      });
      assert.equal(lock.status, 200, lock.text);
      assert.equal(lock.json.locked, true);
      const lockPath = callbackPath(thirdStart.state, { provider: LOOPBACK_PROVIDER });
      const lockedSession = await call(runtime.app, 'GET', lockPath, { headers: { cookie: owner.cookie } });
      assert.equal(lockedSession.status, 423, lockedSession.text);
      assert.equal(lockedSession.json.code, 'session/locked');
      const lockedWithBinding = await call(runtime.app, 'GET', lockPath, {
        headers: { cookie: `${owner.cookie}; ${BINDING_COOKIE}=${thirdBinding.value}` },
      });
      assert.equal(lockedWithBinding.status, 423, lockedWithBinding.text);
      assert.equal(lockedWithBinding.json.code, 'session/locked');
    } finally { runtime.db.close(); }
  });
});

test('V6.5 provider callback: unrelated signed-out callbacks stay 401 and a resolved non-owner session cannot fall back to the binding cookie', async (t) => {
  const idp = await startIdp();
  t.after(() => idp.close());
  const loop = await startLoopbackProvider(t);
  const descriptor = loopbackDescriptor(loop);
  const vaultEnv = memoryVaultEnvironment();

  await withEnv(authEnv(idp), async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
      authTestIdp: idp,
    });
    try {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const second = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
      const owner = await signIn(runtime.app);

      const started = await begin(runtime.app, {
        provider: LOOPBACK_PROVIDER,
        headers: { cookie: owner.cookie },
        body: { returnTarget: { windowId: 'browser-window', route: '/v3' } },
      });
      assert.equal(started.status, 200, started.text);
      const binding = setCookieInfo(started.res, BINDING_COOKIE);
      assert.ok(binding);
      const { location } = await authorizeAtProvider(started.json.authorizationUrl, loop.origin);

      // Signed-out / unrelated states still 401: no cookie, unknown state with
      // a valid cookie, and a binding cookie on another connection API path.
      const noCookie = await call(runtime.app, 'GET',
        callbackPath('fixture-unrelated-state', { provider: LOOPBACK_PROVIDER }));
      assert.equal(noCookie.status, 401, noCookie.text);
      assert.equal(noCookie.json.code, 'auth/not-signed-in');
      const unknownState = await call(runtime.app, 'GET',
        callbackPath('fixture-unrelated-state', { provider: LOOPBACK_PROVIDER }),
        { headers: { cookie: `${BINDING_COOKIE}=${binding.value}` } });
      assert.equal(unknownState.status, 401, unknownState.text);
      const otherPath = await call(runtime.app, 'GET', '/api/v1/plugins/connections', {
        headers: { cookie: `${BINDING_COOKIE}=${binding.value}` },
      });
      assert.equal(otherPath.status, 401, otherPath.text);

      // A resolved second-account session cannot resume an attempt whose
      // state-indexed userKey is the owner's: 403 authz/forbidden before the
      // handler, and it must not fall back to the owner's binding cookie.
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const mixed = await call(runtime.app, 'GET', location, {
        headers: { cookie: `${other.cookie}; ${BINDING_COOKIE}=${binding.value}` },
      });
      assert.equal(mixed.status, 403, mixed.text);
      assert.equal(mixed.json.code, 'authz/forbidden');
      assert.equal(loop.state.tokenRequests.length, 0, 'the cross-account denial never reached verification');

      // The owner's still-pending attempt can then complete with its binding.
      const completed = await call(runtime.app, 'GET', location, {
        headers: { cookie: `${BINDING_COOKIE}=${binding.value}`, accept: 'text/html' },
      });
      assert.equal(completed.status, 200, completed.text);
      assert.match(completed.text, /Account connected/);
      assert.equal(loop.state.tokenRequests.length, 1);
      assert.equal(vaultEnv.store.size, 1);
      const list = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: owner.cookie } });
      assert.equal(list.json.connections.length, 1);
      assert.equal(list.json.connections[0].scope.userKey, runtime.bootstrap.owner.id);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 4. Binding cookie attributes in legacy mode (TTL + Secure only if appropriate)
// ---------------------------------------------------------------------------

test('V6.5 provider callback: begin sets a narrow HttpOnly SameSite=Lax binding cookie with the attempt TTL and Secure only when appropriate', async () => {
  for (const secure of [false, true]) {
    const providerId = `fixture-cookie-${secure ? 'https' : 'http'}`;
    const redirectUri = `${secure ? 'https' : 'http'}://localhost/api/v1/plugins/connections/${providerId}/callback`;
    const flow = defineProviderFlow(flowDefinition(providerId, { redirectUri }));
    const vaultEnv = memoryVaultEnvironment();
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginConnectionFlows: [flow],
      pluginConnectionAttemptTtlMs: 30_000,
      pluginConnectionVaultFactory: vaultEnv.factory,
    });
    try {
      const started = await begin(runtime.app, { provider: providerId });
      assert.equal(started.status, 200, started.text);
      const binding = setCookieInfo(started.res, BINDING_COOKIE);
      assert.ok(binding);
      const attrs = cookieAttributes(binding);
      assert.equal(attrs.get('path'), BINDING_PATH);
      assert.equal(attrs.get('httponly'), true);
      assert.equal(String(attrs.get('samesite')).toLowerCase(), 'lax');
      assert.equal(attrs.has('secure'), secure,
        `Secure must be ${secure ? 'set for an https redirect URI' : 'absent for loopback http'}`);
      const maxAge = Number(attrs.get('max-age'));
      assert.ok(Number.isInteger(maxAge) && maxAge >= 29 && maxAge <= 30,
        `Max-Age must mirror the 30s attempt TTL (got ${maxAge})`);
      assert.notEqual(binding.value, started.state);
      assert.equal(started.text.includes(binding.value), false);
    } finally { runtime.db.close(); }
  }
});

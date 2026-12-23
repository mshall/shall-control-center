import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createConnectionLifecycle, CONNECTION_STATUS, CONNECTION_ERROR_CODES, CONNECTION_CONTRACT_VERSION,
  PROVIDER_FLOW_CONFIGS, defineProviderFlow, configureProviderFlow,
  buildAuthorizationUrl, createPkcePair, pkceChallengeS256, sanitizeProviderError,
} from '../src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore, validateCredentialStore, validateCredentialVault,
  credentialStoreKey, SECURE_STORE_CONTRACT_VERSION, SECURE_STORE_NAMESPACE,
} from '../src/secure-store-contract.js';

const NOW = Date.parse('2026-12-21T10:00:00.000Z');
const RETURN_TARGET = Object.freeze({ windowId: 'win-plugins-1', route: '/plugins?tab=connected' });
const USER = 'user-a';
const WORKSPACE = 'workspace-1';
const REDIRECT = 'http://127.0.0.1:45123/oauth/callback';
const FIXTURE_CODE = 'fixture-auth-code-1234567890';

function fixtureFlow(providerId, template = 'github', overrides = {}) {
  return configureProviderFlow(
    defineProviderFlow({
      ...PROVIDER_FLOW_CONFIGS[template],
      providerId,
      displayName: `Fixture ${providerId}`,
      ...overrides,
    }),
    { clientId: `fixture-client-${providerId}`, redirectUri: REDIRECT },
  );
}

function makeClock(start = NOW) {
  let t = start;
  return {
    now: () => t,
    advance: (ms) => { t += ms; },
    set: (ms) => { t = ms; },
  };
}

function makeStore() {
  const map = new Map();
  const calls = [];
  return {
    backend: 'fixture-keychain',
    map,
    calls,
    async get(key) { calls.push(['get', key]); return map.has(key) ? map.get(key) : null; },
    async set(key, value) { calls.push(['set', key]); map.set(key, value); },
    async delete(key) { calls.push(['delete', key]); map.delete(key); },
  };
}

function createHarness(opts = {}) {
  const clock = makeClock(opts.start ?? NOW);
  const store = makeStore();
  const vault = createCredentialVault({ store });
  const calls = { verify: [], refresh: [] };
  const flows = opts.flows ?? [fixtureFlow('github'), fixtureFlow('slack', 'slack')];

  const defaultVerify = async (input) => ({
    identity: { subject: 'subject-a', username: 'octo-a', email: 'octo-a@example.test' },
    grantedScopes: [...input.requestedScopes],
    credentials: {
      accessToken: 'fixture-access-token-aaaa1111bbbb2222',
      refreshToken: 'fixture-refresh-token-cccc3333dddd4444',
      expiresAt: new Date(clock.now() + 3600_000).toISOString(),
    },
  });

  const lifecycle = createConnectionLifecycle({
    flows,
    vault,
    now: clock.now,
    attemptTtlMs: opts.attemptTtlMs ?? 10 * 60_000,
    refreshSkewMs: opts.refreshSkewMs ?? 60_000,
    auditLimit: opts.auditLimit ?? 500,
    verifyAuthorization: async (input) => {
      calls.verify.push(input);
      return opts.verify ? opts.verify(input) : defaultVerify(input);
    },
    ...(opts.refresh !== undefined
      ? { refreshCredential: async (input) => { calls.refresh.push(input); return opts.refresh(input); } }
      : {}),
    ...(opts.resolveActiveUser ? { resolveActiveUser: opts.resolveActiveUser } : {}),
  });
  return { lifecycle, clock, store, vault, calls, flows };
}

function stateOf(beginResult) {
  return new URL(beginResult.authorizationUrl).searchParams.get('state');
}

function callbackUrl(state, params = {}) {
  const url = new URL(REDIRECT);
  url.searchParams.set('code', FIXTURE_CODE);
  url.searchParams.set('state', state);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  return url.toString();
}

async function beginWith(h, overrides = {}) {
  const args = { providerId: 'github', userKey: USER, workspaceId: WORKSPACE, returnTarget: RETURN_TARGET, ...overrides };
  const result = await h.lifecycle.beginAuthorization(args);
  assert.equal(result.ok, true, `beginAuthorization failed: ${JSON.stringify(result)}`);
  return result;
}

async function connectWith(h, overrides = {}) {
  const { providerId = 'github', userKey = USER, workspaceId = WORKSPACE, params } = overrides;
  const begin = await beginWith(h, { providerId, userKey, workspaceId });
  const state = stateOf(begin);
  const done = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state, params),
    windowId: RETURN_TARGET.windowId,
    activeUserKey: userKey,
    providerId,
  });
  return { begin, state, done };
}

// ---------------------------------------------------------------------------
// Provider flow placeholders (no secrets)
// ---------------------------------------------------------------------------

test('flow placeholders: provider-specific, blank public config, no secret fields; configuration_required before connect', async () => {
  const ids = Object.keys(PROVIDER_FLOW_CONFIGS);
  assert.ok(ids.length >= 8, `expected provider-specific placeholders, got ${ids.length}`);
  for (const required of ['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail', 'google-drive', 'onedrive']) {
    assert.ok(ids.includes(required), `missing flow placeholder ${required}`);
  }
  const secretLikeKey = /clientsecret|client_secret|refreshtoken|accesstoken|idtoken|password|privatekey|apikey|codeverifier/i;

  for (const id of ids) {
    const flow = PROVIDER_FLOW_CONFIGS[id];
    assert.equal(flow.providerId, id);
    assert.equal(flow.configured, false);
    assert.equal(flow.clientId, '');
    assert.equal(flow.redirectUri, '');
    assert.equal(flow.pkce.method, 'S256');
    assert.ok(flow.capabilities.length >= 1);
    assert.ok(flow.revocationInstructions.length > 0);
    assert.match(flow.authorizationEndpoint, /^https:/);
    assert.match(flow.tokenEndpoint, /^https:/);
    const keys = [];
    (function walk(value) {
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) { keys.push(key); walk(child); }
      }
    })(flow);
    for (const key of keys) {
      assert.equal(secretLikeKey.test(key), false, `${id} flow exposes secret-like key "${key}"`);
    }
    const text = JSON.stringify(flow);
    assert.equal(/fixture-|client_secret|refresh_token/i.test(text), false, `${id} flow text should not contain secret material`);
  }
  assert.equal(PROVIDER_FLOW_CONFIGS.gmail.nonce.required, true);
  assert.equal(PROVIDER_FLOW_CONFIGS.onedrive.nonce.required, true);
  assert.equal(PROVIDER_FLOW_CONFIGS.slack.scopeParameter, 'user_scope');
  assert.equal(PROVIDER_FLOW_CONFIGS.slack.scopeSeparator, ',');
  assert.equal(PROVIDER_FLOW_CONFIGS.dropbox.extraAuthorizationParams.token_access_type, 'offline');

  // Secrets and malformed flow config are refused at definition time.
  assert.throws(() => defineProviderFlow({ ...PROVIDER_FLOW_CONFIGS.github, clientSecret: 'fixture-secret-value' }), /must not contain a client secret/);
  assert.throws(() => defineProviderFlow({ ...PROVIDER_FLOW_CONFIGS.github, pkce: { method: 'plain' } }), /S256/);
  assert.throws(() => defineProviderFlow({ ...PROVIDER_FLOW_CONFIGS.github, authorizationEndpoint: 'http://example.test/auth' }), /https/);
  assert.throws(() => defineProviderFlow({ ...PROVIDER_FLOW_CONFIGS.github, extraAuthorizationParams: { client_secret: 'x' } }), /secret-like/);
  assert.throws(() => defineProviderFlow({
    ...PROVIDER_FLOW_CONFIGS.github,
    scopes: { requested: ['read:user'], required: ['read:user'] },
    capabilities: [{ id: 'x.read', title: 'X', requiresScopes: ['not-requested'] }],
  }), /not in scopes\.requested/);
  assert.throws(() => configureProviderFlow(PROVIDER_FLOW_CONFIGS.github, { clientSecret: 'fixture-secret-value' }), /only accepts the public clientId and redirectUri/);

  const configured = configureProviderFlow(PROVIDER_FLOW_CONFIGS.github, { clientId: 'fixture-client-id', redirectUri: REDIRECT });
  assert.equal(configured.configured, true);
  assert.equal(configured.clientId, 'fixture-client-id');
  assert.equal(PROVIDER_FLOW_CONFIGS.github.configured, false, 'placeholders are immutable');

  // A placeholder flow yields configuration_required before any attempt or store access.
  const h = createHarness({ flows: [PROVIDER_FLOW_CONFIGS.github] });
  const before = h.store.calls.length;
  const res = await h.lifecycle.beginAuthorization({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE, returnTarget: RETURN_TARGET });
  assert.equal(res.ok, false);
  assert.equal(res.error.code, CONNECTION_ERROR_CODES.CONFIGURATION_REQUIRED);
  assert.deepEqual(res.error.details, { providerId: 'github', missing: ['clientId', 'redirectUri'] });
  assert.match(res.error.remedy, /never configure a client secret/);
  assert.equal(h.store.calls.length, before);
  const unknown = await h.lifecycle.beginAuthorization({ providerId: 'nope', userKey: USER, workspaceId: WORKSPACE, returnTarget: RETURN_TARGET });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, CONNECTION_ERROR_CODES.UNKNOWN_PROVIDER);
  assert.equal(h.lifecycle.listProviderFlows().length, 1);
  assert.equal(h.lifecycle.getProviderFlow('github').providerId, 'github');
  assert.equal(h.lifecycle.getProviderFlow('missing'), null);
});

// ---------------------------------------------------------------------------
// PKCE / state / nonce / URL binding
// ---------------------------------------------------------------------------

test('PKCE S256 (RFC 7636 vector), state and nonce are generated and bound into the authorization URL', async () => {
  assert.equal(pkceChallengeS256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const pair = createPkcePair();
  assert.equal(pair.method, 'S256');
  assert.equal(pair.challenge, pkceChallengeS256(pair.verifier));
  assert.match(pair.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.throws(() => pkceChallengeS256('too-short'), /PKCE verifier/);

  const h = createHarness();
  const begin = await beginWith(h);
  const url = new URL(begin.authorizationUrl);
  assert.equal(url.origin + url.pathname, 'https://github.com/login/oauth/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'fixture-client-github');
  assert.equal(url.searchParams.get('redirect_uri'), REDIRECT);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  assert.match(url.searchParams.get('state'), /^[A-Za-z0-9_-]{43}$/);
  assert.match(url.searchParams.get('nonce'), /^[A-Za-z0-9_-]{43}$/);
  assert.ok(url.searchParams.get('scope').split(' ').includes('read:user'));
  assert.equal(url.searchParams.get('code_verifier'), null, 'the verifier must never be placed in the URL');
  assert.equal(begin.expiresAt, new Date(NOW + 10 * 60_000).toISOString());
  assert.deepEqual(begin.returnTarget, RETURN_TARGET);
  assert.deepEqual(begin.requestedScopes, ['read:user', 'repo:status', 'checks:read', 'pull_requests:read']);

  // Provider-specific query shape: Slack asks for user scopes, comma separated.
  const slackBegin = await beginWith(h, { providerId: 'slack' });
  const slackUrl = new URL(slackBegin.authorizationUrl);
  assert.equal(slackUrl.origin, 'https://slack.com');
  assert.equal(slackUrl.searchParams.get('scope'), null);
  assert.equal(slackUrl.searchParams.get('user_scope'), 'channels:read,groups:read,channels:history,search:read');

  // Scope escalation beyond the declared flow is refused; returnTarget must be an in-app path.
  const escalated = await h.lifecycle.beginAuthorization({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE, returnTarget: RETURN_TARGET, scopes: ['write:org'] });
  assert.equal(escalated.ok, false);
  assert.equal(escalated.error.code, CONNECTION_ERROR_CODES.INVALID_REQUEST);
  const externalTarget = await h.lifecycle.beginAuthorization({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE, returnTarget: { windowId: 'win-1', route: 'https://evil.example/' } });
  assert.equal(externalTarget.ok, false);
  assert.equal(externalTarget.error.code, CONNECTION_ERROR_CODES.INVALID_REQUEST);
  const missingWindow = await h.lifecycle.beginAuthorization({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE, returnTarget: { route: '/' } });
  assert.equal(missingWindow.ok, false);
  assert.equal(missingWindow.error.code, CONNECTION_ERROR_CODES.INVALID_REQUEST);

  // buildAuthorizationUrl refuses an unconfigured flow directly.
  assert.throws(
    () => buildAuthorizationUrl(PROVIDER_FLOW_CONFIGS.github, { state: 's', nonce: 'n', codeChallenge: pair.challenge }),
    /not configured/,
  );
});

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

test('success: verified identity + full scopes => Connected; credential only in the injected secure vault', async () => {
  const ACCESS = 'fixture-access-token-SUCCESS-111111';
  const REFRESH = 'fixture-refresh-token-SUCCESS-222222';
  const h = createHarness({
    verify: async (input) => ({
      identity: { subject: 'gh-subject-1', username: 'octo', email: 'octo@example.test', ignoredField: 'not-copied' },
      grantedScopes: [...input.requestedScopes],
      credentials: { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: new Date(h.clock.now() + 3600_000).toISOString() },
    }),
  });
  const begin = await beginWith(h);
  const state = stateOf(begin);
  const challenge = new URL(begin.authorizationUrl).searchParams.get('code_challenge');
  const nonce = new URL(begin.authorizationUrl).searchParams.get('nonce');

  const done = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.status, 'Connected');
  assert.deepEqual(done.returnTarget, RETURN_TARGET);
  assert.equal(h.calls.verify.length, 1);

  // The verifier received the PKCE verifier (challenge matches SHA-256), nonce, state, redirect URI and code.
  const input = h.calls.verify[0];
  assert.equal(pkceChallengeS256(input.codeVerifier), challenge);
  assert.equal(input.nonce, nonce);
  assert.equal(input.state, state);
  assert.equal(input.redirectUri, REDIRECT);
  assert.equal(input.code, FIXTURE_CODE);
  assert.equal(input.providerId, 'github');
  assert.equal(input.flow.providerId, 'github');

  const c = done.connection;
  assert.equal(c.status, 'Connected');
  assert.equal(c.providerId, 'github');
  assert.equal(c.providerName, 'Fixture github');
  assert.equal(c.account.subject, 'gh-subject-1');
  assert.equal(c.account.username, 'octo');
  assert.equal(c.account.ignoredField, undefined);
  assert.equal(c.identityVerified, true);
  assert.deepEqual(c.missingScopes, []);
  assert.deepEqual(c.capabilities.map((x) => x.id), ['account.read', 'repos.read', 'checks.read', 'pulls.read']);
  assert.equal(c.usefulCapabilityCount, 4);
  assert.equal(c.isDefault, true);
  assert.deepEqual(c.scope, { userKey: USER, workspaceId: WORKSPACE });
  assert.equal(c.credentialPresent, true);
  assert.equal(c.credentialExpiresAt, new Date(NOW + 3600_000).toISOString());
  assert.equal(c.needsReconnect, false);
  assert.equal(c.credentialState, 'valid');

  // No secret material in the connection record or the completion result.
  const resultJson = JSON.stringify(c) + JSON.stringify(done);
  assert.equal(resultJson.includes(ACCESS), false);
  assert.equal(resultJson.includes(REFRESH), false);
  for (const banned of ['accessToken', 'refreshToken', 'codeVerifier', 'code_verifier']) assert.equal(banned in c, false);
  assert.equal('accessToken' in done, false);

  // The vault/store holds the credential under a namespaced key derived from the opaque connection id.
  const key = credentialStoreKey(c.id);
  assert.equal(key, `${SECURE_STORE_NAMESPACE}.v1.${c.id}`);
  assert.equal(h.store.map.has(key), true);
  assert.equal(typeof h.store.map.get(key), 'string');
  const stored = await h.vault.getSecret(c.id);
  assert.equal(stored.accessToken, ACCESS);
  assert.equal(stored.refreshToken, REFRESH);
  assert.equal(stored.expiresAt, new Date(NOW + 3600_000).toISOString());

  // Scoped access returns the credential to the host only through getAccessCredential.
  const access = await h.lifecycle.getAccessCredential({ connectionId: c.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(access.ok, true);
  assert.equal(access.refreshed, false);
  assert.equal(access.credential.accessToken, ACCESS);
  assert.equal(access.status, 'Connected');
  assert.equal(JSON.stringify(access.connection).includes(ACCESS), false);

  const list = h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, c.id);
  assert.equal(list[0].isDefault, true);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }).id, c.id);
  assert.equal(h.lifecycle.getConnection({ connectionId: c.id, userKey: USER, workspaceId: WORKSPACE }).id, c.id);

  const audit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
  assert.deepEqual(audit.map((entry) => entry.type), ['authorization_started', 'connection_connected']);
  assert.equal(audit[1].connectionId, c.id);
  assert.equal(audit[1].accountSubject, 'gh-subject-1');
  assert.equal(JSON.stringify(audit).includes(ACCESS), false);
  assert.equal(CONNECTION_CONTRACT_VERSION, '1.0.0');
  assert.equal(CONNECTION_STATUS.CONNECTED, 'Connected');
  assert.equal(CONNECTION_STATUS.LIMITED, 'Connected · Limited');
});

// ---------------------------------------------------------------------------
// Denied
// ---------------------------------------------------------------------------

test('denied: access_denied fails closed, consumes the attempt, calls no verifier and stores nothing', async () => {
  const h = createHarness();
  const begin = await beginWith(h);
  const state = stateOf(begin);

  const denied = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state, { code: undefined, error: 'access_denied' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, CONNECTION_ERROR_CODES.AUTHORIZATION_DENIED);
  assert.equal(denied.providerId, 'github');
  assert.deepEqual(denied.returnTarget, RETURN_TARGET);
  assert.equal(h.calls.verify.length, 0);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, includeDisconnected: true }).length, 0);
  assert.equal(h.store.map.size, 0);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }), null);

  // The denied attempt is single-use too.
  const replay = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.error.code, CONNECTION_ERROR_CODES.ATTEMPT_REPLAYED);
  assert.equal(h.calls.verify.length, 0);

  const audit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
  assert.ok(audit.some((entry) => entry.type === 'authorization_denied' && entry.providerError === 'access_denied'));
  assert.equal(JSON.stringify(audit).includes(state), false);

  // Other provider errors / missing code never reach the verifier either.
  const h2 = createHarness();
  const b2 = await beginWith(h2);
  const providerError = await h2.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(b2), { code: undefined, error: 'temporarily_unavailable' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(providerError.ok, false);
  assert.equal(providerError.error.code, CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED);
  assert.equal(providerError.error.details.providerError, 'temporarily_unavailable');
  const b3 = await beginWith(h2);
  const noCode = await h2.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(b3), { code: undefined }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(noCode.ok, false);
  assert.equal(noCode.error.code, CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED);
  assert.equal(h2.calls.verify.length, 0);
  assert.equal(h2.store.map.size, 0);
});

// ---------------------------------------------------------------------------
// Partial grant / Connected · Limited / never infer from callback
// ---------------------------------------------------------------------------

test('partial: verified identity + partial scopes => Connected · Limited with only the useful capability subset', async () => {
  const h = createHarness({
    verify: async (input) => ({
      identity: { subject: 'gh-subject-partial' },
      grantedScopes: ['read:user', 'repo:status'],
      credentials: { accessToken: 'fixture-partial-token-333333', expiresAt: new Date(h.clock.now() + 3600_000).toISOString() },
    }),
  });
  const { done } = await connectWith(h);
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.status, CONNECTION_STATUS.LIMITED);
  assert.equal(done.status, 'Connected · Limited');
  const c = done.connection;
  assert.equal(c.status, 'Connected · Limited');
  assert.deepEqual(c.missingScopes, ['checks:read', 'pull_requests:read']);
  assert.deepEqual(c.capabilities.map((x) => x.id), ['account.read', 'repos.read']);
  assert.equal(c.usefulCapabilityCount, 2);
  assert.equal(c.grantedScopes.includes('checks:read'), false);
  assert.equal(c.isDefault, true);
  assert.equal(h.calls.verify[0].requestedScopes.includes('checks:read'), true);

  // A limited connection still yields its credential, honestly labelled.
  const access = await h.lifecycle.getAccessCredential({ connectionId: c.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(access.ok, true);
  assert.equal(access.status, 'Connected · Limited');
  assert.equal(access.credential.accessToken, 'fixture-partial-token-333333');
});

test('never infer success from a callback alone: missing identity/scopes/capability never creates a connection', async () => {
  const scenarios = [
    {
      name: 'identity is null', code: 'identity_unverified', reason: 'identity_unverified', token: 'fixture-noid-token-444444',
      verify: async () => ({ identity: null, grantedScopes: ['read:user'], credentials: { accessToken: 'fixture-noid-token-444444' } }),
    },
    {
      name: 'blank subject', code: 'identity_unverified', reason: 'identity_unverified', token: 'fixture-blank-token-444445',
      verify: async () => ({ identity: { subject: '   ' }, grantedScopes: ['read:user'], credentials: { accessToken: 'fixture-blank-token-444445' } }),
    },
    {
      name: 'granted scopes missing', code: 'scopes_unverified', reason: 'scopes_unverified', token: 'fixture-noscope-token-555555',
      verify: async () => ({ identity: { subject: 'subject-noscope' }, credentials: { accessToken: 'fixture-noscope-token-555555' } }),
    },
    {
      name: 'no useful capability', code: 'no_useful_capability', reason: 'no_useful_capability', token: 'fixture-nocap-token-666666',
      verify: async () => ({ identity: { subject: 'subject-nocap' }, grantedScopes: ['some-unrelated-scope'], credentials: { accessToken: 'fixture-nocap-token-666666' } }),
    },
    {
      name: 'no access token', code: 'credential_missing', reason: 'credential_missing', token: 'unused-token-value',
      verify: async () => ({ identity: { subject: 'subject-notoken' }, grantedScopes: ['read:user'], credentials: {} }),
    },
    {
      name: 'verifier throws with a secret in the message', code: 'authorization_failed', reason: 'verifier_threw', token: 'fixture-throw-token-777777',
      verify: async () => { throw Object.assign(new Error('provider exploded: fixture-throw-token-777777'), { code: 'invalid_grant' }); },
    },
  ];

  for (const scenario of scenarios) {
    const h = createHarness({ verify: scenario.verify });
    const { done } = await connectWith(h);
    assert.equal(done.ok, false, scenario.name);
    assert.equal(done.error.code, scenario.code, scenario.name);
    assert.equal(h.calls.verify.length, 1, scenario.name);
    assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, includeDisconnected: true }).length, 0, scenario.name);
    assert.equal(h.store.map.size, 0, scenario.name);
    assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }), null, scenario.name);
    const audit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
    const failed = audit.filter((entry) => entry.type === 'authorization_verification_failed');
    assert.equal(failed.length, 1, scenario.name);
    assert.equal(failed[0].reason, scenario.reason, scenario.name);
    assert.equal(JSON.stringify({ done, audit }).includes(scenario.token), false, `${scenario.name}: verifier token must not leak`);
    if (scenario.name === 'verifier throws with a secret in the message') {
      assert.equal(done.error.details.causeCode, 'invalid_grant');
      assert.equal(done.error.details.stage, 'verify');
    }
  }
});

// ---------------------------------------------------------------------------
// Wrong state / binding
// ---------------------------------------------------------------------------

test('wrong-state and binding: mismatches are rejected without consuming a valid pending attempt', async () => {
  const h = createHarness();
  const begin = await beginWith(h);
  const state = stateOf(begin);
  const base = { windowId: RETURN_TARGET.windowId, providerId: 'github', activeUserKey: USER };

  const missing = await h.lifecycle.completeAuthorization({ ...base, callback: `${REDIRECT}?code=fixture-code` });
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, CONNECTION_ERROR_CODES.MISSING_STATE);

  const wrongState = await h.lifecycle.completeAuthorization({ ...base, callback: callbackUrl('wrong-state-fixture-000000000') });
  assert.equal(wrongState.ok, false);
  assert.equal(wrongState.error.code, CONNECTION_ERROR_CODES.STATE_MISMATCH);

  const wrongProvider = await h.lifecycle.completeAuthorization({ ...base, providerId: 'slack', callback: callbackUrl(state) });
  assert.equal(wrongProvider.ok, false);
  assert.equal(wrongProvider.error.code, CONNECTION_ERROR_CODES.PROVIDER_MISMATCH);

  const wrongWindow = await h.lifecycle.completeAuthorization({ ...base, windowId: 'win-other', callback: callbackUrl(state) });
  assert.equal(wrongWindow.ok, false);
  assert.equal(wrongWindow.error.code, CONNECTION_ERROR_CODES.RETURN_TARGET_MISMATCH);

  const wrongCallback = await h.lifecycle.completeAuthorization({ ...base, callback: callbackUrl(state).replace('/oauth/callback', '/elsewhere') });
  assert.equal(wrongCallback.ok, false);
  assert.equal(wrongCallback.error.code, CONNECTION_ERROR_CODES.CALLBACK_MISMATCH);

  // None of the rejected calls touched the verifier or created anything.
  assert.equal(h.calls.verify.length, 0);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, includeDisconnected: true }).length, 0);
  assert.equal(h.store.map.size, 0);

  // The genuine attempt is still pending and completes exactly once.
  const ok = await h.lifecycle.completeAuthorization({ ...base, callback: callbackUrl(state) });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal(ok.status, 'Connected');
  assert.equal(h.calls.verify.length, 1);

  // Issuer binding (OIDC) — a callback from another issuer is rejected.
  const h2 = createHarness({ flows: [fixtureFlow('gmail', 'gmail')] });
  const gmailBegin = await beginWith(h2, { providerId: 'gmail' });
  const gmailState = stateOf(gmailBegin);
  const wrongIssuer = await h2.lifecycle.completeAuthorization({
    callback: callbackUrl(gmailState, { iss: 'https://evil.example' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'gmail',
  });
  assert.equal(wrongIssuer.ok, false);
  assert.equal(wrongIssuer.error.code, CONNECTION_ERROR_CODES.CALLBACK_MISMATCH);
  assert.match(wrongIssuer.error.message, /issuer/);
  const goodIssuer = await h2.lifecycle.completeAuthorization({
    callback: callbackUrl(gmailState, { iss: 'https://accounts.google.com' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'gmail',
  });
  assert.equal(goodIssuer.ok, true, JSON.stringify(goodIssuer));
});

// ---------------------------------------------------------------------------
// Stale after user switch
// ---------------------------------------------------------------------------

test('stale-after-user-switch: attempt started by user A cannot complete once the window belongs to user B', async () => {
  let activeUser = 'user-a';
  const h = createHarness({
    resolveActiveUser: async ({ windowId }) => (windowId === RETURN_TARGET.windowId ? activeUser : null),
  });
  const begin = await beginWith(h, { userKey: 'user-a', workspaceId: 'ws-switch' });
  const state = stateOf(begin);
  activeUser = 'user-b';

  const stale = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, providerId: 'github',
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, CONNECTION_ERROR_CODES.USER_SWITCHED);
  assert.equal(h.calls.verify.length, 0);
  assert.equal(h.store.map.size, 0);
  assert.equal(h.lifecycle.listConnections({ userKey: 'user-a', workspaceId: 'ws-switch', includeDisconnected: true }).length, 0);
  assert.equal(h.lifecycle.listConnections({ userKey: 'user-b', workspaceId: 'ws-switch', includeDisconnected: true }).length, 0);

  // Switching back must not revive the discarded attempt.
  activeUser = 'user-a';
  const replay = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, providerId: 'github',
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.error.code, CONNECTION_ERROR_CODES.ATTEMPT_REPLAYED);
  assert.equal(h.calls.verify.length, 0);

  const audit = h.lifecycle.getAuditLog({ workspaceId: 'ws-switch' });
  assert.ok(audit.some((entry) => entry.type === 'authorization_rejected' && entry.reason === 'user_switched'));

  // A new attempt in the current session works.
  const fresh = await connectWith(h, { userKey: 'user-a', workspaceId: 'ws-switch' });
  assert.equal(fresh.done.ok, true);
  assert.equal(fresh.done.connection.scope.userKey, 'user-a');

  // Without a resolver the explicit activeUserKey must match the user who began the attempt.
  const h2 = createHarness();
  const begin2 = await beginWith(h2, { userKey: 'user-a', workspaceId: 'ws-mismatch' });
  const wrongUser = await h2.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(begin2)), windowId: RETURN_TARGET.windowId, activeUserKey: 'user-b', providerId: 'github',
  });
  assert.equal(wrongUser.ok, false);
  assert.equal(wrongUser.error.code, CONNECTION_ERROR_CODES.USER_SWITCHED);
  assert.equal(h2.calls.verify.length, 0);
  // A missing active user also fails closed (and consumes the attempt).
  const begin3 = await beginWith(h2, { userKey: 'user-a', workspaceId: 'ws-mismatch' });
  const noUser = await h2.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(begin3)), windowId: RETURN_TARGET.windowId, providerId: 'github',
  });
  assert.equal(noUser.ok, false);
  assert.equal(noUser.error.code, CONNECTION_ERROR_CODES.USER_SWITCHED);
  assert.equal(h2.store.map.size, 0);
});

// ---------------------------------------------------------------------------
// Expiry
// ---------------------------------------------------------------------------

test('expiry: an authorization attempt cannot complete after its TTL (boundary included)', async () => {
  const h = createHarness({ attemptTtlMs: 10 * 60_000 });
  const begin = await beginWith(h);
  const state = stateOf(begin);

  h.clock.advance(10 * 60_000); // exactly at expiresAt
  const expired = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.error.code, CONNECTION_ERROR_CODES.ATTEMPT_EXPIRED);
  assert.equal(h.calls.verify.length, 0);
  assert.equal(h.store.map.size, 0);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, includeDisconnected: true }).length, 0);
  assert.ok(h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE }).some((entry) => entry.type === 'authorization_expired'));

  // A fresh attempt after expiry works; the expired one stays consumed.
  const fresh = await connectWith(h);
  assert.equal(fresh.done.ok, true);
  const replay = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.error.code, CONNECTION_ERROR_CODES.ATTEMPT_REPLAYED);
});

// ---------------------------------------------------------------------------
// Replay / single use
// ---------------------------------------------------------------------------

test('replay: a callback is single-use, including concurrent completion attempts', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  let verifierCalls = 0;
  const h = createHarness({
    verify: async (input) => {
      verifierCalls += 1;
      await gate;
      return {
        identity: { subject: 'gh-replay' },
        grantedScopes: [...input.requestedScopes],
        credentials: { accessToken: 'fixture-replay-token-888888', expiresAt: new Date(h.clock.now() + 3600_000).toISOString() },
      };
    },
  });
  const begin = await beginWith(h);
  const state = stateOf(begin);
  const args = { callback: callbackUrl(state), windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github' };

  const first = h.lifecycle.completeAuthorization(args);
  // The first call is now suspended on the verifier; a concurrent replay is rejected.
  const concurrent = await h.lifecycle.completeAuthorization(args);
  assert.equal(concurrent.ok, false);
  assert.equal(concurrent.error.code, CONNECTION_ERROR_CODES.ATTEMPT_REPLAYED);
  release();
  const done = await first;
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(verifierCalls, 1);
  assert.equal(h.calls.verify.length, 1);

  const after = await h.lifecycle.completeAuthorization(args);
  assert.equal(after.ok, false);
  assert.equal(after.error.code, CONNECTION_ERROR_CODES.ATTEMPT_REPLAYED);
  assert.equal(verifierCalls, 1);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE }).length, 1);
});

// ---------------------------------------------------------------------------
// Two accounts per provider / defaults per scope
// ---------------------------------------------------------------------------

test('two accounts for one provider: separate records, default per scope, re-auth updates in place, scopes isolated', async () => {
  let currentSubject = 'gh-subject-one';
  let tokenCounter = 0;
  const h = createHarness({
    verify: async (input) => ({
      identity: { subject: currentSubject, username: currentSubject },
      grantedScopes: [...input.requestedScopes],
      credentials: { accessToken: `fixture-token-${++tokenCounter}-aaaaaaaa`, expiresAt: new Date(h.clock.now() + 3600_000).toISOString() },
    }),
  });

  const first = (await connectWith(h)).done;
  currentSubject = 'gh-subject-two';
  const second = (await connectWith(h)).done;
  assert.equal(first.ok && second.ok, true);
  assert.notEqual(first.connection.id, second.connection.id);

  const list = h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, providerId: 'github' });
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((c) => c.account.subject), ['gh-subject-one', 'gh-subject-two']);
  assert.equal(first.connection.isDefault, true);
  assert.equal(list[0].isDefault, true);
  assert.equal(list[1].isDefault, false);

  // Multiple accounts: both credentials remain individually reachable.
  const credOne = await h.lifecycle.getAccessCredential({ connectionId: first.connection.id, userKey: USER, workspaceId: WORKSPACE });
  const credTwo = await h.lifecycle.getAccessCredential({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(credOne.credential.accessToken, 'fixture-token-1-aaaaaaaa');
  assert.equal(credTwo.credential.accessToken, 'fixture-token-2-aaaaaaaa');

  // Making the second account default swaps the pointer within this scope only.
  const setDefault = await h.lifecycle.setDefaultConnection({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(setDefault.ok, true);
  assert.equal(setDefault.previousDefaultId, first.connection.id);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }).id, second.connection.id);
  assert.equal(h.lifecycle.getConnection({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE }).isDefault, true);
  assert.equal(h.lifecycle.getConnection({ connectionId: first.connection.id, userKey: USER, workspaceId: WORKSPACE }).isDefault, false);

  // Defaults and records are per (userKey, workspaceId): other scopes see nothing.
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: 'user-b', workspaceId: WORKSPACE }), null);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: 'workspace-2' }), null);
  assert.deepEqual(h.lifecycle.listConnections({ userKey: 'user-b', workspaceId: WORKSPACE }), []);
  assert.deepEqual(h.lifecycle.listConnections({ userKey: USER, workspaceId: 'workspace-2' }), []);
  assert.equal(h.lifecycle.getConnection({ connectionId: second.connection.id, userKey: 'user-b', workspaceId: WORKSPACE }), null);
  const crossScope = await h.lifecycle.setDefaultConnection({ connectionId: second.connection.id, userKey: 'user-b', workspaceId: WORKSPACE });
  assert.equal(crossScope.ok, false);
  assert.equal(crossScope.error.code, CONNECTION_ERROR_CODES.NOT_FOUND);

  // Another user in the same workspace gets an independent default.
  currentSubject = 'gh-subject-other-user';
  const otherUser = (await connectWith(h, { userKey: 'user-b' })).done;
  assert.equal(otherUser.ok, true);
  assert.equal(otherUser.connection.scope.userKey, 'user-b');
  assert.equal(otherUser.connection.isDefault, true);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: 'user-b', workspaceId: WORKSPACE }).id, otherUser.connection.id);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }).id, second.connection.id);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE }).length, 2);
  assert.equal(h.lifecycle.listConnections({ userKey: 'user-b', workspaceId: WORKSPACE }).length, 1);

  // Re-auth of the same identity updates the same record; it does not duplicate or steal the default.
  currentSubject = 'gh-subject-one';
  const reauth = (await connectWith(h)).done;
  assert.equal(reauth.connection.id, first.connection.id);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, providerId: 'github' }).length, 2);
  assert.equal(reauth.connection.isDefault, false);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }).id, second.connection.id);
  assert.equal((await h.vault.getSecret(first.connection.id)).accessToken, 'fixture-token-4-aaaaaaaa');

  // Records carry no plugin-enablement flag — connection state is independent of enablement.
  for (const c of h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE })) {
    assert.equal('enabled' in c, false);
    assert.equal('pluginEnabled' in c, false);
    assert.equal('installed' in c, false);
  }
  const defaultAudit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE, types: ['default_connection_changed'] });
  assert.equal(defaultAudit.length, 1);
  assert.equal(defaultAudit[0].connectionId, second.connection.id);
});

// ---------------------------------------------------------------------------
// Two providers
// ---------------------------------------------------------------------------

test('two providers: independent flows, auth URL shapes, records and defaults; a state is provider-bound', async () => {
  const h = createHarness(); // github + slack fixture flows

  const gh = (await connectWith(h, { providerId: 'github' })).done;
  const sl = (await connectWith(h, { providerId: 'slack' })).done;
  assert.equal(gh.ok && sl.ok, true);
  assert.equal(gh.connection.providerId, 'github');
  assert.equal(sl.connection.providerId, 'slack');
  assert.notEqual(gh.connection.id, sl.connection.id);

  const list = h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE });
  assert.equal(list.length, 2);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, providerId: 'slack' }).length, 1);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }).id, gh.connection.id);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'slack', userKey: USER, workspaceId: WORKSPACE }).id, sl.connection.id);

  // Each provider has its own endpoints and scope parameter.
  const slackBegin = await beginWith(h, { providerId: 'slack' });
  const slackUrl = new URL(slackBegin.authorizationUrl);
  assert.equal(slackUrl.origin, 'https://slack.com');
  assert.equal(slackUrl.pathname, '/oauth/v2/authorize');
  assert.equal(slackUrl.searchParams.get('scope'), null);
  assert.equal(slackUrl.searchParams.get('user_scope'), 'channels:read,groups:read,channels:history,search:read');

  // A pending slack attempt cannot be completed as github (provider binding).
  const cross = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(slackBegin)), windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(cross.ok, false);
  assert.equal(cross.error.code, CONNECTION_ERROR_CODES.PROVIDER_MISMATCH);

  // Disconnecting github removes only its credential and default; slack is untouched.
  const disconnect = await h.lifecycle.disconnectConnection({ connectionId: gh.connection.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(disconnect.ok, true);
  assert.equal(disconnect.revocation.url, PROVIDER_FLOW_CONFIGS.github.revocationUrl);
  assert.match(disconnect.revocation.instructions, /GitHub/);
  assert.equal(await h.vault.getSecret(gh.connection.id), null);
  assert.notEqual(await h.vault.getSecret(sl.connection.id), null);
  assert.equal(h.lifecycle.getConnection({ connectionId: sl.connection.id, userKey: USER, workspaceId: WORKSPACE }).status, 'Connected');
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }), null);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'slack', userKey: USER, workspaceId: WORKSPACE }).id, sl.connection.id);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE }).length, 1);
});

// ---------------------------------------------------------------------------
// Disconnect
// ---------------------------------------------------------------------------

test('disconnect: removes the local credential, clears the default, returns revocation instructions, is idempotent', async () => {
  const h = createHarness();
  const { done } = await connectWith(h);
  const id = done.connection.id;
  assert.equal(await h.vault.hasSecret(id), true);

  // Wrong scope sees nothing and cannot disconnect somebody else's connection.
  const wrongScope = await h.lifecycle.disconnectConnection({ connectionId: id, userKey: 'user-b', workspaceId: WORKSPACE });
  assert.equal(wrongScope.ok, false);
  assert.equal(wrongScope.error.code, CONNECTION_ERROR_CODES.NOT_FOUND);
  assert.equal(await h.vault.hasSecret(id), true);
  const wrongWorkspace = await h.lifecycle.disconnectConnection({ connectionId: id, userKey: USER, workspaceId: 'workspace-2' });
  assert.equal(wrongWorkspace.ok, false);
  assert.equal(wrongWorkspace.error.code, CONNECTION_ERROR_CODES.NOT_FOUND);

  const disconnected = await h.lifecycle.disconnectConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(disconnected.ok, true, JSON.stringify(disconnected));
  assert.equal(disconnected.localCredentialRemoved, true);
  assert.equal(disconnected.alreadyDisconnected, false);
  assert.equal(disconnected.status, 'Disconnected');
  assert.equal(disconnected.revocation.providerId, 'github');
  assert.equal(disconnected.revocation.url, 'https://github.com/settings/applications');
  assert.match(disconnected.revocation.instructions, /revoke/i);
  assert.equal(disconnected.revocation.externalRevocationRequired, true);

  // The local credential is gone from the vault and from the backing store entry.
  assert.equal(await h.vault.hasSecret(id), false);
  assert.equal(h.store.map.size, 0);
  assert.equal(h.store.calls.some(([op, key]) => op === 'delete' && key === credentialStoreKey(id)), true);

  // Default was cleared; record is retained as Disconnected history.
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }), null);
  const record = h.lifecycle.getConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(record.status, 'Disconnected');
  assert.equal(record.credentialPresent, false);
  assert.equal(record.credentialExpiresAt, null);
  assert.equal(record.needsReconnect, false);
  assert.equal(record.disconnectedAt, new Date(NOW).toISOString());
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE }).length, 0);
  assert.equal(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE, includeDisconnected: true }).length, 1);

  // The disconnected credential is not usable.
  const access = await h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(access.ok, false);
  assert.equal(access.error.code, CONNECTION_ERROR_CODES.NOT_CONNECTED);
  // set-default on a disconnected account is refused.
  const setDefault = await h.lifecycle.setDefaultConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(setDefault.ok, false);
  assert.equal(setDefault.error.code, CONNECTION_ERROR_CODES.NOT_CONNECTED);

  // Idempotent second disconnect succeeds without a credential to delete.
  const again = await h.lifecycle.disconnectConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(again.ok, true);
  assert.equal(again.alreadyDisconnected, true);
  assert.equal(h.store.map.size, 0);

  const audit = h.lifecycle.getAuditLog({ connectionId: id });
  assert.ok(audit.some((entry) => entry.type === 'connection_disconnected' && entry.localCredentialRemoved === true));
  assert.equal(JSON.stringify(audit).includes('fixture-access-token-aaaa1111bbbb2222'), false);

  // Reconnecting the same identity reuses the record and stores a fresh credential.
  const reconnect = (await connectWith(h)).done;
  assert.equal(reconnect.ok, true);
  assert.equal(reconnect.connection.id, id);
  assert.equal(reconnect.connection.status, 'Connected');
  assert.equal(reconnect.connection.disconnectedAt, null);
  assert.equal(await h.vault.hasSecret(id), true);
  assert.equal(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE }).id, id);
});

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

test('redaction: tokens, code, verifier, state and nonce never appear in audit/records/results/errors', async () => {
  const ACCESS = 'fixture-SECRET-access-9f8e7d6c5b4a';
  const REFRESH = 'fixture-SECRET-refresh-1a2b3c4d5e6f';
  const CODE = 'fixture-SECRET-auth-code-778899';
  const h = createHarness({
    verify: async (input) => ({
      identity: { subject: 'redaction-subject', username: 'redactor' },
      grantedScopes: [...input.requestedScopes],
      credentials: { accessToken: ACCESS, refreshToken: REFRESH, expiresAt: new Date(h.clock.now() + 3600_000).toISOString() },
    }),
  });
  const begin = await beginWith(h);
  const state = stateOf(begin);
  const nonce = new URL(begin.authorizationUrl).searchParams.get('nonce');
  const done = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(state, { code: CODE }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(done.ok, true);
  const verifier = h.calls.verify[0].codeVerifier;

  // The browser-facing authorization URL legitimately carries state/nonce, but never a verifier or token.
  assert.equal(begin.authorizationUrl.includes(verifier), false);
  assert.equal(begin.authorizationUrl.includes(ACCESS), false);
  assert.equal(begin.authorizationUrl.includes(REFRESH), false);

  const auditText = JSON.stringify(h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE, limit: 500 }));
  const surface = [
    JSON.stringify(done),
    JSON.stringify(h.lifecycle.listConnections({ userKey: USER, workspaceId: WORKSPACE })),
    JSON.stringify(h.lifecycle.getConnection({ connectionId: done.connection.id, userKey: USER, workspaceId: WORKSPACE })),
    JSON.stringify(h.lifecycle.getDefaultConnection({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE })),
    auditText,
    JSON.stringify(h.lifecycle.getProviderFlow('github')),
    JSON.stringify(h.lifecycle.listProviderFlows()),
  ].join('\n');

  for (const secret of [ACCESS, REFRESH, CODE, verifier]) {
    assert.equal(surface.includes(secret), false, `secret leaked outside the secure vault: ${secret.slice(0, 24)}…`);
  }
  // state + nonce are only acceptable inside the authorization URL handed to the browser.
  for (const value of [state, nonce]) {
    assert.equal(auditText.includes(value), false, 'state/nonce must not be audited');
    assert.equal(JSON.stringify(done).includes(value), false);
  }

  // Provider hook error text is never echoed (it may quote a token); only the safe cause code is kept.
  const h2 = createHarness({ verify: async () => { throw new Error(`token failure: ${ACCESS}`); } });
  const failed = await connectWith(h2);
  assert.equal(failed.done.ok, false);
  assert.equal(JSON.stringify(failed.done).includes(ACCESS), false);
  assert.equal(JSON.stringify(h2.lifecycle.getAuditLog({ limit: 500 })).includes(ACCESS), false);

  // The audit is still useful, with only safe fields and working filters.
  const audit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE, limit: 500 });
  assert.deepEqual(audit.map((entry) => entry.type), ['authorization_started', 'connection_connected']);
  assert.equal(audit[0].providerId, 'github');
  assert.equal(audit[0].userKey, USER);
  assert.equal(audit[0].workspaceId, WORKSPACE);
  assert.equal('state' in audit[0], false);
  assert.equal('nonce' in audit[0], false);
  assert.equal('codeVerifier' in audit[0], false);
  assert.equal(h.lifecycle.getAuditLog({ userKey: 'user-b' }).length, 0);
  assert.equal(h.lifecycle.getAuditLog({ types: ['connection_connected'] }).length, 1);
  assert.equal(h.lifecycle.getAuditLog({ providerId: 'github' }).length, 2);
  assert.equal(h.lifecycle.getAuditLog({ connectionId: done.connection.id }).length, 1);

  // Ring-buffer limit keeps the newest entries.
  const small = createHarness({ auditLimit: 10 });
  for (let i = 0; i < 12; i += 1) await beginWith(small);
  const trimmed = small.lifecycle.getAuditLog({ limit: 500 });
  assert.equal(trimmed.length, 10);
  assert.equal(trimmed[0].seq, 3);
  assert.equal(trimmed[trimmed.length - 1].seq, 12);
});

// ---------------------------------------------------------------------------
// Refresh dedup / expiry handling
// ---------------------------------------------------------------------------

test('refresh: concurrent readers share one in-flight refresh; new credential stored, expiry/status updated', async () => {
  let releaseRefresh;
  const gate = new Promise((resolve) => { releaseRefresh = resolve; });
  let refreshExecutions = 0;
  const h = createHarness({
    refresh: async (input) => {
      refreshExecutions += 1;
      await gate;
      return {
        credentials: {
          accessToken: 'fixture-refreshed-access-11112222',
          expiresAt: new Date(h.clock.now() + 2 * 3600_000).toISOString(),
        },
        grantedScopes: [...input.requestedScopes],
      };
    },
  });
  const { done } = await connectWith(h);
  assert.equal(done.ok, true);
  const id = done.connection.id;
  assert.equal(done.connection.credentialExpiresAt, new Date(NOW + 3600_000).toISOString());

  // Not near expiry: the stored credential is returned with no refresh call.
  let access = await h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(access.ok, true);
  assert.equal(access.refreshed, false);
  assert.equal(access.credential.accessToken, 'fixture-access-token-aaaa1111bbbb2222');
  assert.equal(refreshExecutions, 0);

  // Move inside the 60 s refresh skew; two concurrent readers must share one refresh.
  h.clock.advance(3600_000 - 30_000);
  const p1 = h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  const p2 = h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(refreshExecutions, 1, 'two concurrent readers must trigger exactly one refresh');
  releaseRefresh();
  const [r1, r2] = await Promise.all([p1, p2]);
  for (const result of [r1, r2]) {
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.refreshed, true);
    assert.equal(result.credential.accessToken, 'fixture-refreshed-access-11112222');
    assert.equal(result.status, 'Connected');
    assert.notEqual(result.credential.accessToken, 'fixture-access-token-aaaa1111bbbb2222');
  }
  assert.equal(h.calls.refresh.length, 1);
  assert.equal(refreshExecutions, 1);
  const refreshInput = h.calls.refresh[0];
  assert.equal(refreshInput.connectionId, id);
  assert.equal(refreshInput.providerId, 'github');
  assert.equal(refreshInput.credential.accessToken, 'fixture-access-token-aaaa1111bbbb2222');
  assert.equal(refreshInput.credential.refreshToken, 'fixture-refresh-token-cccc3333dddd4444');
  assert.equal(refreshInput.account.subject, 'subject-a');

  // The old refresh token is carried forward when the provider does not rotate it.
  const stored = await h.vault.getSecret(id);
  assert.equal(stored.accessToken, 'fixture-refreshed-access-11112222');
  assert.equal(stored.refreshToken, 'fixture-refresh-token-cccc3333dddd4444');
  const expectedExpiry = new Date(NOW + 3600_000 - 30_000 + 2 * 3600_000).toISOString();
  assert.equal(stored.expiresAt, expectedExpiry);
  const record = h.lifecycle.getConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(record.credentialExpiresAt, expectedExpiry);
  assert.equal(record.lastRefreshedAt, new Date(NOW + 3600_000 - 30_000).toISOString());
  assert.equal(record.needsReconnect, false);
  assert.equal(record.status, 'Connected');

  // After refresh the credential is far from expiry → no second refresh.
  access = await h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(access.ok, true);
  assert.equal(access.refreshed, false);
  assert.equal(access.credential.accessToken, 'fixture-refreshed-access-11112222');
  assert.equal(h.calls.refresh.length, 1);

  const audit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
  assert.ok(audit.some((entry) => entry.type === 'credential_refreshed' && entry.connectionId === id && entry.status === 'Connected'));
  assert.equal(JSON.stringify(h.lifecycle.getAuditLog({ limit: 500 })).includes('fixture-refreshed-access-11112222'), false);
});

test('expiry handling: expired credential with no refresh path requires reconnect; failed refresh is audited and redacted', async () => {
  // Part 1 — no refresh hook and no refresh token.
  const h = createHarness({
    verify: async (input) => ({
      identity: { subject: 'exp-subject' },
      grantedScopes: [...input.requestedScopes],
      credentials: { accessToken: 'fixture-expiring-token-111111', expiresAt: new Date(h.clock.now() + 3600_000).toISOString() },
    }),
  });
  const { done } = await connectWith(h);
  const id = done.connection.id;

  // Inside the skew window but not expired: still usable, flagged expiringSoon.
  h.clock.advance(3600_000 - 10_000);
  const soon = await h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(soon.ok, true);
  assert.equal(soon.refreshed, false);
  assert.equal(soon.expiringSoon, true);
  assert.equal(soon.refreshAvailable, false);
  assert.equal(soon.credential.accessToken, 'fixture-expiring-token-111111');

  // Past expiry: fails closed and marks Reconnect required.
  h.clock.advance(20_000);
  const expired = await h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(expired.ok, false);
  assert.equal(expired.error.code, CONNECTION_ERROR_CODES.CREDENTIAL_EXPIRED);
  const record = h.lifecycle.getConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(record.status, 'Reconnect required');
  assert.equal(record.needsReconnect, true);
  assert.equal(record.credentialState, 'expired');
  const after = await h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(after.ok, false);
  assert.equal(after.error.code, CONNECTION_ERROR_CODES.RECONNECT_REQUIRED);
  assert.ok(h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE }).some((entry) => entry.type === 'credential_expired'));
  // set-default refuses a reconnect-required account.
  const setDefault = await h.lifecycle.setDefaultConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(setDefault.ok, false);
  assert.equal(setDefault.error.code, CONNECTION_ERROR_CODES.NOT_CONNECTED);

  // Part 2 — a refresh hook that rejects (its error message quotes a token).
  const REFRESH_TOKEN = 'fixture-refresh-token-333333';
  const h2 = createHarness({
    verify: async (input) => ({
      identity: { subject: 'exp-subject-2' },
      grantedScopes: [...input.requestedScopes],
      credentials: {
        accessToken: 'fixture-expiring-token-222222',
        refreshToken: REFRESH_TOKEN,
        expiresAt: new Date(h2.clock.now() + 3600_000).toISOString(),
      },
    }),
    refresh: async () => { throw Object.assign(new Error(`refresh failed with ${REFRESH_TOKEN}`), { code: 'invalid_grant' }); },
  });
  const second = (await connectWith(h2)).done;
  assert.equal(second.ok, true);

  // Still valid (inside skew): a failed refresh is reported, but status stays Connected.
  h2.clock.advance(3600_000 - 1000);
  const failed = await h2.lifecycle.getAccessCredential({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.code, CONNECTION_ERROR_CODES.REFRESH_FAILED);
  assert.equal(failed.error.details.causeCode, 'invalid_grant');
  assert.equal(JSON.stringify(failed).includes(REFRESH_TOKEN), false);
  assert.equal(h2.lifecycle.getConnection({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE }).status, 'Connected');
  assert.equal(h2.calls.refresh.length, 1);

  // Past expiry: the same failed refresh flips the connection to Reconnect required.
  h2.clock.advance(2000);
  const failedAgain = await h2.lifecycle.getAccessCredential({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(failedAgain.ok, false);
  assert.equal(failedAgain.error.code, CONNECTION_ERROR_CODES.REFRESH_FAILED);
  const rec2 = h2.lifecycle.getConnection({ connectionId: second.connection.id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(rec2.status, 'Reconnect required');
  assert.equal(rec2.needsReconnect, true);

  const failures = h2.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE, types: ['credential_refresh_failed'] });
  assert.ok(failures.length >= 2);
  const auditText = JSON.stringify(h2.lifecycle.getAuditLog({ limit: 500 }));
  assert.equal(auditText.includes(REFRESH_TOKEN), false);
  assert.equal(auditText.includes('fixture-expiring-token-222222'), false);
  assert.equal(JSON.stringify(failedAgain).includes(REFRESH_TOKEN), false);
});

test('refresh race: a refresh that resolves after disconnect is discarded and cannot resurrect the credential', async () => {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = createHarness({
    verify: async (input) => ({
      identity: { subject: 'race-subject' },
      grantedScopes: [...input.requestedScopes],
      credentials: {
        accessToken: 'fixture-race-original-111111',
        refreshToken: 'fixture-race-refresh-222222',
        expiresAt: new Date(h.clock.now() + 3600_000).toISOString(),
      },
    }),
    refresh: async () => {
      await gate;
      return {
        credentials: { accessToken: 'fixture-race-rotated-333333', expiresAt: new Date(h.clock.now() + 7200_000).toISOString() },
      };
    },
  });
  const { done } = await connectWith(h);
  const id = done.connection.id;
  h.clock.advance(3600_000 - 1000);

  const pending = h.lifecycle.getAccessCredential({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  await new Promise((resolve) => setTimeout(resolve, 5));
  const disconnect = await h.lifecycle.disconnectConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(disconnect.ok, true);
  release();
  const stale = await pending;
  assert.equal(stale.ok, false);
  assert.equal(stale.error.code, CONNECTION_ERROR_CODES.NOT_CONNECTED);
  assert.equal(stale.error.details.causeCode, 'stale_refresh');
  assert.equal(await h.vault.hasSecret(id), false);
  assert.equal(h.store.map.size, 0);
  const record = h.lifecycle.getConnection({ connectionId: id, userKey: USER, workspaceId: WORKSPACE });
  assert.equal(record.status, 'Disconnected');
  assert.equal(record.credentialPresent, false);
  assert.equal(JSON.stringify(h.lifecycle.getAuditLog({ limit: 500 })).includes('fixture-race-rotated-333333'), false);
});

// ---------------------------------------------------------------------------
// Injected secure credential store contract
// ---------------------------------------------------------------------------

test('secure store contract: backend shape, JSON envelopes, corruption, size limit, error redaction', async () => {
  assert.equal(SECURE_STORE_CONTRACT_VERSION, '1.0.0');
  assert.deepEqual(validateCredentialStore({ get() {}, set() {}, delete() {} }), { ok: true, errors: [], backend: 'unspecified' });
  const invalid = validateCredentialStore({ get() {} });
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.join('; '), /missing async method set\(\)/);
  assert.throws(() => createCredentialVault({ store: { get() {} } }), /Secure credential store is invalid/);
  assert.throws(() => createCredentialVault({}), /Secure credential store is invalid/);
  assert.equal(validateCredentialVault(createCredentialVault({ store: createMemoryCredentialStore() })).ok, true);
  assert.equal(credentialStoreKey('conn_1234'), `${SECURE_STORE_NAMESPACE}.v1.conn_1234`);
  assert.throws(() => credentialStoreKey('has space'), /connectionId/);

  const mem = createMemoryCredentialStore();
  assert.equal(mem.persistent, false, 'the reference memory store must be explicit about not being durable');
  const vault = createCredentialVault({ store: mem, namespace: 'shall.test.ns' });
  await vault.putSecret('conn_abc', { accessToken: 'fixture-vault-token-123456' });
  assert.equal(mem.size, 1);
  assert.deepEqual(mem.keys(), ['shall.test.ns.v1.conn_abc']);
  assert.equal((await vault.getSecret('conn_abc')).accessToken, 'fixture-vault-token-123456');
  assert.equal(await vault.hasSecret('conn_abc'), true);
  await vault.removeSecret('conn_abc');
  assert.equal(await vault.getSecret('conn_abc'), null);
  assert.equal(await vault.hasSecret('conn_abc'), false);
  assert.equal(vault.describe().contractVersion, '1.0.0');

  const sizeLimited = createCredentialVault({ store: createMemoryCredentialStore(), maxSecretBytes: 256 });
  await assert.rejects(() => sizeLimited.putSecret('conn_abc', { accessToken: 'x'.repeat(400) }), /exceeds the configured 256-byte limit/);
  await assert.rejects(() => sizeLimited.putSecret('conn_abc', {}), /at least one field/);
  await assert.rejects(() => sizeLimited.putSecret('conn_abc', 'not-an-object'), /plain JSON object/);

  // A backend error message may quote a secret; the vault must not surface it.
  const LEAK = 'fixture-LEAK-token-abcdef';
  const leaky = {
    backend: 'fixture-keychain',
    async get() { throw new Error(`get failed: ${LEAK}`); },
    async set() { throw new Error(`set failed: ${LEAK}`); },
    async delete() { throw new Error(`delete failed: ${LEAK}`); },
  };
  const leakyVault = createCredentialVault({ store: leaky });
  await assert.rejects(() => leakyVault.putSecret('conn_abc', { accessToken: LEAK }), (error) => {
    assert.equal(error.code, 'store_failed');
    assert.equal(error.message.includes(LEAK), false);
    return true;
  });
  await assert.rejects(() => leakyVault.getSecret('conn_abc'), (error) => {
    assert.equal(error.code, 'store_failed');
    assert.equal(error.message.includes(LEAK), false);
    return true;
  });
  await assert.rejects(() => leakyVault.removeSecret('conn_abc'), /failed to remove/);

  // Corrupt envelopes are reported without echoing the stored value.
  const corruptStore = createMemoryCredentialStore();
  await corruptStore.set(credentialStoreKey('conn_corrupt'), '{not-json fixture-CORRUPT-value');
  const corruptVault = createCredentialVault({ store: corruptStore });
  await assert.rejects(() => corruptVault.getSecret('conn_corrupt'), (error) => {
    assert.equal(error.code, 'corrupt_secret');
    assert.equal(error.message.includes('fixture-CORRUPT-value'), false);
    return true;
  });

  // Uint8Array backend values are decoded.
  const bytesStore = {
    async get(key) {
      return key === credentialStoreKey('conn_bytes')
        ? new TextEncoder().encode(JSON.stringify({ accessToken: 'fixture-bytes-token-111111' }))
        : null;
    },
    async set() {},
    async delete() {},
  };
  assert.equal((await createCredentialVault({ store: bytesStore }).getSecret('conn_bytes')).accessToken, 'fixture-bytes-token-111111');

  // The lifecycle refuses to start without an injected secure vault/store or without a verifier.
  assert.throws(
    () => createConnectionLifecycle({ flows: [], verifyAuthorization: async () => ({}), now: () => NOW }),
    /injected secure credential vault or store/,
  );
  assert.throws(
    () => createConnectionLifecycle({ flows: [], vault, now: () => NOW }),
    /verifyAuthorization hook/,
  );
  // A raw store can be injected directly and is wrapped in a vault.
  const rawStore = createMemoryCredentialStore();
  const wrapped = createConnectionLifecycle({ flows: [fixtureFlow('github')], store: rawStore, verifyAuthorization: async () => ({}) });
  assert.equal(typeof wrapped.beginAuthorization, 'function');
  const auditOnly = await wrapped.beginAuthorization({ providerId: 'github', userKey: USER, workspaceId: WORKSPACE, returnTarget: RETURN_TARGET });
  assert.equal(auditOnly.ok, true);

  // Invalid constructor options are refused loudly.
  assert.throws(
    () => createConnectionLifecycle({ flows: [fixtureFlow('github')], vault, verifyAuthorization: async () => ({}), attemptTtlMs: 1000 }),
    /attemptTtlMs/,
  );
  assert.throws(
    () => createConnectionLifecycle({ flows: [fixtureFlow('github'), fixtureFlow('github')], vault, verifyAuthorization: async () => ({}) }),
    /Duplicate provider flow/,
  );
});

// ---------------------------------------------------------------------------
// SW-399 — OAuth callback providerError redaction (SW-382-F1)
// ---------------------------------------------------------------------------

test('SW-399: sanitizeProviderError replaces credential-shaped values and preserves harmless OAuth error codes', () => {
  const forms = [
    ['ghp_', 'A1b2C3d4E5f6'.repeat(3)].join(''),
    ['gho_', 'A1b2C3d4E5f6'.repeat(3)].join(''),
    ['github_pat_', 'w399Synthetic0123456789'].join(''),
    ['Bearer ', 'w399-synthetic-bearer-0123456789'].join(''),
    ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ3Mzk5In0', 'w399SyntheticSignature0123456789'].join('.'),
    ['https://w399-user:', 'S3cretValue0123456789', '@example.invalid/callback'].join(''),
    ['https://example.invalid/cb?access_token=', 'w399token0123456789'].join(''),
    ['access_token=', 'w399token0123456789'].join(''),
  ];
  for (const value of forms) {
    assert.equal(sanitizeProviderError(value), 'provider_error', value);
    assert.equal(sanitizeProviderError(value).includes(value), false);
  }
  for (const harmless of [
    'access_denied', 'temporarily_unavailable', 'server_error', 'invalid_request',
    'unauthorized_client', 'invalid_scope', 'interaction_required', 'provider_custom_failure',
  ]) {
    assert.equal(sanitizeProviderError(harmless), harmless, `harmless code ${harmless} is preserved`);
  }
  assert.equal(sanitizeProviderError('  server_error  '), 'server_error');
  assert.equal(sanitizeProviderError('A'.repeat(40)), 'provider_error', 'long opaque blob is token-shaped');
  assert.equal(sanitizeProviderError('a1'.repeat(12)), 'provider_error', '24-char opaque value is token-shaped');
  assert.equal(sanitizeProviderError('has spaces not a code'), 'provider_error');
  assert.equal(sanitizeProviderError(''), 'provider_error');
  assert.equal(sanitizeProviderError('x'.repeat(81)), 'provider_error');
  assert.equal(sanitizeProviderError(undefined), 'provider_error');
  assert.equal(sanitizeProviderError(null), 'provider_error');
  assert.equal(sanitizeProviderError(123), 'provider_error');
});

test('SW-399: a token-shaped callback error never reaches the outcome, audit log or exportState; harmless codes do', async () => {
  const forms = {
    githubPat: ['ghp_', 'A1b2C3d4E5f6'.repeat(3)].join(''),
    bearer: ['Bearer ', 'w399-synthetic-bearer-0123456789'].join(''),
    jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJ3Mzk5In0', 'w399SyntheticSignature0123456789'].join('.'),
    urlCredentials: ['https://w399-user:', 'S3cretValue0123456789', '@example.invalid/callback'].join(''),
    keyValue: ['access_token=', 'w399token0123456789'].join(''),
  };
  for (const [name, secret] of Object.entries(forms)) {
    const h = createHarness();
    const begin = await beginWith(h);
    const outcome = await h.lifecycle.completeAuthorization({
      callback: callbackUrl(stateOf(begin), { code: undefined, error: secret }),
      windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
    });
    assert.equal(outcome.ok, false, name);
    assert.equal(outcome.error.code, CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED, name);
    assert.equal(outcome.error.details.providerError, 'provider_error', `${name}: details are generic`);
    assert.equal(JSON.stringify(outcome).includes(secret), false, `${name}: outcome carries no secret`);
    assert.equal(h.calls.verify.length, 0, `${name}: the verifier is never called`);
    const audit = h.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
    const failure = audit.find((entry) => entry.type === 'authorization_failed');
    assert.equal(failure.providerError, 'provider_error', `${name}: audit records the generic code`);
    assert.equal(JSON.stringify(audit).includes(secret), false, `${name}: audit log carries no secret`);
    assert.equal(JSON.stringify(h.lifecycle.exportState()).includes(secret), false, `${name}: exported state carries no secret`);
  }

  // Harmless denied and failed provider codes still round-trip as useful codes.
  const deniedHarness = createHarness();
  const deniedBegin = await beginWith(deniedHarness);
  const denied = await deniedHarness.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(deniedBegin), { code: undefined, error: 'access_denied' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.error.code, CONNECTION_ERROR_CODES.AUTHORIZATION_DENIED);
  const deniedAudit = deniedHarness.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
  assert.ok(deniedAudit.some((entry) => entry.type === 'authorization_denied' && entry.providerError === 'access_denied'));

  const harmlessHarness = createHarness();
  const harmlessBegin = await beginWith(harmlessHarness);
  const harmless = await harmlessHarness.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(harmlessBegin), { code: undefined, error: 'temporarily_unavailable' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(harmless.ok, false);
  assert.equal(harmless.error.code, CONNECTION_ERROR_CODES.AUTHORIZATION_FAILED);
  assert.equal(harmless.error.details.providerError, 'temporarily_unavailable');
  const harmlessAudit = harmlessHarness.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
  assert.ok(harmlessAudit.some((entry) => entry.type === 'authorization_failed' && entry.providerError === 'temporarily_unavailable'));

  // The state gate still comes first: a wrong state with a token error is
  // rejected and does not consume the still-valid attempt.
  const csrfHarness = createHarness();
  const issued = await beginWith(csrfHarness);
  const csrfSecret = ['ghp_', 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4'].join('');
  const wrongState = await csrfHarness.lifecycle.completeAuthorization({
    callback: callbackUrl('fixture-wrong-state', { code: undefined, error: csrfSecret }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(wrongState.ok, false);
  assert.equal(wrongState.error.code, CONNECTION_ERROR_CODES.STATE_MISMATCH);
  assert.equal(JSON.stringify(wrongState).includes(csrfSecret), false);
  assert.equal(csrfHarness.calls.verify.length, 0);
  const stillValid = await csrfHarness.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(issued)),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(stillValid.ok, true, 'the valid attempt survives a wrong-state callback');
});

test('SW-399: hydrateState re-sanitises a legacy unredacted providerError before getAuditLog/exportState', async () => {
  const h = createHarness();
  const begin = await beginWith(h);
  const outcome = await h.lifecycle.completeAuthorization({
    callback: callbackUrl(stateOf(begin), { code: undefined, error: 'server_error' }),
    windowId: RETURN_TARGET.windowId, activeUserKey: USER, providerId: 'github',
  });
  assert.equal(outcome.error.details.providerError, 'server_error');
  const snapshot = h.lifecycle.exportState();
  const legacySecret = ['ghp_', 'LegacyHydrate1234567890'.repeat(2)].join('');
  let patched = 0;
  for (const entry of snapshot.audit) {
    if (entry && entry.type === 'authorization_failed' && entry.providerError === 'server_error') {
      entry.providerError = legacySecret;
      patched += 1;
    }
  }
  assert.ok(patched >= 1, 'a persisted failed audit entry was mutated to the legacy shape');
  snapshot.attempts = [];
  assert.equal(JSON.stringify(snapshot).includes(legacySecret), true, 'the mutated snapshot carries the legacy raw value');

  const restored = createHarness();
  const result = restored.lifecycle.hydrateState(snapshot);
  assert.equal(result.ok, true);
  const audit = restored.lifecycle.getAuditLog({ userKey: USER, workspaceId: WORKSPACE });
  const entry = audit.find((candidate) => candidate.type === 'authorization_failed');
  assert.ok(entry, 'the legacy audit entry is hydrated');
  assert.equal(entry.providerError, 'provider_error', 'hydration replaces the raw providerError with the generic code');
  assert.equal(JSON.stringify(audit).includes(legacySecret), false);
  assert.equal(JSON.stringify(restored.lifecycle.exportState()).includes(legacySecret), false);
  assert.ok(restored.lifecycle.exportState().audit.some((candidate) => candidate.providerError === 'provider_error'));
});

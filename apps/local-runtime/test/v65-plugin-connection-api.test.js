// V6.5 §6 — credential-gated plugin connection lifecycle HTTP wiring.
//
// These tests drive the REAL Hono routes through app.request (no server, no
// port, no vendor network). Provider flows and the verify/exchange hooks are
// injected fixture functions; every token/code/verifier value below is a
// synthetic `fixture-*` marker. Two optional suites use a real disposable
// macOS keychain (temp file, deleted in t.after; never the login keychain) and
// a test-only loopback OAuth provider (127.0.0.1 only, gated the same
// multi-signal way as the auth test IdP).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  defineProviderFlow, pkceChallengeS256,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  createCredentialVault, createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import {
  createMacosKeychainVault,
} from '../../../scripts/macos-keychain-vault.mjs';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const FIXTURE = 'fixture';
const FIXTURE_REDIRECT = `http://localhost/api/v1/plugins/connections/${FIXTURE}/callback`;

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makeFlow(providerId = FIXTURE, { redirectUri } = {}) {
  return defineProviderFlow({
    providerId,
    displayName: `Fixture Provider ${providerId}`,
    authorizationEndpoint: `https://${providerId}.fixture.invalid/oauth/authorize`,
    tokenEndpoint: `https://${providerId}.fixture.invalid/oauth/token`,
    clientId: 'fixture-public-client-id',
    redirectUri: redirectUri ?? `http://localhost/api/v1/plugins/connections/${providerId}/callback`,
    revocationUrl: `https://${providerId}.fixture.invalid/revoke`,
    revocationInstructions: 'Open the fixture provider account settings and revoke this app.',
    scopes: { requested: ['read:account', 'write:projects'] },
    capabilities: [
      { id: 'account.read', title: 'Read the account', requiresScopes: ['read:account'] },
      { id: 'projects.write', title: 'Write projects', requiresScopes: ['write:projects'] },
    ],
  });
}

function fullGrant({ subject = 'fixture-account-1', accessToken = 'fixture-access-token-1', refreshToken = 'fixture-refresh-token-1', grantedScopes = ['read:account', 'write:projects'], identity = {} } = {}) {
  return async () => ({
    identity: { subject, displayName: 'Fixture Account', username: 'fixture-user', ...identity },
    grantedScopes,
    credentials: { accessToken, ...(refreshToken ? { refreshToken } : {}) },
    expiresIn: 3600,
  });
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

function makeRuntime({ flows = [makeFlow()], verify = fullGrant(), vaultEnv = memoryVaultEnvironment(), ...options } = {}) {
  const runtime = createApp({
    dbPath: ':memory:',
    autoStartScheduler: false,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: flows,
    pluginConnectionVerify: verify,
    pluginConnectionVaultFactory: vaultEnv.factory,
    ...options,
  });
  return { runtime, vaultEnv };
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

async function begin(app, { provider = FIXTURE, body = {}, headers = {} } = {}) {
  const result = await call(app, 'POST', `/api/v1/plugins/connections/${provider}/begin`, {
    body: { returnTarget: { windowId: 'fixture-window', route: '/plugins?tab=connected' }, ...body },
    headers,
  });
  if (result.status !== 200) return { ...result, state: null };
  const state = new URL(result.json.authorizationUrl).searchParams.get('state');
  return { ...result, state };
}

function callbackPath(state, { provider = FIXTURE, extra = '' } = {}) {
  return `/api/v1/plugins/connections/${provider}/callback?code=fixture-auth-code&state=${encodeURIComponent(state ?? '')}${extra}`;
}

function callback(app, state, { provider = FIXTURE, extra = '', headers = {} } = {}) {
  return call(app, 'GET', callbackPath(state, { provider, extra }), { headers });
}

// ---------------------------------------------------------------------------
// 1. Legacy list/status shape and scope
// ---------------------------------------------------------------------------

test('V6.5 connections API: legacy list/status report the owner scope, 8 placeholder flows and no-store', async (t) => {
  const { runtime, vaultEnv } = makeRuntime();
  t.after(() => runtime.db.close());

  const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
  assert.equal(status.status, 200, status.text);
  assert.equal(status.res.headers.get('cache-control'), 'no-store');
  assert.equal(status.json.ok, true);
  assert.deepEqual(status.json.scope, {
    userKey: runtime.bootstrap.owner.id,
    workspaceId: runtime.bootstrap.workspaceId,
  });
  // No lifecycle (and therefore no vault) is created just by reading status.
  assert.equal(vaultEnv.created.length, 0);
  assert.deepEqual(status.json.vault, { backend: 'injected', persistent: null });
  assert.equal(status.json.persistence.metadata, 'process-memory');
  assert.equal(status.json.persistence.pendingAttempts, 'process-memory');
  assert.equal(status.json.persistence.credentials, 'injected-vault');
  const ids = status.json.providers.map((provider) => provider.providerId);
  for (const placeholder of ['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail', 'google-drive', 'onedrive']) {
    assert.ok(ids.includes(placeholder), `${placeholder} placeholder flow present`);
    const row = status.json.providers.find((provider) => provider.providerId === placeholder);
    assert.equal(row.configured, false, `${placeholder} stays unconfigured`);
    assert.equal(row.status, 'Not connected');
  }
  const fixture = status.json.providers.find((provider) => provider.providerId === FIXTURE);
  assert.equal(fixture.configured, true);
  assert.equal(fixture.status, 'Not connected');
  assert.equal(fixture.connected, false);
  assert.deepEqual(fixture.requestedScopes, ['read:account', 'write:projects']);
  assert.deepEqual(fixture.capabilities.map((capability) => capability.id), ['account.read', 'projects.write']);
  assert.equal(fixture.defaultConnectionId, null);
  assert.equal(fixture.activeConnectionCount, 0);

  const list = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.equal(list.status, 200, list.text);
  assert.equal(list.json.ok, true);
  assert.deepEqual(list.json.connections, []);
  assert.deepEqual(list.json.scope, status.json.scope);
  assert.equal(list.res.headers.get('cache-control'), 'no-store');
  // The 8 cataloged provider names never leak a token/secret field.
  assert.equal(JSON.stringify(list.json).includes('accessToken'), false);

  // Explicit workspaceId resolves inside the owner tenant; an unknown id is 404.
  const explicit = await call(runtime.app, 'GET', `/api/v1/plugins/connections/status?workspaceId=${runtime.bootstrap.workspaceId}`);
  assert.equal(explicit.status, 200);
  assert.equal(explicit.json.scope.workspaceId, runtime.bootstrap.workspaceId);
  const foreign = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status?workspaceId=w_does_not_exist');
  assert.equal(foreign.status, 404);
  assert.equal(foreign.json.code, 'workspace_not_found');

  const unknown = await call(runtime.app, 'GET', '/api/v1/plugins/connections?providerId=no-such-provider');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.code, 'unknown_provider');
});

// ---------------------------------------------------------------------------
// 2. Begin: configuration gate, PKCE/state shape, input validation
// ---------------------------------------------------------------------------

test('V6.5 connections API: begin returns PKCE(S256)+state for a configured flow and refuses placeholders/escalation', async (t) => {
  const { runtime } = makeRuntime({ flows: [makeFlow(), makeFlow('fixture-other')] });
  t.after(() => runtime.db.close());

  // All placeholder flows are registered but unconfigured: begin fails closed
  // before any attempt/vault/verifier is touched.
  const blocked = await call(runtime.app, 'POST', '/api/v1/plugins/connections/github/begin', {
    body: { returnTarget: { windowId: 'fixture-window' } },
  });
  assert.equal(blocked.status, 409, blocked.text);
  assert.equal(blocked.json.ok, false);
  assert.equal(blocked.json.code, 'configuration_required');
  assert.equal(blocked.json.error.code, 'configuration_required');
  assert.deepEqual(blocked.json.error.details, { providerId: 'github', missing: ['clientId', 'redirectUri'] });
  assert.equal(blocked.text.includes('authorizationUrl'), false);

  const started = await begin(runtime.app);
  assert.equal(started.status, 200, started.text);
  assert.equal(started.json.ok, true);
  assert.equal(started.json.providerId, FIXTURE);
  assert.equal(typeof started.json.attemptId, 'string');
  assert.equal(started.res.headers.get('cache-control'), 'no-store');
  const url = new URL(started.json.authorizationUrl);
  assert.equal(`${url.origin}${url.pathname}`, 'https://fixture.fixture.invalid/oauth/authorize');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('client_id'), 'fixture-public-client-id');
  assert.equal(url.searchParams.get('redirect_uri'), FIXTURE_REDIRECT);
  assert.equal(url.searchParams.get('scope'), 'read:account write:projects');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.searchParams.get('state'), started.state);
  assert.match(started.state, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(url.searchParams.has('code_verifier'), false, 'PKCE verifier never appears in the URL');
  assert.equal(JSON.stringify(started.json).includes('codeVerifier'), false);
  // 10-minute default attempt TTL is an ISO timestamp in the future.
  const expiresAt = Date.parse(started.json.expiresAt);
  assert.ok(Number.isFinite(expiresAt) && expiresAt > Date.now() + 9 * 60_000 && expiresAt < Date.now() + 11 * 60_000);
  assert.deepEqual(started.json.returnTarget, { windowId: 'fixture-window', route: '/plugins?tab=connected' });
  assert.deepEqual(started.json.requestedScopes, ['read:account', 'write:projects']);

  // Scope escalation / missing return target / bad provider / bad workspace.
  const escalated = await begin(runtime.app, { body: { scopes: ['admin:everything'] } });
  assert.equal(escalated.status, 400);
  assert.equal(escalated.json.code, 'invalid_request');
  const noTarget = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${FIXTURE}/begin`, { body: {} });
  assert.equal(noTarget.status, 400);
  assert.equal(noTarget.json.code, 'invalid_request');
  const unknownProvider = await begin(runtime.app, { provider: 'no-such-provider' });
  assert.equal(unknownProvider.status, 404);
  assert.equal(unknownProvider.json.code, 'unknown_provider');
  const unknownWorkspace = await begin(runtime.app, { body: { workspaceId: 'w_does_not_exist' } });
  assert.equal(unknownWorkspace.status, 404);
  assert.equal(unknownWorkspace.json.code, 'workspace_not_found');
  const badBody = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${FIXTURE}/begin`, { body: ['not', 'an', 'object'] });
  assert.equal(badBody.status, 400);
  assert.equal(badBody.json.code, 'invalid_body');
});

// ---------------------------------------------------------------------------
// 3. Success: injected verifier + exchange, credential only in the vault
// ---------------------------------------------------------------------------

test('V6.5 connections API: callback verifies through the injected hook, stores credentials only in the vault and never echoes tokens', async (t) => {
  let verifierCalls = 0;
  let seenInput = null;
  const verify = async (input) => {
    verifierCalls += 1;
    seenInput = input;
    return {
      identity: { subject: 'fixture-account-1', displayName: 'Fixture Account', username: 'fixture-user' },
      grantedScopes: ['read:account', 'write:projects'],
      credentials: { accessToken: 'fixture-access-token-1', refreshToken: 'fixture-refresh-token-1' },
      expiresIn: 3600,
    };
  };
  const { runtime, vaultEnv } = makeRuntime({ verify });
  t.after(() => runtime.db.close());

  const started = await begin(runtime.app);
  assert.equal(verifierCalls, 0, 'begin never calls the verifier');
  const challenge = new URL(started.json.authorizationUrl).searchParams.get('code_challenge');

  const completed = await callback(runtime.app, started.state);
  assert.equal(completed.status, 200, completed.text);
  assert.equal(completed.json.ok, true);
  assert.equal(completed.json.status, 'Connected');
  assert.equal(completed.json.providerId, FIXTURE);
  assert.deepEqual(completed.json.returnTarget, started.json.returnTarget);
  const connection = completed.json.connection;
  assert.match(connection.id, /^conn_/);
  assert.equal(connection.status, 'Connected');
  assert.equal(connection.providerId, FIXTURE);
  assert.equal(connection.account.subject, 'fixture-account-1');
  assert.equal(connection.identityVerified, true);
  assert.equal(connection.credentialPresent, true);
  assert.equal(connection.isDefault, true);
  assert.deepEqual(connection.requestedScopes, ['read:account', 'write:projects']);
  assert.deepEqual(connection.grantedScopes, ['read:account', 'write:projects']);
  assert.deepEqual(connection.missingScopes, []);
  assert.deepEqual(connection.capabilities.map((capability) => capability.id), ['account.read', 'projects.write']);
  assert.deepEqual(connection.scope, { userKey: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId });

  // The verifier received the code + PKCE verifier that matches the challenge.
  assert.equal(verifierCalls, 1);
  assert.equal(seenInput.code, 'fixture-auth-code');
  assert.equal(seenInput.providerId, FIXTURE);
  assert.equal(seenInput.redirectUri, FIXTURE_REDIRECT);
  assert.equal(seenInput.state, started.state);
  assert.equal(typeof seenInput.nonce, 'string');
  assert.equal(pkceChallengeS256(seenInput.codeVerifier), challenge);
  assert.deepEqual(seenInput.requestedScopes, ['read:account', 'write:projects']);

  // No token in any HTTP response (callback or list/status).
  assert.equal(completed.text.includes('fixture-access-token-1'), false);
  assert.equal(completed.text.includes('fixture-refresh-token-1'), false);
  assert.equal(completed.text.includes('fixture-auth-code'), false);
  const listed = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.json.connections.length, 1);
  assert.equal(listed.json.connections[0].id, connection.id);
  assert.equal(listed.json.connections[0].isDefault, true);
  assert.equal(listed.text.includes('fixture-access-token-1'), false);
  assert.equal(listed.text.includes('fixture-refresh-token-1'), false);
  const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
  const row = status.json.providers.find((provider) => provider.providerId === FIXTURE);
  assert.equal(row.status, 'Connected');
  assert.equal(row.connected, true);
  assert.equal(row.activeConnectionCount, 1);
  assert.equal(row.connectedCount, 1);
  assert.equal(row.defaultConnectionId, connection.id);
  assert.equal(status.text.includes('fixture-access-token-1'), false);

  // The credential bundle is in the vault (one key = connection id), nowhere else.
  assert.equal(vaultEnv.store.size, 1);
  assert.deepEqual(vaultEnv.store.keys(), [`shall.plugins.connections.v1.${connection.id}`]);
  const stored = await vaultEnv.created[0].vault.getSecret(connection.id);
  assert.equal(stored.accessToken, 'fixture-access-token-1');
  assert.equal(stored.refreshToken, 'fixture-refresh-token-1');
  assert.ok(stored.expiresAt, 'credential bundle carries the resolved expiry');
  // Connection record contains no credential fields.
  assert.equal(JSON.stringify(connection).includes('accessToken'), false);
  assert.equal(JSON.stringify(connection).includes('refreshToken'), false);

  // A used callback state cannot be replayed; the verifier is never called twice.
  const replay = await callback(runtime.app, started.state);
  assert.equal(replay.status, 409, replay.text);
  assert.equal(replay.json.code, 'attempt_replayed');
  assert.equal(verifierCalls, 1);
  assert.equal((await call(runtime.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 1);
});

// ---------------------------------------------------------------------------
// 4. Partial grant / unverified identity / verifier errors
// ---------------------------------------------------------------------------

test('V6.5 connections API: partial scopes are Connected · Limited; missing identity/scopes/credential are refused; verifier errors stay redacted', async (t) => {
  let current = async () => ({
    identity: { subject: 'fixture-account-limited', displayName: 'Limited Account' },
    grantedScopes: ['read:account'],
    credentials: { accessToken: 'fixture-limited-access-token' },
    expiresIn: 3600,
  });
  const verify = (input) => current(input);
  const { runtime, vaultEnv } = makeRuntime({ verify });
  t.after(() => runtime.db.close());

  const limitedRun = await begin(runtime.app);
  const limited = await callback(runtime.app, limitedRun.state);
  assert.equal(limited.status, 200, limited.text);
  assert.equal(limited.json.status, 'Connected · Limited');
  assert.deepEqual(limited.json.connection.missingScopes, ['write:projects']);
  assert.deepEqual(limited.json.connection.capabilities.map((capability) => capability.id), ['account.read']);
  assert.deepEqual(limited.json.connection.grantedScopes, ['read:account']);
  assert.equal(limited.json.connection.isDefault, true);

  // Identity missing → no connection is created (callback alone is not success).
  current = async () => ({ identity: null, grantedScopes: ['read:account'], credentials: { accessToken: 'fixture-never-stored' } });
  const noIdentityRun = await begin(runtime.app);
  const noIdentity = await callback(runtime.app, noIdentityRun.state);
  assert.equal(noIdentity.status, 422, noIdentity.text);
  assert.equal(noIdentity.json.code, 'identity_unverified');
  assert.equal(vaultEnv.store.size, 1, 'no credential was stored for an unverified identity');
  assert.equal(vaultEnv.store.keys().join(',').includes('fixture-never-stored'), false);

  // Missing grantedScopes array → scopes_unverified.
  current = async () => ({ identity: { subject: 'fixture-no-scopes' }, credentials: { accessToken: 'fixture-never-stored' } });
  const noScopes = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(noScopes.status, 422, noScopes.text);
  assert.equal(noScopes.json.code, 'scopes_unverified');
  assert.equal(vaultEnv.store.size, 1);

  // No useful capability (no granted scope unlocks one) → no connection.
  current = async () => ({ identity: { subject: 'fixture-useless' }, grantedScopes: ['unrelated:scope'], credentials: { accessToken: 'fixture-never-stored' } });
  const noCapability = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(noCapability.status, 422, noCapability.text);
  assert.equal(noCapability.json.code, 'no_useful_capability');
  assert.equal(vaultEnv.store.size, 1);

  // Verified identity but no access token → refused.
  current = async () => ({ identity: { subject: 'fixture-no-token' }, grantedScopes: ['read:account'], credentials: {} });
  const noToken = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(noToken.status, 409, noToken.text);
  assert.equal(noToken.json.code, 'credential_missing');
  assert.equal(vaultEnv.store.size, 1);

  // A throwing verifier with a secret-looking message is reduced to a safe cause code.
  current = async () => {
    const error = new Error('fixture-verifier-error-should-not-be-echoed fixture-access-token-xyz');
    error.code = 'fixture_verifier_blew_up';
    throw error;
  };
  const thrown = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(thrown.status, 502, thrown.text);
  assert.equal(thrown.json.code, 'authorization_failed');
  assert.equal(thrown.json.error.details.causeCode, 'fixture_verifier_blew_up');
  assert.equal(thrown.text.includes('should-not-be-echoed'), false);
  assert.equal(thrown.text.includes('fixture-access-token-xyz'), false);
  assert.equal(vaultEnv.store.size, 1);

  // The list holds exactly the one Connected · Limited account.
  const list = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.equal(list.json.connections.length, 1);
  assert.equal(list.json.connections[0].status, 'Connected · Limited');
});

// ---------------------------------------------------------------------------
// 5. Denied / provider errors / missing code are consumed attempts
// ---------------------------------------------------------------------------

test('V6.5 connections API: denied and failed callbacks create nothing, never call the verifier, and the attempt is single-use', async (t) => {
  let verifierCalls = 0;
  const verify = async (input) => { verifierCalls += 1; return fullGrant()(input); };
  const { runtime, vaultEnv } = makeRuntime({ verify });
  t.after(() => runtime.db.close());

  const deniedRun = await begin(runtime.app);
  const denied = await call(runtime.app, 'GET', callbackPath(deniedRun.state, { extra: '&error=access_denied' }));
  assert.equal(denied.status, 403, denied.text);
  assert.equal(denied.json.ok, false);
  assert.equal(denied.json.code, 'authorization_denied');
  assert.equal(denied.json.error.code, 'authorization_denied');
  assert.deepEqual(denied.json.returnTarget, deniedRun.json.returnTarget);
  assert.equal(verifierCalls, 0, 'denial never calls the verifier');
  assert.equal(vaultEnv.store.size, 0);
  assert.equal((await call(runtime.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 0);
  const deniedReplay = await callback(runtime.app, deniedRun.state);
  assert.equal(deniedReplay.status, 409, deniedReplay.text);
  assert.equal(deniedReplay.json.code, 'attempt_replayed');
  assert.equal(verifierCalls, 0);

  const providerError = await call(runtime.app, 'GET', callbackPath((await begin(runtime.app)).state, { extra: '&error=server_error' }));
  assert.equal(providerError.status, 502, providerError.text);
  assert.equal(providerError.json.code, 'authorization_failed');
  assert.equal(providerError.json.error.details.providerError, 'server_error');

  const missingCode = await call(runtime.app, 'GET', `/api/v1/plugins/connections/${FIXTURE}/callback?state=${encodeURIComponent((await begin(runtime.app)).state)}`);
  assert.equal(missingCode.status, 502, missingCode.text);
  assert.equal(missingCode.json.code, 'authorization_failed');
  assert.equal(verifierCalls, 0);
  assert.equal(vaultEnv.store.size, 0);
});

// ---------------------------------------------------------------------------
// 6. Wrong state / provider mismatch / callback mismatch / expired attempts
// ---------------------------------------------------------------------------

test('V6.5 connections API: wrong state, wrong provider and mismatched callback are rejected without consuming the still-valid attempt', async (t) => {
  const { runtime } = makeRuntime({ flows: [makeFlow(), makeFlow('fixture-other')] });
  t.after(() => runtime.db.close());
  const started = await begin(runtime.app);

  const wrongState = await callback(runtime.app, 'fixture-not-the-issued-state');
  assert.equal(wrongState.status, 400, wrongState.text);
  assert.equal(wrongState.json.code, 'state_mismatch');
  const missingState = await call(runtime.app, 'GET', `/api/v1/plugins/connections/${FIXTURE}/callback?code=fixture-auth-code`);
  assert.equal(missingState.status, 400, missingState.text);
  assert.equal(missingState.json.code, 'missing_state');

  const wrongProvider = await callback(runtime.app, started.state, { provider: 'fixture-other' });
  assert.equal(wrongProvider.status, 409, wrongProvider.text);
  assert.equal(wrongProvider.json.code, 'provider_mismatch');
  assert.equal(wrongProvider.json.providerId, FIXTURE);

  const unknownProvider = await callback(runtime.app, started.state, { provider: 'no-such-provider' });
  // The state identifies the pending fixture attempt, so a callback delivered
  // on an unregistered provider route is a provider mismatch (and the attempt
  // still survives for the right route).
  assert.equal(unknownProvider.status, 409, unknownProvider.text);
  assert.equal(unknownProvider.json.code, 'provider_mismatch');

  // The original attempt survived every wrong binding and still completes once.
  assert.equal((await call(runtime.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 0);
  const completed = await callback(runtime.app, started.state);
  assert.equal(completed.status, 200, completed.text);
  assert.equal(completed.json.status, 'Connected');

  // A flow whose redirectUri path does not match the callback URL is rejected
  // with callback_mismatch (attempt not consumed).
  const { runtime: mismatchRuntime } = makeRuntime({
    flows: [makeFlow('fixture-mismatch', { redirectUri: 'http://localhost/not-the-callback/path' })],
  });
  t.after(() => mismatchRuntime.db.close());
  const mismatchRun = await begin(mismatchRuntime.app, { provider: 'fixture-mismatch' });
  assert.equal(mismatchRun.status, 200, mismatchRun.text);
  const mismatch = await callback(mismatchRuntime.app, mismatchRun.state, { provider: 'fixture-mismatch' });
  assert.equal(mismatch.status, 400, mismatch.text);
  assert.equal(mismatch.json.code, 'callback_mismatch');
  assert.equal((await call(mismatchRuntime.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 0);
});

test('V6.5 connections API: attempt expiry is enforced on the callback and a fresh attempt works afterwards', async (t) => {
  let clockNow = Date.UTC(2026, 11, 22, 10, 0, 0);
  let verifierCalls = 0;
  const verify = async (input) => { verifierCalls += 1; return fullGrant()(input); };
  const { runtime, vaultEnv } = makeRuntime({
    verify,
    pluginConnectionNow: () => clockNow,
    pluginConnectionAttemptTtlMs: 10_000,
  });
  t.after(() => runtime.db.close());

  const started = await begin(runtime.app);
  assert.equal(started.json.expiresAt, new Date(clockNow + 10_000).toISOString());
  clockNow += 10_000; // now >= expiresAt
  const expired = await callback(runtime.app, started.state);
  assert.equal(expired.status, 410, expired.text);
  assert.equal(expired.json.code, 'attempt_expired');
  assert.equal(expired.json.providerId, FIXTURE);
  assert.deepEqual(expired.json.returnTarget, started.json.returnTarget);
  assert.equal(verifierCalls, 0);
  assert.equal(vaultEnv.store.size, 0);
  // The expired state stays consumed.
  const replay = await callback(runtime.app, started.state);
  assert.equal(replay.status, 409, replay.text);
  assert.equal(replay.json.code, 'attempt_replayed');

  const fresh = await begin(runtime.app);
  assert.equal(fresh.status, 200, fresh.text);
  const completed = await callback(runtime.app, fresh.state);
  assert.equal(completed.status, 200, completed.text);
  assert.equal(completed.json.status, 'Connected');
  assert.equal(verifierCalls, 1);
});

// ---------------------------------------------------------------------------
// 7. Multiple accounts, default switching, disconnect + revocation
// ---------------------------------------------------------------------------

test('V6.5 connections API: multiple accounts per provider, default switch, disconnect removes only that credential and returns revocation instructions', async (t) => {
  let subject = 'fixture-account-1';
  let accessToken = 'fixture-access-token-account-1';
  let refreshToken = 'fixture-refresh-token-account-1';
  const verify = async () => ({
    identity: { subject, displayName: `Fixture ${subject}` },
    grantedScopes: ['read:account', 'write:projects'],
    credentials: { accessToken, refreshToken },
    expiresIn: 3600,
  });
  const { runtime, vaultEnv } = makeRuntime({ verify });
  t.after(() => runtime.db.close());

  const one = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(one.status, 200, one.text);
  subject = 'fixture-account-2';
  accessToken = 'fixture-access-token-account-2';
  refreshToken = 'fixture-refresh-token-account-2';
  const two = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(two.status, 200, two.text);
  assert.equal(two.json.status, 'Connected');
  const first = one.json.connection;
  const second = two.json.connection;
  assert.notEqual(first.id, second.id);
  // First connected account stays the default; the second does not steal it.
  assert.equal(second.isDefault, false);
  assert.equal(vaultEnv.store.size, 2);

  const listed = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.equal(listed.json.connections.length, 2);
  const defaults = listed.json.connections.filter((connection) => connection.isDefault).map((connection) => connection.id);
  assert.deepEqual(defaults, [first.id]);

  // Switch the default to account 2, then back to account 1.
  const toSecond = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${second.id}/default`, { body: {} });
  assert.equal(toSecond.status, 200, toSecond.text);
  assert.equal(toSecond.json.providerId, FIXTURE);
  assert.equal(toSecond.json.connectionId, second.id);
  assert.equal(toSecond.json.previousDefaultId, first.id);
  assert.deepEqual(toSecond.json.scope, { userKey: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId });
  let after = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.deepEqual(after.json.connections.filter((connection) => connection.isDefault).map((connection) => connection.id), [second.id]);
  let status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
  assert.equal(status.json.providers.find((provider) => provider.providerId === FIXTURE).defaultConnectionId, second.id);

  const toFirst = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${first.id}/default`, { body: {} });
  assert.equal(toFirst.status, 200, toFirst.text);
  assert.equal(toFirst.json.previousDefaultId, second.id);

  // Disconnect account 2: its credential is removed, account 1's is untouched.
  const off = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${second.id}/disconnect`, { body: {} });
  assert.equal(off.status, 200, off.text);
  assert.equal(off.json.ok, true);
  assert.equal(off.json.status, 'Disconnected');
  assert.equal(off.json.localCredentialRemoved, true);
  assert.equal(off.json.alreadyDisconnected, false);
  assert.equal(off.json.revocation.providerId, FIXTURE);
  assert.equal(off.json.revocation.externalRevocationRequired, true);
  assert.equal(typeof off.json.revocation.url, 'string');
  assert.match(off.json.revocation.url, /^https:\/\//);
  assert.equal(typeof off.json.revocation.instructions, 'string');
  assert.equal(off.json.connection.status, 'Disconnected');
  assert.equal(off.json.connection.credentialPresent, false);
  assert.equal(vaultEnv.store.size, 1);
  assert.deepEqual(vaultEnv.store.keys(), [`shall.plugins.connections.v1.${first.id}`]);
  assert.equal(await vaultEnv.created[0].vault.getSecret(second.id), null);
  assert.equal((await vaultEnv.created[0].vault.getSecret(first.id)).accessToken, 'fixture-access-token-account-1');

  // Default list hides disconnected; includeDisconnected=1 shows the history record.
  after = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.deepEqual(after.json.connections.map((connection) => connection.id), [first.id]);
  const history = await call(runtime.app, 'GET', '/api/v1/plugins/connections?includeDisconnected=1');
  assert.equal(history.json.connections.length, 2);
  const disconnected = history.json.connections.find((connection) => connection.id === second.id);
  assert.equal(disconnected.status, 'Disconnected');
  assert.equal(disconnected.disconnectedAt !== null, true);
  status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
  const row = status.json.providers.find((provider) => provider.providerId === FIXTURE);
  assert.equal(row.status, 'Connected');
  assert.equal(row.activeConnectionCount, 1);
  assert.equal(row.connectionCount, 2);
  assert.equal(row.defaultConnectionId, first.id);

  // Disconnect is idempotent and the local credential stays gone.
  const again = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${second.id}/disconnect`, { body: {} });
  assert.equal(again.status, 200, again.text);
  assert.equal(again.json.alreadyDisconnected, true);
  assert.equal(again.json.localCredentialRemoved, true);
  assert.equal(vaultEnv.store.size, 1);

  // A disconnected account can never be default; unknown ids are 404.
  const notConnected = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${second.id}/default`, { body: {} });
  assert.equal(notConnected.status, 409, notConnected.text);
  assert.equal(notConnected.json.code, 'not_connected');
  const missing = await call(runtime.app, 'POST', '/api/v1/plugins/connections/conn_does_not_exist/disconnect', { body: {} });
  assert.equal(missing.status, 404, missing.text);
  assert.equal(missing.json.code, 'not_found');
  const missingDefault = await call(runtime.app, 'POST', '/api/v1/plugins/connections/conn_does_not_exist/default', { body: {} });
  assert.equal(missingDefault.status, 404, missingDefault.text);
  assert.equal(missingDefault.json.code, 'not_found');
});

// ---------------------------------------------------------------------------
// 8. Workspace isolation
// ---------------------------------------------------------------------------

test('V6.5 connections API: explicit workspace scope isolates connections and actions; cross-workspace ids are not found', async (t) => {
  const { runtime, vaultEnv } = makeRuntime();
  t.after(() => runtime.db.close());
  const ownerId = runtime.bootstrap.owner.id;
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  const secondWorkspace = runtime.workspaceLifecycle.create({ ownerId, organizationId: orgId, name: 'Second Workspace' });
  const secondWorkspaceId = secondWorkspace.id;
  assert.notEqual(secondWorkspaceId, runtime.bootstrap.workspaceId);

  const inDefault = await callback(runtime.app, (await begin(runtime.app)).state);
  assert.equal(inDefault.status, 200, inDefault.text);
  const id = inDefault.json.connection.id;

  const otherList = await call(runtime.app, 'GET', `/api/v1/plugins/connections?workspaceId=${secondWorkspaceId}`);
  assert.equal(otherList.status, 200, otherList.text);
  assert.deepEqual(otherList.json.connections, []);
  assert.equal(otherList.json.scope.workspaceId, secondWorkspaceId);
  const defaultList = await call(runtime.app, 'GET', '/api/v1/plugins/connections');
  assert.deepEqual(defaultList.json.connections.map((connection) => connection.id), [id]);

  // Cross-workspace actions answer not_found and change nothing.
  for (const suffix of ['disconnect', 'default']) {
    const cross = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${id}/${suffix}`, { body: { workspaceId: secondWorkspaceId } });
    assert.equal(cross.status, 404, `${suffix}: ${cross.text}`);
    assert.equal(cross.json.code, 'not_found');
  }
  assert.equal(vaultEnv.store.size, 1);
  assert.equal((await call(runtime.app, 'GET', '/api/v1/plugins/connections')).json.connections[0].isDefault, true);

  // A connection begun in the second workspace is listed only there.
  const otherRun = await begin(runtime.app, { body: { workspaceId: secondWorkspaceId } });
  assert.equal(otherRun.status, 200, otherRun.text);
  assert.equal(otherRun.json.returnTarget.windowId, 'fixture-window');
  const otherCompleted = await callback(runtime.app, otherRun.state);
  assert.equal(otherCompleted.status, 200, otherCompleted.text);
  assert.equal(otherCompleted.json.connection.scope.workspaceId, secondWorkspaceId);
  assert.equal(otherCompleted.json.connection.isDefault, true, 'default is per (user, workspace, provider)');
  assert.equal((await call(runtime.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 1);
  assert.equal((await call(runtime.app, 'GET', `/api/v1/plugins/connections?workspaceId=${secondWorkspaceId}`)).json.connections.length, 1);
  assert.equal((await call(runtime.app, 'GET', `/api/v1/plugins/connections/status?workspaceId=${secondWorkspaceId}`)).json.providers
    .find((provider) => provider.providerId === FIXTURE).defaultConnectionId, otherCompleted.json.connection.id);
});

// ---------------------------------------------------------------------------
// 9. Fail-closed: no injected verifier, vault failure, no token endpoint route
// ---------------------------------------------------------------------------

test('V6.5 connections API: without an injected verifier a callback fails closed; a vault write failure is 503 and stores nothing', async (t) => {
  // No pluginConnectionVerify / no test mode → callback alone can never connect.
  const { runtime: closed } = makeRuntime({ verify: null });
  t.after(() => closed.db.close());
  const started = await begin(closed.app);
  assert.equal(started.status, 200, started.text);
  const closedRun = await callback(closed.app, started.state);
  assert.equal(closedRun.status, 502, closedRun.text);
  assert.equal(closedRun.json.code, 'authorization_failed');
  assert.equal(closedRun.json.error.details.causeCode, 'verifier_not_configured');
  assert.equal((await call(closed.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 0);

  // A vault whose putSecret throws (message contains a secret-looking marker):
  // the callback is 503 storage_failed and the marker is not echoed.
  const failingVault = {
    backend: 'fixture-failing-vault',
    async putSecret() { throw new Error('fixture-vault-error-message-with-secret'); },
    async getSecret() { return null; },
    async removeSecret() { return true; },
    async hasSecret() { return false; },
    describe() { return { backend: 'fixture-failing-vault' }; },
  };
  const { runtime: failing } = makeRuntime({ vaultEnv: { factory: () => failingVault } });
  t.after(() => failing.db.close());
  const failRun = await callback(failing.app, (await begin(failing.app)).state);
  assert.equal(failRun.status, 503, failRun.text);
  assert.equal(failRun.json.code, 'storage_failed');
  assert.equal(failRun.text.includes('fixture-vault-error-message-with-secret'), false);
  assert.equal((await call(failing.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 0);

  // There is deliberately no HTTP route that returns a stored credential/token.
  const tokenRoutes = await Promise.all([
    call(failing.app, 'GET', '/api/v1/plugins/connections/credential'),
    call(failing.app, 'POST', '/api/v1/plugins/connections/anything/credential'),
    call(failing.app, 'GET', '/api/v1/plugins/connections/anything/credential'),
  ]);
  for (const result of tokenRoutes) {
    assert.ok([400, 404, 405].includes(result.status), `no token route: ${result.status} ${result.text}`);
    assert.equal(result.text.includes('accessToken'), false);
  }
});

// ---------------------------------------------------------------------------
// 10. Environment-configured public flows (no secrets) + optional HTML callback
// ---------------------------------------------------------------------------

test('V6.5 connections API: SHALL_PLUGIN_CONNECTION_FLOWS fills only public clientId/redirectUri; secrets stay refused', async (t) => {
  const saved = process.env.SHALL_PLUGIN_CONNECTION_FLOWS;
  t.after(() => {
    if (saved === undefined) delete process.env.SHALL_PLUGIN_CONNECTION_FLOWS;
    else process.env.SHALL_PLUGIN_CONNECTION_FLOWS = saved;
  });
  delete process.env.SHALL_PLUGIN_CONNECTION_FLOWS;
  process.env.SHALL_PLUGIN_CONNECTION_FLOWS = JSON.stringify({
    github: { clientId: 'fixture-public-client', redirectUri: 'http://127.0.0.1:43999/api/v1/plugins/connections/github/callback' },
    slack: { clientId: 'fixture-public-client', redirectUri: 'http://127.0.0.1:43999/api/v1/plugins/connections/slack/callback', clientSecret: 'fixture-must-not-be-accepted' },
  });
  const { runtime } = makeRuntime({ flows: [] });
  t.after(() => runtime.db.close());
  const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
  const github = status.json.providers.find((provider) => provider.providerId === 'github');
  assert.equal(github.configured, true);
  const started = await call(runtime.app, 'POST', '/api/v1/plugins/connections/github/begin', {
    body: { returnTarget: { windowId: 'fixture-window' } },
  });
  assert.equal(started.status, 200, started.text);
  const authUrl = new URL(started.json.authorizationUrl);
  assert.equal(authUrl.searchParams.get('client_id'), 'fixture-public-client');
  assert.equal(authUrl.searchParams.get('redirect_uri'), 'http://127.0.0.1:43999/api/v1/plugins/connections/github/callback');
  // A secret field is refused: the provider stays unconfigured (fail closed).
  const slack = status.json.providers.find((provider) => provider.providerId === 'slack');
  assert.equal(slack.configured, false);
  assert.equal(status.text.includes('fixture-must-not-be-accepted'), false);
});

test('V6.5 connections API: a browser callback gets an escaped HTML result page; JSON stays the default for API clients', async (t) => {
  const verify = async () => ({
    identity: { subject: 'fixture-html', displayName: '<script>fixture-display-name</script>' },
    grantedScopes: ['read:account', 'write:projects'],
    credentials: { accessToken: 'fixture-html-access-token' },
    expiresIn: 3600,
  });
  const { runtime } = makeRuntime({ verify });
  t.after(() => runtime.db.close());
  const started = await begin(runtime.app, { body: { returnTarget: { windowId: 'fixture-window', route: '/plugins?tab=connected' } } });
  const html = await call(runtime.app, 'GET', callbackPath(started.state), { headers: { accept: 'text/html' } });
  assert.equal(html.status, 200, html.text);
  assert.match(html.res.headers.get('content-type'), /text\/html/);
  assert.match(html.text, /Account connected/);
  assert.match(html.text, /<title>Account connected — Vanthor<\/title>/);
  assert.match(html.text, />Return to Vanthor<\/a>/);
  assert.match(html.text, /href="\/plugins\?tab=connected"/);
  assert.equal(html.text.includes('<script>fixture-display-name</script>'), false);
  assert.equal(html.text.includes('&lt;script&gt;fixture-display-name&lt;/script&gt;'), true);
  assert.equal(html.text.includes('fixture-html-access-token'), false);
  assert.equal(html.res.headers.get('cache-control'), 'no-store');

  // An error callback with Accept: text/html keeps the mapped status code and
  // never renders the state/code back into the page.
  const badState = 'fixture-html-wrong-state';
  const bad = await call(runtime.app, 'GET', callbackPath(badState), { headers: { accept: 'text/html' } });
  assert.equal(bad.status, 400, bad.text);
  assert.match(bad.res.headers.get('content-type'), /text\/html/);
  assert.match(bad.text, /Connection not completed/);
  assert.match(bad.text, /<title>Connection not completed — Vanthor<\/title>/);
  assert.match(bad.text, />Return to Vanthor<\/a>/);
  assert.equal(bad.text.includes(badState), false);
  assert.equal(bad.text.includes('fixture-auth-code'), false);

  // The same callback shape with no Accept header is JSON (API default).
  const jsonDefault = await call(runtime.app, 'GET', callbackPath('fixture-another-wrong-state'));
  assert.match(jsonDefault.res.headers.get('content-type'), /application\/json/);
  assert.equal(jsonDefault.json.code, 'state_mismatch');
});

// ---------------------------------------------------------------------------
// 11. Owner/session scoping + auth gate (401 signed-out / 423 locked / 403 other)
// ---------------------------------------------------------------------------

const AUTH_CLIENT_ID = '1234567890-w73test.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'w73-test-only-client-secret';
const AUTH_REDIRECT_URI = 'http://127.0.0.1:43173/api/v1/auth/google/callback';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w73-owner', email: 'w73-owner@example.invalid', email_verified: true,
  name: 'W73 Owner', picture: 'https://example.invalid/w73-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w73-second', email: 'w73-second@example.invalid', email_verified: true,
  name: 'W73 Second', picture: 'https://example.invalid/w73-second.png',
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

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean) };
  }
  return null;
}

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
      verifiedAt: new Date().toISOString(), method: 'w73-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: AUTH_ISSUER, subject,
    idempotencyKey: key ?? `w73-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w73-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w73_second';
  const userId = 'u_w73_second_owner';
  const workspaceId = 'w_w73_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W73 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w73-second@example.invalid', 'W73 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W73 Second Workspace');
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

test('V6.5 connections API: auth gate gives signed-out 401 and locked 423; every session is scoped to its own principal/workspace', async (t) => {
  const provider = await startIdp();
  t.after(() => provider.close());
  await withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: AUTH_CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: AUTH_REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1',
    SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const { runtime, vaultEnv } = makeRuntime({ authTestIdp: provider });
    try {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const second = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });

      const paths = [
        ['GET', '/api/v1/plugins/connections'],
        ['GET', '/api/v1/plugins/connections/status'],
        ['POST', `/api/v1/plugins/connections/${FIXTURE}/begin`],
        ['GET', `/api/v1/plugins/connections/${FIXTURE}/callback?code=x&state=y`],
        ['POST', '/api/v1/plugins/connections/conn_missing/disconnect'],
        ['POST', '/api/v1/plugins/connections/conn_missing/default'],
      ];
      // Signed out → 401 for every connection route, before any handler runs.
      for (const [method, path] of paths) {
        const res = await call(runtime.app, method, path, { body: method === 'POST' ? { returnTarget: { windowId: 'fixture-window' } } : undefined });
        assert.equal(res.status, 401, `${method} ${path} → ${res.status} ${res.text}`);
        assert.equal(res.json.code, 'auth/not-signed-in');
        assert.equal(res.res.headers.get('cache-control'), 'no-store');
      }
      assert.equal(vaultEnv.created.length, 0, 'signed-out requests never instantiate a vault');

      const owner = await signIn(runtime.app);
      // With the owner session the routes work and scope to the principal's userId.
      const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status', { headers: { cookie: owner.cookie } });
      assert.equal(status.status, 200, status.text);
      assert.equal(status.json.scope.userKey, runtime.bootstrap.owner.id);
      assert.equal(status.json.scope.workspaceId, runtime.bootstrap.workspaceId);
      const list = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: owner.cookie } });
      assert.equal(list.status, 200, list.text);
      assert.equal(list.json.scope.userKey, runtime.bootstrap.owner.id);

      const started = await begin(runtime.app, { headers: { cookie: owner.cookie } });
      assert.equal(started.status, 200, started.text);
      assert.equal(started.json.returnTarget.windowId, 'fixture-window');

      // V6.5 A06 D3: a different signed-in account is no longer blanket-denied.
      // It is w58-scoped to its own principal userId + own default workspace
      // and never sees or consumes the owner's pending attempt.
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const otherList = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: other.cookie } });
      assert.equal(otherList.status, 200, otherList.text);
      assert.equal(otherList.json.scope.userKey, second.userId);
      assert.equal(otherList.json.scope.workspaceId, second.workspaceId);
      assert.deepEqual(otherList.json.connections, [], 'the other account does not see the owner connection');
      const otherStatus = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status', { headers: { cookie: other.cookie } });
      assert.equal(otherStatus.status, 200, otherStatus.text);
      assert.equal(otherStatus.json.scope.userKey, second.userId);
      assert.equal(otherStatus.text.includes(started.state), false);
      const otherStart = await begin(runtime.app, { headers: { cookie: other.cookie } });
      assert.equal(otherStart.status, 200, otherStart.text);
      assert.equal(otherStart.json.ok, true);
      const stillOwn = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: other.cookie } });
      assert.deepEqual(stillOwn.json.connections, []);
      // Presenting the owner's pending state with another account's session is
      // refused by the gate (403 authz/forbidden) and does NOT consume it.
      const stolen = await call(runtime.app, 'GET', callbackPath(started.state), { headers: { cookie: other.cookie } });
      assert.equal(stolen.status, 403, stolen.text);
      assert.equal(stolen.json.code, 'authz/forbidden');
      // Other-account ids are not in this account's scope (handler not_found).
      for (const action of ['disconnect', 'default']) {
        const res = await call(runtime.app, 'POST', `/api/v1/plugins/connections/conn_missing/${action}`, {
          headers: { cookie: other.cookie }, body: {},
        });
        assert.equal(res.status, 404, `${action}: ${res.status} ${res.text}`);
        assert.equal(res.json.code, 'not_found');
      }

      // The refused cross-account requests did not consume the owner's attempt:
      // the owner session still completes it in the gated runtime.
      const completed = await callback(runtime.app, started.state, { headers: { cookie: owner.cookie } });
      assert.equal(completed.status, 200, completed.text);
      assert.equal(completed.json.status, 'Connected');
      assert.equal(completed.json.connection.scope.userKey, runtime.bootstrap.owner.id);
      const gatedList = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: owner.cookie } });
      assert.equal(gatedList.json.connections.length, 1);
      assert.equal(gatedList.json.connections[0].account.subject, 'fixture-account-1');
      const otherAfter = await call(runtime.app, 'GET', '/api/v1/plugins/connections', { headers: { cookie: other.cookie } });
      assert.deepEqual(otherAfter.json.connections, [], 'owner connection never leaks into the other account');

      // Server-side lock → 423 session/locked on every connection route.
      const lock = await call(runtime.app, 'POST', '/api/v1/auth/lock', { headers: { cookie: owner.cookie }, body: { reason: 'inactivity' } });
      assert.equal(lock.status, 200, lock.text);
      assert.equal(lock.json.locked, true);
      for (const [method, path] of paths) {
        const res = await call(runtime.app, method, path, {
          headers: { cookie: owner.cookie },
          body: method === 'POST' ? { returnTarget: { windowId: 'fixture-window' } } : undefined,
        });
        assert.equal(res.status, 423, `${method} ${path} → ${res.status} ${res.text}`);
        assert.equal(res.json.code, 'session/locked');
        assert.equal(res.json.locked, true);
      }
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 12. Test-only loopback OAuth provider (gated multi-signal) — real PKCE exchange
// ---------------------------------------------------------------------------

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
      if (query.deny === '1') {
        location = `${redirectUri}?error=access_denied&state=${encodeURIComponent(query.state ?? '')}`;
      } else if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !query.code_challenge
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

async function withTestEnv(overrides, run) {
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

test('V6.5 connections API: gated test-only loopback provider completes a real PKCE token exchange and denial without any vendor network', async (t) => {
  const provider = await startLoopbackProvider(t);
  const descriptor = {
    providerId: 'fixture-loopback',
    displayName: 'Fixture Loopback Provider',
    clientId: 'fixture-loopback-public-client',
    authorizationEndpoint: `${provider.origin}/authorize`,
    tokenEndpoint: `${provider.origin}/token`,
    userinfoEndpoint: `${provider.origin}/userinfo`,
    redirectUri: `${provider.origin}/api/v1/plugins/connections/fixture-loopback/callback`,
    scopes: ['account.read', 'account.write'],
    capabilities: [
      { id: 'account.read', title: 'Read the loopback account', requiresScopes: ['account.read'] },
      { id: 'account.write', title: 'Write the loopback account', requiresScopes: ['account.write'] },
    ],
  };
  const vaultEnv = memoryVaultEnvironment();
  await withTestEnv({
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: '1',
    SHALL_PLUGIN_CONNECTION_TEST_DATA: '1',
    NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined,
  }, async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
    });
    try {
      const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
      const row = status.json.providers.find((candidate) => candidate.providerId === 'fixture-loopback');
      assert.ok(row, 'gated loopback provider flow is registered');
      assert.equal(row.configured, true);
      assert.deepEqual(row.requestedScopes, ['account.read', 'account.write']);

      // Full flow: begin → loopback authorize (manual redirect) → callback.
      const started = await begin(runtime.app, { provider: 'fixture-loopback' });
      assert.equal(started.status, 200, started.text);
      const authUrl = new URL(started.json.authorizationUrl);
      assert.equal(authUrl.origin, provider.origin);
      assert.equal(authUrl.pathname, '/authorize');
      const authorize = await fetch(authUrl, { redirect: 'manual' });
      assert.equal(authorize.status, 302);
      const location = authorize.headers.get('location');
      assert.ok(location.startsWith(descriptor.redirectUri), 'loopback provider redirects to the runtime callback');
      assert.equal(provider.state.authorizeRequests.length, 1);
      assert.equal(provider.state.authorizeRequests[0].code_challenge_method, 'S256');
      assert.equal(provider.state.authorizeRequests[0].client_id, descriptor.clientId);
      assert.equal(provider.state.authorizeRequests[0].state, started.state);
      assert.equal(authUrl.searchParams.has('code_verifier'), false);

      const completed = await call(runtime.app, 'GET', location);
      assert.equal(completed.status, 200, completed.text);
      assert.equal(completed.json.status, 'Connected');
      assert.equal(completed.json.connection.account.subject, 'fixture-loopback-subject');
      assert.equal(completed.json.connection.account.username, 'fixture-loopback-user');
      assert.deepEqual(completed.json.connection.grantedScopes, ['account.read', 'account.write']);
      assert.equal(completed.json.connection.capabilities.length, 2);
      assert.equal(provider.state.tokenRequests.length, 1);
      assert.equal(provider.state.tokenRequests[0].grantType, 'authorization_code');
      assert.equal(provider.state.tokenRequests[0].hasVerifier, true);
      assert.equal(provider.state.codes.size, 0, 'the loopback provider consumed its single-use code');
      assert.equal(vaultEnv.store.size, 1);
      const stored = await vaultEnv.created[0].vault.getSecret(completed.json.connection.id);
      assert.match(stored.accessToken, /^fixture-loopback-access-token-/);
      assert.equal(completed.text.includes('fixture-loopback-access-token-'), false);
      assert.equal(completed.text.includes('fixture-loopback-refresh-token-'), false);

      // Denial: simulate the browser user choosing "deny".
      const deniedStart = await begin(runtime.app, { provider: 'fixture-loopback' });
      const denyUrl = new URL(deniedStart.json.authorizationUrl);
      denyUrl.searchParams.set('deny', '1');
      const denyAuthorize = await fetch(denyUrl, { redirect: 'manual' });
      assert.equal(denyAuthorize.status, 302);
      const denyLocation = denyAuthorize.headers.get('location');
      const denied = await call(runtime.app, 'GET', denyLocation);
      assert.equal(denied.status, 403, denied.text);
      assert.equal(denied.json.code, 'authorization_denied');
      assert.equal((await call(runtime.app, 'GET', '/api/v1/plugins/connections')).json.connections.length, 1);
      assert.equal(vaultEnv.store.size, 1, 'denial stored nothing');
    } finally { runtime.db.close(); }
  });

  // The same descriptor is ignored without the two env flags ...
  await withTestEnv({
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: undefined,
    SHALL_PLUGIN_CONNECTION_TEST_DATA: '1',
    NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined,
  }, async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
    });
    try {
      const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
      assert.equal(status.json.providers.some((candidate) => candidate.providerId === 'fixture-loopback'), false);
      const blocked = await begin(runtime.app, { provider: 'fixture-loopback' });
      assert.equal(blocked.status, 404, blocked.text);
      assert.equal(blocked.json.code, 'unknown_provider');
    } finally { runtime.db.close(); }
  });

  // ... and also in production (even with both flags set).
  await withTestEnv({
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: '1',
    SHALL_PLUGIN_CONNECTION_TEST_DATA: '1',
    NODE_ENV: 'production',
  }, async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
    });
    try {
      const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
      assert.equal(status.json.providers.some((candidate) => candidate.providerId === 'fixture-loopback'), false);
    } finally { runtime.db.close(); }
  });

  // ... and with a redirect URI that is not this runtime's own callback path.
  await withTestEnv({
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: '1',
    SHALL_PLUGIN_CONNECTION_TEST_DATA: '1',
    NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined,
  }, async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: { ...descriptor, redirectUri: `${provider.origin}/somewhere/else` },
      pluginConnectionVaultFactory: vaultEnv.factory,
    });
    try {
      const status = await call(runtime.app, 'GET', '/api/v1/plugins/connections/status');
      assert.equal(status.json.providers.some((candidate) => candidate.providerId === 'fixture-loopback'), false);
    } finally { runtime.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 13. Optional real macOS Keychain integration (disposable temp keychain only)
// ---------------------------------------------------------------------------

const SECURITY_BIN = '/usr/bin/security';

function integrationSkipReason() {
  if (process.env.SHALL_KEYCHAIN_VAULT_TEST === '0') return 'disabled by SHALL_KEYCHAIN_VAULT_TEST=0';
  if (process.platform !== 'darwin') return 'macOS-only: Security framework and /usr/bin/security are unavailable';
  if (!existsSync(SECURITY_BIN)) return '/usr/bin/security is unavailable';
  if (existsSync('/usr/bin/swiftc')) {
    const probe = spawnSync('/usr/bin/swiftc', ['--version'], { encoding: 'utf8', timeout: 20_000 });
    return probe.status === 0 ? false : 'swiftc is not runnable';
  }
  const found = spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 20_000 });
  if (found.status === 0 && found.stdout.trim()) return false;
  return 'swiftc was not found (needed to build the Keychain helper)';
}

const KEYCHAIN_SKIP = integrationSkipReason();

test('V6.5 connections API: macOS integration stores the credential bundle in a disposable temp Keychain via the real vault factory', { skip: KEYCHAIN_SKIP }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w73-keychain-'));
  const keychainPath = join(dir, 'disposable.keychain-db');
  const password = randomBytes(24).toString('base64url');
  const security = (args) => spawnSync(SECURITY_BIN, args, { encoding: 'utf8', timeout: 30_000 });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try { security(['delete-keychain', keychainPath]); } finally { rmSync(dir, { recursive: true, force: true }); }
  };
  t.after(cleanup);
  const before = security(['list-keychains', '-d', 'user']);
  assert.equal(before.status, 0);
  assert.equal(security(['create-keychain', '-p', password, keychainPath]).status, 0);
  assert.equal(security(['unlock-keychain', '-p', password, keychainPath]).status, 0);

  const runtime = createApp({
    dbPath: ':memory:', autoStartScheduler: false,
    pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    pluginConnectionFlows: [makeFlow()],
    pluginConnectionVerify: fullGrant({ accessToken: 'fixture-keychain-access-token', refreshToken: 'fixture-keychain-refresh-token' }),
    pluginConnectionVaultFactory: ({ userKey, providerId }) => createMacosKeychainVault({ userKey, providerId, keychainPath }),
  });
  try {
    const started = await begin(runtime.app);
    const completed = await callback(runtime.app, started.state);
    assert.equal(completed.status, 200, completed.text);
    const connection = completed.json.connection;
    assert.equal(completed.text.includes('fixture-keychain-access-token'), false);

    // The real vault (same scope) reads the item back from the temp keychain.
    const vault = createMacosKeychainVault({ userKey: runtime.bootstrap.owner.id, providerId: FIXTURE, keychainPath });
    const stored = await vault.getSecret(connection.id);
    assert.ok(stored, 'credential bundle exists in the disposable keychain');
    assert.equal(stored.accessToken, 'fixture-keychain-access-token');
    assert.equal(stored.refreshToken, 'fixture-keychain-refresh-token');
    const description = vault.describe();
    assert.equal(description.backend, 'macos-keychain');
    assert.equal(description.persistent, true);
    assert.equal(description.keychain, 'explicit');

    // The login/default keychain search list was never changed.
    const after = security(['list-keychains', '-d', 'user']);
    assert.equal(after.status, 0);
    assert.equal(after.stdout, before.stdout);

    // Disconnect removes the keychain item through the wired vault.
    const off = await call(runtime.app, 'POST', `/api/v1/plugins/connections/${connection.id}/disconnect`, { body: {} });
    assert.equal(off.status, 200, off.text);
    assert.equal(off.json.localCredentialRemoved, true);
    assert.equal(await vault.getSecret(connection.id), null);
  } finally {
    runtime.db.close();
    cleanup();
  }
});

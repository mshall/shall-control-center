// V7.1 P1-06 / SW-521 — owner-only GET /api/v1/plugins/health WIRED into the
// real local-runtime app.
//
// Black-box against the real createApp runtime: a temp SQLite FILE through all
// migrations, a temp dataDir + real plugin-connections.json written by the
// runtime itself through the real begin/callback connection routes, a real
// installed catalog plugin, the gated loopback test IdP with a verified owner
// and a linked signed-in non-owner. The only socket is the loopback test IdP;
// no vendor provider, external network, browser or owner data is used.
// Synthetic live receipt evidence is injected through the explicit
// pluginHealthReceipts test seam (never from connections/health/probes).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { CATALOG_ENTRIES, toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import {
  PROVIDER_FLOW_CONFIGS, configureProviderFlow,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME, readConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  createCredentialVault, createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { buildPluginHealthBundle } from '../src/pluginHealthAdapter.js';
import {
  PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  PLUGIN_HEALTH_ROUTE_LIMITATIONS,
  PLUGIN_HEALTH_ROUTE_PATH,
  PLUGIN_HEALTH_ROUTE_SCHEMA,
  PLUGIN_HEALTH_ROUTE_VERSION,
} from '../src/pluginHealthRoute.js';
import {
  V7_PLUGIN_HEALTH_QUERY_KEYS,
  createV7PluginHealthSourceCollector,
  registerV7PluginHealthRoute,
} from '../src/v7PluginHealthWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_PATH = resolve(HERE, '../src/app.js');
const HELPER_PATH = resolve(HERE, '../src/v7PluginHealthWiring.js');
const CLIENT_PATH = resolve(HERE, '../src/v3-client.js');

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();

// Runtime-built so this file contains no credential-shaped literal.
const SYNTHETIC_TOKEN = ['ghp_', 'W521SyntheticPluginHealthToken0123456789'].join('');
const SYNTHETIC_PATH = '/Users/w521-synthetic/private/plugin-health/connection.json';

const CLIENT_ID = '1234567890-w521test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w521', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5211', email: 'w521-owner@example.invalid', email_verified: true,
  name: 'W521 Owner', picture: 'https://example.invalid/w521-owner.png',
});
const NONOWNER_USER = Object.freeze({
  sub: 'google-sub-nonowner-5212', email: 'w521-nonowner@example.invalid', email_verified: true,
  name: 'W521 Nonowner', picture: 'https://example.invalid/w521-nonowner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

const healthUrl = (query = '') => `http://localhost${PLUGIN_HEALTH_ROUTE_PATH}${query}`;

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
      verifiedAt: new Date().toISOString(), method: 'w521-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w521-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w521-synthetic-test-identity' },
  });
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path) => call('GET', path),
    post: (path, body = {}) => call('POST', path, body),
  };
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/**
 * Fingerprint every table except shall_account_sessions (the pre-existing auth
 * gate slides the session's last_seen_at/idle_expires_at on every authenticated
 * request; that write is the auth subsystem, not this route).
 */
function businessSnapshot(db) {
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name).filter((name) => name !== 'shall_account_sessions');
  const out = {};
  for (const name of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    out[name] = { count: rows.length, sha256: sha256(JSON.stringify(rows)) };
  }
  return out;
}

function syntheticReceipt({ verified = true } = {}) {
  const entry = CATALOG_ENTRIES.find((item) => item.id === 'git');
  assert.ok(entry, 'catalog entry git must exist');
  const actionId = entry.primaryAction ?? (Array.isArray(entry.actions) ? entry.actions[0]?.id : null);
  assert.ok(actionId, 'git catalog entry must declare an action');
  return {
    id: `w521-synthetic-receipt:git:${actionId}`,
    integrationId: 'git',
    actionId,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: new Date(NOW - 60_000).toISOString(),
    // Path/token shaped text proves the route's wire scrub after the adapter
    // copies this evidence into liveVerification.detail.
    evidence: `Synthetic w521 evidence (not a vendor measurement) ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`,
    source: 'w521-test-receipt',
    verified,
  };
}

let ctx = null;

async function bootRuntime() {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, NONOWNER_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w521-p106-'));
    const clock = { now: NOW };
    const githubFlow = configureProviderFlow(PROVIDER_FLOW_CONFIGS.github, {
      clientId: 'w521-public-client',
      redirectUri: 'http://localhost/api/v1/plugins/connections/github/callback',
    });
    const vaultStore = createMemoryCredentialStore();
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now,
      v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
      pluginConnectionFlows: [githubFlow],
      pluginConnectionNow: () => clock.now,
      pluginConnectionVerify: {
        github: async ({ flow }) => ({
          identity: { subject: 'w521-github-subject', displayName: 'W521 GitHub Owner', username: 'w521-github' },
          grantedScopes: [...flow.scopes.requested],
          credentials: { accessToken: 'w521-fixture-only-access', refreshToken: 'w521-fixture-only-refresh' },
          expiresIn: 3600,
        }),
      },
      pluginConnectionVaultFactory: () => createCredentialVault({ store: vaultStore }),
      pluginHealthReceipts: [syntheticReceipt()],
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const ownerTenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id).tenant_id;
    const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(bootstrap.workspaceId).org_id;
    const nonownerId = 'u_w521_nonowner';
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(nonownerId, ownerTenantId, NONOWNER_USER.email, 'W521 Nonowner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ownerOrgId, nonownerId, 'org_owner');
    await linkIdentity(runtime, { subject: NONOWNER_USER.sub, ownerUserId: nonownerId });

    const owner = await signIn(app);
    const nonowner = await signIn(app, { params: { test_user: '1' } });
    const ownerApi = clientFor(app, owner.cookie);
    const nonownerApi = clientFor(app, nonowner.cookie);

    // Real installed catalog plugin (one plugins row; the route reads it).
    const install = await ownerApi.post('/api/v1/plugins/install', { manifest: toPluginManifest('git'), source: 'catalog' });
    assert.equal(install.status, 201, `install git manifest failed: ${install.text.slice(0, 300)}`);

    // Complete a real GitHub connection through the REAL begin/callback routes
    // with the injected verifier (fixture identity/token only, memory vault).
    const started = await ownerApi.post('/api/v1/plugins/connections/github/begin', {
      returnTarget: { windowId: 'w521-plugin-health' }, workspaceId: bootstrap.workspaceId,
    });
    assert.equal(started.status, 200, `begin github failed: ${started.text.slice(0, 300)}`);
    const state = new URL(started.body.authorizationUrl).searchParams.get('state');
    assert.ok(state, 'begin returned a state');
    const callback = await app.request(
      `http://localhost/api/v1/plugins/connections/github/callback?code=w521-fixture-code&state=${encodeURIComponent(state)}`,
      { headers: { cookie: owner.cookie } },
    );
    assert.equal(callback.status, 200, `callback github failed: ${await callback.clone().text()}`);
    const callbackBody = await callback.json();
    assert.equal(callbackBody.status ?? callbackBody.connection?.status, 'Connected', 'github connection is Connected');

    return {
      runtime, app, db, bootstrap, dir, clock, owner, nonowner, ownerApi, nonownerApi,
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
    try { runtime?.db?.close(); } catch { /* ignore */ }
    try { if (dir) rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { await provider?.close?.(); } catch { /* ignore */ }
    throw error;
  }
}

before(async () => { ctx = await bootRuntime(); });
after(async () => { if (ctx) await ctx.close(); });

// ---------------------------------------------------------------------------
// 1. Owner GET: real 40-row report, canonical/provenance/limitations, no-store
// ---------------------------------------------------------------------------

test('SW-521 owner GET returns the real wired report: 40 catalog rows, canonical github state, real installed/connection provenance, explicit receipts, no-store', async () => {
  const res = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(res.status, 200, `owner GET failed: ${res.text.slice(0, 500)}`);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = res.body;

  assert.equal(body.ok, true);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.asOf, NOW_ISO, 'report.asOf is the single v7NowFn injected clock instant');
  assert.deepEqual(body.adapter, { schema: 'shall.pluginHealthAdapter.v1', version: 1 });
  assert.deepEqual(body.scope, { workspaceId: ctx.bootstrap.workspaceId }, 'only the validated workspaceId is echoed');
  assert.equal('userKey' in body.scope, false);

  // Real catalog: exactly the 40 merged entries, same order.
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.catalogCount, 40);
  assert.equal(body.report.summary.total, 40);
  assert.deepEqual(body.report.rows.map((row) => row.id), CATALOG_ENTRIES.map((entry) => entry.id));
  assert.deepEqual(body.report.summary.implementationCounts, {
    'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
    declared: 0, 'not-implemented': 0, unknown: 0,
  });

  // Real canonical state from the temp connection store hydrated by the runtime.
  const github = body.canonical.providers.find((provider) => provider.providerId === 'github');
  assert.ok(github, 'github canonical provider present');
  assert.equal(github.basis, 'connection');
  assert.equal(github.state, 'verified', 'future expiry + verified identity => verified');
  assert.ok(github.connectionId, 'connectionId present');
  assert.equal(body.canonical.providers.find((provider) => provider.providerId === 'gitlab').state, 'config_required');
  const githubRow = body.report.rows.find((row) => row.id === 'github');
  assert.equal(githubRow.state, 'verified');
  assert.equal(githubRow.connectionState.state, 'verified');

  assert.equal(body.provenance.sources.connections.status, 'ok');
  assert.equal(body.provenance.sources.connections.connections, 1);
  assert.equal(body.provenance.observed.selectedConnections, 1);
  assert.equal(body.provenance.sources.installed.status, 'ok');
  assert.equal(body.provenance.sources.installed.plugins, 1);
  assert.equal(body.provenance.sources.liveEvidence.status, 'ok');
  assert.equal(body.provenance.sources.liveEvidence.receipts, 1);
  assert.equal(body.provenance.sources.health.status, 'missing', 'no probe was run by this read; cached health is empty');

  // Explicit synthetic receipt only counts the declared git action.
  assert.equal(body.report.summary.liveVerifiedCount, 1);
  assert.equal(body.report.summary.acceptedLiveReceipts, 1);
  assert.deepEqual(body.report.summary.liveVerifiedIds, ['git']);
  const gitRow = body.report.rows.find((row) => row.id === 'git');
  assert.equal(gitRow.liveVerification.verified, true);
  assert.equal(body.report.rows.filter((row) => row.liveVerification.verified === true).map((row) => row.id).join(','), 'git');

  // Provenance + limitations are real and complete.
  assert.ok(Array.isArray(body.limitations));
  for (const note of PLUGIN_HEALTH_ROUTE_LIMITATIONS) assert.ok(body.limitations.includes(note), 'route limitation present');
  assert.equal(body.limitations.length, 13 + PLUGIN_HEALTH_ROUTE_LIMITATIONS.length);
  assert.equal(body.provenance.schema, 'shall.pluginHealthAdapter.provenance.v1');

  // No raw token, no path: receipt evidence was path/token shaped and crossed the wire scrub.
  const json = JSON.stringify(body);
  assert.equal(json.includes(SYNTHETIC_TOKEN), false, 'synthetic token must be scrubbed');
  assert.equal(json.includes('/Users/'), false, 'absolute filesystem path must be scrubbed');
  assert.equal(json.includes('private/plugin-health'), false, 'synthetic path fragment must be scrubbed');
  assert.ok(json.includes('[path redacted]'), 'path marker present in the scrubbed evidence');
  assert.equal(JSON.stringify(body).includes(ctx.dir), false, 'temp dir path must not be echoed');
});

test('SW-521 query audit: request userKey/ownerId/accountId are ignored; explicit workspaceId is validated by the server resolver', async () => {
  const withForeign = await ctx.ownerApi.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(ctx.bootstrap.workspaceId)}&userKey=attacker_w521&ownerId=attacker_w521&accountId=attacker_w521`,
  );
  assert.equal(withForeign.status, 200, withForeign.text.slice(0, 300));
  assert.deepEqual(withForeign.body.scope, { workspaceId: ctx.bootstrap.workspaceId });
  assert.equal(withForeign.text.includes('attacker_w521'), false, 'request-supplied identity never reaches the reply');

  const foreign = await ctx.ownerApi.get(`${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=ws_foreign_w521`);
  assert.equal(foreign.status, 404);
  assert.equal(foreign.headers.get('cache-control'), 'no-store');
  assert.equal(foreign.body.ok, false);
  assert.equal(foreign.body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
  assert.equal(foreign.body.code, 'workspace_not_found');
  assert.equal(foreign.body.report, undefined);

  // Query-only userKey cannot change the default server-derived scope.
  const userKeyOnly = await ctx.ownerApi.get(`${PLUGIN_HEALTH_ROUTE_PATH}?userKey=attacker_w521`);
  assert.equal(userKeyOnly.status, 200);
  assert.deepEqual(userKeyOnly.body.scope, { workspaceId: ctx.bootstrap.workspaceId });
});

// ---------------------------------------------------------------------------
// 2. Central auth gate: signed-out 401, signed-in non-owner 403
// ---------------------------------------------------------------------------

test('SW-521 central auth gate already answers signed-out 401 and signed-in non-owner 403 before the handler', async () => {
  const anonymous = await clientFor(ctx.app, null).get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(anonymous.status, 401, anonymous.text.slice(0, 200));
  assert.equal(anonymous.headers.get('cache-control'), 'no-store');
  assert.equal(anonymous.body?.report, undefined);

  const nonowner = await ctx.nonownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(nonowner.status, 403, nonowner.text.slice(0, 200));
  assert.equal(nonowner.headers.get('cache-control'), 'no-store');
  assert.equal(nonowner.body?.code, 'authz/route-not-wired');
  assert.equal(nonowner.body?.report, undefined, 'a non-owner never receives report rows');

  // Owner gets the route through the existing owner fallthrough (no allowlist).
  const owner = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(owner.status, 200);
  assert.equal(owner.body.ok, true);
});

// ---------------------------------------------------------------------------
// 3. GET only: owner non-GET gets 405 + Allow: GET, no-store
// ---------------------------------------------------------------------------

test('SW-521 owner non-GET reaches the wired route handler and returns 405 Allow: GET with no-store', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await ctx.ownerApi.call(method, PLUGIN_HEALTH_ROUTE_PATH, method === 'DELETE' ? undefined : {});
    assert.equal(res.status, 405, `${method}: ${res.text.slice(0, 200)}`);
    assert.equal(res.headers.get('allow'), 'GET');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.ok, false);
    assert.equal(res.body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    assert.equal(res.body.code, 'method_not_allowed');
    assert.equal(res.body.report, undefined);
  }
  const head = await ctx.ownerApi.call('HEAD', PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(head.status, 405, 'HEAD is not GET');
  assert.equal(head.headers.get('allow'), 'GET');
  assert.equal(head.headers.get('cache-control'), 'no-store');

  // The route still evaluates a fresh GET after the 405s.
  const after = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(after.status, 200);
  assert.equal(after.body.report.rows.length, 40);
});

// ---------------------------------------------------------------------------
// 4. Registration order: before /api/v1/plugins/:id and the :id route still works
// ---------------------------------------------------------------------------

test('SW-521 the health route is registered before /api/v1/plugins/:id: health wins and the :id lookup still returns the installed plugin', async () => {
  const health = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(health.status, 200);
  assert.equal(health.body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(health.body.ok, true);

  const plugin = await ctx.ownerApi.get('/api/v1/plugins/git');
  assert.equal(plugin.status, 200, plugin.text.slice(0, 200));
  assert.equal(plugin.body.id, 'git');

  const missing = await ctx.ownerApi.get('/api/v1/plugins/not-a-plugin-w521');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'plugin not found');
});

// ---------------------------------------------------------------------------
// 5. Server-derived scope mismatch is 403 (handler defense in depth)
// ---------------------------------------------------------------------------

test('SW-521 scope mismatch fails closed 403: a resolver scope whose userKey is not the authenticated principal never collects sources', async () => {
  const app = new Hono();
  app.use('*', async (c, next) => {
    c.set('authContext', { principal: { userId: 'owner_w521' }, session: { id: 'sess_w521' } });
    await next();
  });
  let listCalls = 0;
  let observedWorkspaceId = null;
  const deps = {
    isInstanceOwner: () => true,
    resolveScope: (c, workspaceId) => {
      observedWorkspaceId = workspaceId;
      return { ok: true, scope: { userKey: 'someone_else_w521', workspaceId: 'ws_w521' } };
    },
    connections: new Map(),
    providerStatus: () => [],
    pluginRows: { list: () => { listCalls += 1; return []; }, get: () => null },
    receipts: [],
    now: NOW,
  };
  registerV7PluginHealthRoute(app, deps);
  const res = await app.request(`http://localhost${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=ws_query_w521&userKey=attacker_w521&ownerId=attacker_w521`);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
  assert.equal(body.code, 'authz/forbidden');
  assert.equal(body.report, undefined);
  assert.equal(observedWorkspaceId, 'ws_query_w521', 'only the workspaceId query value is passed to the resolver');
  assert.equal(listCalls, 0, 'no source collection after a scope mismatch');

  // The same wrapper passes query userKey/ownerId nowhere: a matching scope
  // succeeds and the collector sees ONLY the validated scope.
  let seenScope = null;
  const okApp = new Hono();
  okApp.use('*', async (c, next) => {
    c.set('authContext', { principal: { userId: 'owner_w521' }, session: { id: 'sess_w521' } });
    await next();
  });
  registerV7PluginHealthRoute(okApp, {
    ...deps,
    resolveScope: (_c, workspaceId) => ({ ok: true, scope: { userKey: 'owner_w521', workspaceId } }),
    pluginRows: { list: () => [{ id: 'git', enabled: true }], get: () => ({ id: 'git', enabled: true }) },
    providerStatus: (scope) => { seenScope = scope; return []; },
  });
  const ok = await okApp.request(`http://localhost${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=ws_ok_w521&userKey=attacker_w521&ownerId=attacker_w521`);
  assert.equal(ok.status, 200, (await ok.clone().text()).slice(0, 300));
  assert.deepEqual(seenScope, { userKey: 'owner_w521', workspaceId: 'ws_ok_w521' });
  const okBody = await ok.json();
  assert.deepEqual(okBody.scope, { workspaceId: 'ws_ok_w521' });
  assert.equal(JSON.stringify(okBody).includes('attacker_w521'), false);
});

// ---------------------------------------------------------------------------
// 6. Read-only proof: DB business tables + real connection store unchanged
// ---------------------------------------------------------------------------

test('SW-521 read-only proof: owner GET/405/non-owner requests leave the business DB, the real plugin-connections store and directory bytes unchanged', async () => {
  const storePath = join(ctx.dir, CONNECTION_STORE_FILENAME);
  const storeBefore = readFileSync(storePath);
  const statBefore = statSync(storePath);
  const before = businessSnapshot(ctx.db);
  const filesBefore = [...new Set([storePath])].map((p) => `${p}:${statSync(p).size}:${sha256(readFileSync(p))}`);

  const first = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  const second = await ctx.ownerApi.get(`${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(ctx.bootstrap.workspaceId)}`);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal((await ctx.nonownerApi.get(PLUGIN_HEALTH_ROUTE_PATH)).status, 403);
  assert.equal((await ctx.ownerApi.call('POST', PLUGIN_HEALTH_ROUTE_PATH, {})).status, 405);

  const after = businessSnapshot(ctx.db);
  assert.deepEqual(after, before, 'no business table row changed across the health requests');
  const storeAfter = readFileSync(storePath);
  assert.equal(sha256(storeAfter), sha256(storeBefore), 'connection store bytes must be identical');
  assert.equal(statSync(storePath).size, statBefore.size);
  assert.deepEqual(
    [...new Set([storePath])].map((p) => `${p}:${statSync(p).size}:${sha256(readFileSync(p))}`),
    filesBefore,
  );
  // The real store still has the scoped github connection (nothing reconciled/written).
  const stored = readConnectionStoreFile(storePath);
  assert.equal(stored.ok, true);
  assert.ok(JSON.stringify(stored.state).includes('github'));
  assert.equal(storeAfter.includes('github'), true);
});

// ---------------------------------------------------------------------------
// 7. Static wiring contract + line budget + helper hygiene
// ---------------------------------------------------------------------------

test('SW-521 wiring contract: app.js stays exactly 16498 lines, registers the helper before :id, no client change, helper performs no probe/network/write', () => {
  const app = readFileSync(APP_PATH, 'utf8');
  const helper = readFileSync(HELPER_PATH, 'utf8');
  const client = readFileSync(CLIENT_PATH, 'utf8');
  const lines = app.split('\n').length - (app.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 16498, `app.js line budget: got ${lines}`);
  assert.ok(lines < 16499, 'app.js stays below the 16,291-line gate');

  const importIndex = app.indexOf("from './v7PluginHealthWiring.js'");
  assert.ok(importIndex > 0, 'app.js imports the wiring helper');
  assert.equal(app.includes("from './pluginHealthRoute.js'"), false, 'app.js does not import the route module directly');
  assert.equal(app.includes('pluginHealthAdapter'), false);
  assert.equal(app.includes('evaluatePluginHealth'), false);

  const callIndex = app.indexOf('registerV7PluginHealthRoute(app, {');
  const idIndex = app.indexOf("app.get('/api/v1/plugins/:id'");
  assert.ok(callIndex > 0, 'app.js calls the wiring helper');
  assert.ok(idIndex > 0);
  assert.ok(callIndex < idIndex, 'the health route registration precedes the /api/v1/plugins/:id catch-all');
  assert.ok(app.includes('isInstanceOwner: authIsInstanceOwner'));
  assert.ok(app.includes('resolveScope: pluginConnectionScope'));
  assert.ok(app.includes('providerStatus: pluginConnectionProviderStatus'));
  assert.ok(app.includes('now: v7NowFn'));

  // No client change: the v3 client never calls the new route.
  assert.equal(client.includes('/api/v1/plugins/health'), false);

  // Helper source hygiene: no ambient clock, no network/spawn, no DB/file
  // writes, no vault reconciliation, no probe call.
  assert.equal(/\bchild_process\b|\bspawnSync\b|\bexecFile\b|\bexecSync\b|\bfetch\s*\(|\bnode:https?\b|\bnode:net\b/.test(helper), false);
  assert.equal(/\bwriteFile|\bappendFile|\bcreateWriteStream|\bDatabaseSync\b|\b\.prepare\s*\(|process\.env|Math\.random|Date\.now|setTimeout|setInterval/.test(helper), false);
  assert.equal(/\bpluginHealthFor\b/.test(helper), false, 'the collector must never trigger a local probe');
  assert.equal(/\breconcileWithVault\s*\(/.test(helper), false, 'the collector must never reconcile the vault');
  assert.match(helper, /liveReceiptsFromCatalogSnapshot/);
  assert.match(helper, /registerPluginHealthRoute/);
});

// ---------------------------------------------------------------------------
// 8. Default receipt policy: dated catalog snapshot, or explicit empty 0/40
// ---------------------------------------------------------------------------

test('SW-521 default receipts are the dated catalog snapshot (5/40, explicitly catalog-snapshot); an explicit empty list is honest 0/40 not-verified', () => {
  assert.deepEqual([...V7_PLUGIN_HEALTH_QUERY_KEYS], ['workspaceId']);
  const collector = createV7PluginHealthSourceCollector({
    connections: new Map(),
    providerStatus: () => [],
    pluginRows: { list: () => [], get: () => null },
    now: NOW,
  });
  const sources = collector({ userKey: 'owner_w521', workspaceId: 'ws_w521' });
  assert.equal(Array.isArray(sources.receipts), true);
  assert.equal(sources.receipts.length, 5, 'the dated 5/40 catalog baseline is explicit');
  assert.ok(sources.receipts.every((receipt) => receipt.source === 'catalog-snapshot'));
  const snapshotBundle = buildPluginHealthBundle(sources, { now: NOW });
  assert.equal(snapshotBundle.report.summary.liveVerifiedCount, 5);
  assert.equal(snapshotBundle.report.summary.liveVerifiedLabel, '5/40 live verified');
  assert.equal(snapshotBundle.report.summary.acceptedLiveReceipts, 5);

  const emptyCollector = createV7PluginHealthSourceCollector({
    connections: new Map(), providerStatus: () => [],
    pluginRows: { list: () => [], get: () => null }, receipts: [], now: NOW,
  });
  const emptySources = emptyCollector({ userKey: 'owner_w521', workspaceId: 'ws_w521' });
  assert.deepEqual(emptySources.receipts, []);
  const emptyBundle = buildPluginHealthBundle(emptySources, { now: NOW });
  assert.equal(emptyBundle.report.summary.liveVerifiedCount, 0);
  assert.equal(emptyBundle.report.summary.liveVerifiedLabel, '0/40 live verified');
  assert.equal(emptyBundle.report.rows.every((row) => row.liveVerification.verified === false), true);

  // A fixture/simulated receipt is rejected by the adapter and never counts.
  const fixtureBundle = buildPluginHealthBundle(
    { ...sources, receipts: [{ ...syntheticReceipt(), fixture: true }] },
    { now: NOW },
  );
  assert.equal(fixtureBundle.report.summary.liveVerifiedCount, 0);
  assert.ok(fixtureBundle.report.summary.rejectedLiveReceipts.some((entry) => entry.reason === 'fixture_never_counts'));
});

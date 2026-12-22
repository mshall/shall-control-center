// V6.4 D3 provider-connections UI live E2E — REAL headless Chromium against an
// isolated temp runtime, a temp SQLite file with the full migrations (through
// 0065_v64_ownership_columns), a gated loopback auth IdP, a gated loopback OAuth
// provider, two signed-in org-owner accounts A/B (own organization + default
// workspace), and an injected per-account memory credential vault seam.
//
// Default runs skip this opt-in test. Run it explicitly:
//
//   SHALL_V64_PROVIDER_UI_E2E=1 \
//   SHALL_PLAYWRIGHT_CORE_PATH=/path/to/node_modules/playwright-core \
//   SHALL_V64_PROVIDER_UI_E2E_SCREENSHOT_DIR=reports/screenshots \
//   SHALL_V64_PROVIDER_UI_E2E_EVIDENCE=reports/evidence/v64-provider-ui-live-e2e-2026-12-22.json \
//   node --test --test-reporter=spec apps/local-runtime/test/v64-provider-ui-live-e2e.test.js
//
// What it proves through the real unified-sidebar UI (no fetch mocks, no
// page.route, no fake cookies, real HTTP + redirects + PKCE token exchange):
//   - account A signs in through the real auth gate + gated loopback IdP, lands
//     in A's own default workspace, creates its own project, opens
//     Plugins → Connections and sees ONLY A's empty, correctly-scoped state
//     (GET list/status scope.userKey = A principal userId, workspaceId = wA);
//   - A clicks Begin connect → POST /begin → top-level provider redirect with
//     PKCE S256 → callback → real token exchange + userinfo → HTML return link
//     → Connections shows the Connected account (default) with no token/code/
//     state anywhere in the DOM, storage, console or API response;
//   - A connects a second provider account, switches the default (Make default),
//     disconnects the default account (native confirm → revoked credential →
//     revocation instructions), then makes the remaining account default again;
//   - account B signs in in a SEPARATE browser context, lands in B's own
//     default workspace/project, and its Connections tab is empty. B cannot
//     list/status A's workspace, cannot disconnect/default A's connection in
//     its own workspace (404 not_found) or in A's workspace (w58 authz denial);
//   - B has its own workspace write and connects its own provider account →
//     its own Connected account (scope.userKey B), with a distinct vault scope;
//   - A re-loads its Connections tab after B connected and still sees only its
//     own connected + disconnected history rows — never B's account/id — and
//     A likewise cannot disconnect/default B's record;
//   - the two provider account labels, userinfo identities, vault scopes and
//     metadata scopes are distinct per principal; no vendor network, no owner
//     data dir, no login Keychain: the injected memory vault is keyed by
//     (userKey, providerId, channel) exactly like the production Keychain vault.
//
// Scope: this is D3 UI live verification for the existing Connections UI; it
// does not exercise shared-workspace provider connections in the browser (the
// API-level read/write share behavior is covered by v64-account-providers.test.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { createCredentialVault, createMemoryCredentialStore } from '../../../packages/shall-plugins/src/secure-store-contract.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const RUN = process.env.SHALL_V64_PROVIDER_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const SCREENSHOT_DIR_RAW = process.env.SHALL_V64_PROVIDER_UI_E2E_SCREENSHOT_DIR || '';
const EVIDENCE_RAW = process.env.SHALL_V64_PROVIDER_UI_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  const attempts = [
    PLAYWRIGHT_CORE_PATH,
    'playwright-core',
    join(REPO_ROOT, 'node_modules', 'playwright-core'),
    '/tmp/w47-pw/node_modules/playwright-core',
  ].filter(Boolean);
  for (const candidate of attempts) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try the next candidate */ }
  }
  return null;
}

const playwright = RUN ? loadPlaywright() : null;
const SKIP = !RUN
  ? 'opt-in provider UI live E2E: set SHALL_V64_PROVIDER_UI_E2E=1 (playwright-core resolves from the root node_modules)'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH to its module directory');

const PROVIDER_ID = 'fixture-provider-ui';
const PROVIDER_NAME = 'Fixture Provider UI OAuth Provider';
const CHANNEL = 'shall-control-center-dev';
const AUTH_CLIENT_ID = '1234567890-v64ui.apps.googleusercontent.com';
const AUTH_CLIENT_SECRET = 'v64-ui-test-only-client-secret';
const AUTH_ISSUER = 'https://accounts.google.com';
const OWNER_DISPLAY_NAME = 'V64 Provider UI E2E Bootstrap Owner';

const USERS = Object.freeze({
  a: Object.freeze({ sub: 'google-sub-v64-ui-a', email: 'v64.ui.a@example.invalid', email_verified: true, name: 'V64 UI Account A' }),
  b: Object.freeze({ sub: 'google-sub-v64-ui-b', email: 'v64.ui.b@example.invalid', email_verified: true, name: 'V64 UI Account B' }),
});
const IDP_USERS = [USERS.a, USERS.b];

const PRINCIPALS = Object.freeze({
  a: Object.freeze({ userId: 'u_v64_ui_a', workspaceId: 'w_v64_ui_a', orgId: 'o_v64_ui_a', orgName: 'V64 UI Org A', workspaceName: 'V64 UI Workspace A' }),
  b: Object.freeze({ userId: 'u_v64_ui_b', workspaceId: 'w_v64_ui_b', orgId: 'o_v64_ui_b', orgName: 'V64 UI Org B', workspaceName: 'V64 UI Workspace B' }),
});

// Distinct synthetic provider identities so a leak is unmistakable.
const PROVIDER_ACCOUNTS = Object.freeze({
  a1: Object.freeze({ sub: 'fixture-provider-subject-a-one', username: 'provider-a-one', email: 'provider-a-one@example.invalid', name: 'Provider Account A-One' }),
  a2: Object.freeze({ sub: 'fixture-provider-subject-a-two', username: 'provider-a-two', email: 'provider-a-two@example.invalid', name: 'Provider Account A-Two' }),
  b1: Object.freeze({ sub: 'fixture-provider-subject-b-one', username: 'provider-b-one', email: 'provider-b-one@example.invalid', name: 'Provider Account B-One' }),
});

const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

function readRequestBody(req) {
  return new Promise((resolveBody, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; });
    req.on('end', () => resolveBody(data));
    req.on('error', reject);
  });
}

async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}

// Gated loopback OAuth provider: real authorization code + PKCE S256 verifier
// check at the token endpoint, real userinfo. Each authorization picks the
// identity queued by the test (state.nextIdentity) — the provider's own
// account-selection step, not something the app can influence.
async function startLoopbackProvider(t) {
  const state = {
    authorizeRequests: [], tokenRequests: [], codes: new Map(), tokens: new Map(),
    issuedCodes: [], issuedAccessTokens: [], issuedRefreshTokens: [], issued: [],
    counter: 0, authorizeCount: 0, tokenCount: 0, userinfoCount: 0, nextIdentity: null,
  };
  const server = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/authorize') {
      const query = Object.fromEntries(url.searchParams);
      state.authorizeCount += 1;
      state.authorizeRequests.push(query);
      const redirectUri = query.redirect_uri;
      const identity = state.nextIdentity || null;
      state.nextIdentity = null;
      let location;
      if (query.response_type !== 'code' || query.code_challenge_method !== 'S256' || !query.code_challenge
        || query.code_challenge.length !== 43) {
        location = `${redirectUri}?error=invalid_request&state=${encodeURIComponent(query.state ?? '')}`;
      } else if (!identity) {
        location = `${redirectUri}?error=access_denied&state=${encodeURIComponent(query.state ?? '')}`;
      } else {
        state.counter += 1;
        const code = `fixture-v64-provider-ui-code-${state.counter}`;
        state.issuedCodes.push(code);
        state.codes.set(code, {
          challenge: query.code_challenge, redirectUri, scope: query.scope ?? '',
          clientId: query.client_id ?? '', nonce: query.nonce ?? '', identity,
        });
        location = `${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(query.state ?? '')}&scope=${encodeURIComponent(query.scope ?? '')}`;
      }
      res.writeHead(302, { location }).end();
      return;
    }
    if (req.method === 'POST' && url.pathname === '/token') {
      const body = new URLSearchParams(await readRequestBody(req));
      state.tokenCount += 1;
      state.tokenRequests.push({
        grantType: body.get('grant_type'), codePresent: Boolean(body.get('code')),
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
      const accessToken = `fixture-v64-provider-ui-access-token-${state.counter}`;
      const refreshToken = `fixture-v64-provider-ui-refresh-token-${state.counter}`;
      state.issuedAccessTokens.push(accessToken);
      state.issuedRefreshTokens.push(refreshToken);
      state.tokens.set(accessToken, pending.identity);
      state.issued.push({ identity: pending.identity, accessToken, refreshToken });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        token_type: 'Bearer', access_token: accessToken, refresh_token: refreshToken,
        expires_in: 3600, scope: pending.scope,
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/userinfo') {
      state.userinfoCount += 1;
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const identity = state.tokens.get(token);
      if (!identity) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        sub: identity.sub,
        preferred_username: identity.username,
        email: identity.email,
        name: identity.name,
      }));
      return;
    }
    res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not_found"}');
  });
  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const { port } = server.address();
  t.after(() => new Promise((resolveClose) => server.close(resolveClose)));
  // The provider is addressed as `localhost` while the runtime is 127.0.0.1
  // (the same cross-site loopback setup as the v65 connections live E2E).
  return { origin: `http://localhost:${port}`, state, server };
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

function readSetCookies(response) {
  try {
    if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
    const raw = response.headers.get('set-cookie');
    return raw ? [raw] : [];
  } catch { return []; }
}

function cookieInfoFromSetCookieLine(line) {
  const [pair, ...rest] = String(line || '').split(';');
  const eq = pair.indexOf('=');
  if (eq < 0) return null;
  const value = pair.slice(eq + 1).trim();
  const attrs = new Map();
  for (const attribute of rest.map((part) => part.trim()).filter(Boolean)) {
    const index = attribute.indexOf('=');
    attrs.set(index < 0 ? attribute.toLowerCase() : attribute.slice(0, index).toLowerCase(),
      index < 0 ? true : attribute.slice(index + 1));
  }
  return { name: pair.slice(0, eq).trim(), value, attrs };
}

// --- setup-only API helpers (seeding + principal-derived default workspace) ---
function requestWithCookie(app, method, path, { cookie, body, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(path.startsWith('http') ? path : `http://localhost${path}`, init);
}

async function api(app, method, path, cookie, body, extraHeaders = {}) {
  const res = await requestWithCookie(app, method, path, { cookie, body, headers: extraHeaders });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { res, status: res.status, json, body: json, text, headers: res.headers };
}

async function signInApi(app, testUser) {
  const start = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieInfo(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  url.searchParams.set('test_user', String(testUser));
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `loopback test IdP authorize status ${idpResponse.status}`);
  const callback = new URL(idpResponse.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieInfo(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'v64-provider-ui-e2e-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: AUTH_ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'v64-provider-ui-e2e-verified-identity' },
  });
}

// Two org_owner accounts A/B in the same tenant, each in its own organization
// with its own default workspace, linked to their own verified IdP identity.
async function seedAccounts(runtime) {
  const db = runtime.db;
  const ownerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const tenantId = ownerRow.tenant_id;
  for (const key of ['a', 'b']) {
    const p = PRINCIPALS[key];
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(p.orgId, tenantId, p.orgName);
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(p.userId, tenantId, USERS[key].email, USERS[key].name, 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(p.orgId, p.userId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(p.workspaceId, p.orgId, p.workspaceName);
    await linkIdentity(runtime, { subject: USERS[key].sub, ownerUserId: p.userId, key: `v64-provider-ui-link-${key}` });
  }
  // The workspace default is explicit lifecycle state (not insertion order).
  // Sign in the two accounts through the setup API and set their own default.
  const principals = {};
  for (const [index, key] of ['a', 'b'].entries()) {
    const p = PRINCIPALS[key];
    const session = await signInApi(runtime.app, index);
    const me = await api(runtime.app, 'GET', '/api/v1/auth/me', session.cookie);
    assert.equal(me.status, 200, `${key}: auth/me failed: ${me.text}`);
    assert.equal(me.json.principal.userId, p.userId, `${key}: IdP identity maps to its own user id`);
    assert.equal(me.json.isInstanceOwner, false, `${key}: org owner is not the instance owner`);
    const setDefault = await api(runtime.app, 'POST', `/api/v1/workspaces/${p.workspaceId}/default`, session.cookie, {});
    assert.equal(setDefault.status, 200, `${key}: set default workspace failed: ${setDefault.text}`);
    principals[key] = { ...p, accountId: me.json.principal.accountId, tenantId: me.json.principal.tenantId, cookie: session.cookie };
  }
  assert.equal(principals.a.tenantId, principals.b.tenantId, 'A/B share the same tenant (tenant-only predicates must not explain isolation)');
  assert.notEqual(principals.a.accountId, principals.b.accountId);
  return principals;
}

// Memory credential store keyed by (userKey, providerId, channel) — the exact
// scope the production macOS Keychain vault uses for its service name.
function memoryVaultEnvironment() {
  const stores = new Map();
  const calls = [];
  const keyOf = (scope) => JSON.stringify([scope.userKey, scope.providerId, scope.channel || CHANNEL]);
  const storeFor = (scope) => {
    const key = keyOf(scope);
    if (!stores.has(key)) stores.set(key, createMemoryCredentialStore());
    return stores.get(key);
  };
  const factory = (scope) => {
    calls.push({ userKey: scope.userKey, providerId: scope.providerId, channel: scope.channel, workspaceId: scope.workspaceId });
    return createCredentialVault({ store: storeFor(scope) });
  };
  const vaultFor = (userKey, providerId = PROVIDER_ID) => createCredentialVault({
    store: storeFor({ userKey, providerId, channel: CHANNEL }),
  });
  return { factory, calls, stores, storeFor, vaultFor };
}

function attachDiagnostics(target, bucket) {
  target.on('console', (msg) => {
    bucket.consoleAll.push(msg.text());
    if (msg.type() === 'error') bucket.consoleErrors.push(msg.text());
  });
  target.on('pageerror', (err) => bucket.pageErrors.push(err.message));
  target.on('requestfailed', (req) => {
    let pathname = req.url();
    try { pathname = new URL(req.url()).pathname; } catch { /* keep raw */ }
    bucket.requestFailures.push(`${req.method()} ${pathname} ${req.failure()?.errorText || ''}`);
  });
  target.on('response', (res) => {
    let pathname = res.url();
    try { pathname = new URL(res.url()).pathname; } catch { /* keep raw */ }
    if (res.status() >= 400) bucket.serverErrors.push(`${res.status()} ${res.request().method()} ${pathname}`);
    if (pathname.endsWith('/callback')) {
      const headers = res.headers();
      bucket.callbackHeaders.push({
        status: res.status(), referrerPolicy: headers['referrer-policy'] || '',
        cacheControl: headers['cache-control'] || '',
        cspDefaultSrcNone: (headers['content-security-policy'] || '').includes("default-src 'none'"),
      });
    }
  });
  return bucket;
}

test('V6.4 D3 provider connections UI live E2E — two org owners, real Chromium, temp runtime + SQLite 0065 + loopback IdP/OAuth + injected vault', { skip: SKIP }, async (t) => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const screenshotDir = SCREENSHOT_DIR_RAW
    ? resolve(process.cwd(), SCREENSHOT_DIR_RAW)
    : join(REPO_ROOT, 'reports', 'screenshots');
  const evidencePath = EVIDENCE_RAW
    ? resolve(process.cwd(), EVIDENCE_RAW)
    : join(REPO_ROOT, 'reports', 'evidence', 'v64-provider-ui-live-e2e-2026-12-22.json');

  // --- Isolate the SHALL_* environment (owner credentials/config never leak in).
  const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  let runtime = null;
  let server = null;
  let browser = null;
  let contextA = null;
  let contextB = null;
  let idp = null;
  let loop = null;
  let tempBase = '';
  let base = '';
  let port = null;
  let principals = null;
  const screenshots = [];
  const secrets = new Set();
  const noteSecret = (value) => { if (typeof value === 'string' && value.length >= 8) secrets.add(value); };
  noteSecret(AUTH_CLIENT_SECRET);

  const diagA = { consoleAll: [], consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], callbackHeaders: [] };
  const diagB = { consoleAll: [], consoleErrors: [], pageErrors: [], serverErrors: [], requestFailures: [], callbackHeaders: [] };
  const domSamples = [];
  const observed = { begins: [], callbacks: [], beginBindings: [] };

  const evidence = {
    kind: 'v64-provider-ui-live-e2e',
    startedAt,
    finishedAt: null,
    ok: false,
    branch: 'swarm/v64-provider-ui-e2e',
    baseCommit: 'fdfd528220f8f2ba6a048727f6ac445e519b4ce9',
    timeline: { tree: 'tree-4f4d64d567ae884a', task: 'v64-provider-ui-e2e' },
    browser: null,
    runtime: {
      port: null, dataDirIsTemp: true, db: 'temp SQLite file (full migrations incl. 0065_v64_ownership_columns)',
      autoStartScheduler: false,
      authGate: 'SHALL_AUTH_TEST_IDP=1 + SHALL_AUTH_TEST_DATA=1 + createApp({authTestIdp: loopback})',
      providerGate: 'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER=1 + SHALL_PLUGIN_CONNECTION_TEST_DATA=1 + createApp({pluginConnectionTestProvider})',
      runtimeOrigin: 'http://127.0.0.1:<port>',
      providerOrigin: 'http://localhost:<port> (distinct loopback host)',
      vault: 'injected per-account memory credential vault seam createCredentialVault(createMemoryCredentialStore()) keyed by (userKey, providerId, channel)',
      keychainChannel: CHANNEL,
    },
    accounts: {
      a: { idpIndex: 0, userId: PRINCIPALS.a.userId, workspaceId: PRINCIPALS.a.workspaceId, orgId: PRINCIPALS.a.orgId },
      b: { idpIndex: 1, userId: PRINCIPALS.b.userId, workspaceId: PRINCIPALS.b.workspaceId, orgId: PRINCIPALS.b.orgId },
    },
    checks: {},
    defectsFoundAndFixed: [
      {
        id: 'non-owner-plugins-owner-only-fetch',
        file: 'apps/local-runtime/src/v3-client.js',
        severity: 'console/UX: a signed-in org-owner (non-instance-owner) account always triggered a denied owner-only read on Plugins and saw an Installed tab error it could never fix',
        symptom: 'Pre-fix live run: opening Plugins for account A logged Chromium console "Failed to load resource: ... 403 (Forbidden)" and recorded 403 GET /api/v1/plugins for every loadPlugins() call (A: 4 by the end of the flow, B: 2; one per Plugins load). The Installed tab rendered "Installed plugins could not be loaded: ..." plus the owner-only "＋ Create plugin" button.',
        cause: 'loadPlugins() unconditionally called GET /api/v1/plugins, but authGateAuthorizeRequest intentionally keeps /api/v1/plugins instance-owner-only (the legacy route falls through to the owner-only default deny). ownerOnlyUiAllowed() already skipped other owner-only background reads (models, roles, inbox, adapter status) but not this one.',
        fix: 'loadPlugins() now skips GET /api/v1/plugins when ownerOnlyUiAllowed() is false and clears state.plugins; pluginsInstalledInnerHtml() renders an honest "Installed plugins are managed by the instance owner..." note (still offering Connections) and no Create plugin control for a non-owner. Legacy/local and instance-owner behaviour is unchanged.',
        verified: 'Post-fix live rerun: both A and B contexts have consoleErrors [], pageErrors [], serverErrors [], requestFailures []; the Installed tab shows the owner-only note and no data-plugin-create control; Connections still loads and the full two-account flow passes.',
      },
    ],
    limits: [
      'Headless Chromium only at 1440x900 desktop; no physical display, screen reader, VoiceOver or native WKWebView pass.',
      'The auth IdP and OAuth provider are the gated loopback test seams (SHALL_AUTH_TEST_* / SHALL_PLUGIN_CONNECTION_TEST_*), not a vendor; no vendor network, no real Google account.',
      'Credentials were held in the injected per-account memory vault seam (keyed by userKey+providerId+channel), not the macOS Keychain; the production per-account Keychain service isolation is covered by v64-account-providers.test.js.',
      'The provider "account chooser" is the fixture sequentially selecting the next synthetic provider identity; the PKCE authorization code flow, token endpoint verification, userinfo lookup and UI redirect are real.',
      'Shared-workspace provider connections (read/write workspace share) are not exercised in the browser here — the optional shared-workspace behavior is covered at API level by v64-account-providers.test.js.',
      'Only separate browser contexts are exercised for A/B (the required isolation story); same-browser-profile account switching is not claimed here.',
      'Revocation is instructions-only: the fixture provider has no https revocation URL, so the revocation panel shows the provider default instructions without an external link. The local credential is really removed from the injected vault by the disconnect route.',
      'No oauth token, authorization code, state, verifier, session cookie or binding cookie value is written to the evidence JSON (asserted before writing).',
    ],
  };

  const noteAccountSecrets = () => {
    if (!loop) return;
    for (const code of loop.state.issuedCodes) noteSecret(code);
    for (const token of loop.state.issuedAccessTokens) noteSecret(token);
    for (const token of loop.state.issuedRefreshTokens) noteSecret(token);
  };

  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    evidence.screenshots = [...screenshots];
    mkdirSync(dirname(evidencePath), { recursive: true });
    const serialized = JSON.stringify(evidence, null, 2);
    for (const secret of secrets) {
      if (serialized.includes(secret)) throw new Error('evidence JSON would contain a secret value — refusing to write it');
    }
    writeFileSync(evidencePath, `${serialized}\n`);
  };

  const recordDomSample = async (label, page) => {
    const html = await page.content();
    const storage = await page.evaluate(() => ({
      local: JSON.stringify({ ...localStorage }),
      session: JSON.stringify({ ...sessionStorage }),
      cookie: (() => { try { return document.cookie; } catch { return ''; } })(),
    }));
    domSamples.push({ label, html, ...storage });
  };

  const readConnections = (page) => page.evaluate(() => [...document.querySelectorAll('[data-plugin-connection-provider]')].map((card) => ({
    providerId: card.dataset.pluginConnectionProvider,
    statusKind: card.dataset.pluginConnectionStatus,
    heading: card.querySelector('h3')?.textContent?.trim() || '',
    text: card.innerText,
    summary: card.querySelector('[data-plugin-connection-summary]')?.textContent?.trim() || '',
    connectButtons: [...card.querySelectorAll('[data-plugin-connection-action="connect"]')].map((b) => b.textContent.trim()),
    notConfigured: Boolean(card.querySelector('[data-plugin-connection-not-configured]')),
    empty: Boolean(card.querySelector('[data-plugin-connection-empty]')),
    loading: Boolean(card.querySelector('[data-plugin-connection-loading]')),
    accounts: [...card.querySelectorAll('[data-plugin-connection-account]')].map((a) => ({
      id: a.dataset.pluginConnectionId, status: a.dataset.pluginConnectionStatus, text: a.innerText,
      hasDefault: Boolean(a.querySelector('[data-plugin-connection-default]')),
      defaultText: a.querySelector('[data-plugin-connection-default]')?.textContent?.trim() || '',
      hasDisconnect: Boolean(a.querySelector('[data-plugin-connection-action="disconnect"]')),
      hasMakeDefault: Boolean(a.querySelector('[data-plugin-connection-action="default"]')),
    })),
  })));

  const shot = async (page, name) => {
    mkdirSync(screenshotDir, { recursive: true });
    const file = `v64-provider-ui-live-e2e-${name}.png`;
    await page.screenshot({ path: join(screenshotDir, file), fullPage: true });
    screenshots.push(file);
    return file;
  };
  const scrollTop = async (page) => {
    await page.evaluate(() => {
    for (const sel of ['#v3-view', '#v3-panel-body']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const previous = el.style.scrollBehavior;
      el.style.scrollBehavior = 'auto';
      el.scrollTop = 0;
      el.style.scrollBehavior = previous;
    }
    window.scrollTo(0, 0);
    if (document.documentElement) document.documentElement.scrollTop = 0;
    if (document.body) document.body.scrollTop = 0;
    });
    await page.waitForTimeout(150);
  };
  const showProvider = async (page) => {
    await page.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"]`).scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
  };

  const tryGoto = async (page, url) => {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  };

  const waitForConnections = async (page, providerId = PROVIDER_ID) => {
    await page.waitForSelector('[data-plugin-connections-root]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && !card.querySelector('[data-plugin-connection-loading]');
    }, providerId, { timeout: 30000 });
  };

  const readListApi = (page, workspaceId) => page.evaluate(async (ws) => {
    const res = await fetch(`/api/v1/plugins/connections?workspaceId=${encodeURIComponent(ws)}&includeDisconnected=1`);
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, text, body };
  }, workspaceId);

  const readStatusApi = (page, workspaceId) => page.evaluate(async (ws) => {
    const res = await fetch(`/api/v1/plugins/connections/status?workspaceId=${encodeURIComponent(ws)}`);
    const text = await res.text();
    let body = null; try { body = JSON.parse(text); } catch { /* non-JSON */ }
    return { status: res.status, text, body };
  }, workspaceId);

  const contextApi = async (context, path, init = {}) => {
    const res = await context.request.fetch(`${base}${path}`, init);
    let text = '';
    try { text = await res.text(); } catch { /* no body */ }
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return { status: res.status(), body, text };
  };

  const listForContext = (context, workspaceId) => contextApi(context,
    `/api/v1/plugins/connections?workspaceId=${encodeURIComponent(workspaceId)}&includeDisconnected=1`);

  const deniedByWorkspaceAuthz = (res, label) => {
    assert.ok([403, 404].includes(res.status), `${label}: expected w58 authz denial, got ${res.status} ${JSON.stringify(res.body)}`);
    assert.match(String(res.body?.code ?? ''), /^authz\//, `${label}: expected authz/* code, got ${JSON.stringify(res.body)}`);
  };

  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-v64-provider-ui-live-e2e-'));
    const dataDir = join(tempBase, 'data');
    mkdirSync(dataDir, { recursive: true });
    const dbPath = join(tempBase, 'runtime-0065.sqlite');
    port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    process.env.SHALL_OWNER_EMAIL = 'v64-provider-ui-live-e2e@shall.test';
    process.env.SHALL_OWNER_NAME = OWNER_DISPLAY_NAME;

    // --- Gated loopback OAuth provider.
    loop = await startLoopbackProvider(t);
    const descriptor = {
      providerId: PROVIDER_ID,
      displayName: PROVIDER_NAME,
      clientId: 'fixture-v64-provider-ui-public-client',
      authorizationEndpoint: `${loop.origin}/authorize`,
      tokenEndpoint: `${loop.origin}/token`,
      userinfoEndpoint: `${loop.origin}/userinfo`,
      redirectUri: `${base}/api/v1/plugins/connections/${PROVIDER_ID}/callback`,
      scopes: ['account.read', 'account.write'],
      capabilities: [
        { id: 'account.read', title: 'Read the loopback account', requiresScopes: ['account.read'] },
        { id: 'account.write', title: 'Write the loopback account', requiresScopes: ['account.write'] },
      ],
    };

    // --- Gated loopback auth IdP with exactly two users: A index 0, B index 1.
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startLoopbackTestIdentityProvider({
        clientId: AUTH_CLIENT_ID,
        clientSecret: AUTH_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`,
        users: IDP_USERS,
        issuer: AUTH_ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
      else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    t.after(() => idp.close());

    process.env.SHALL_GOOGLE_CLIENT_ID = AUTH_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = AUTH_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    process.env.SHALL_PLUGIN_CONNECTION_TEST_PROVIDER = '1';
    process.env.SHALL_PLUGIN_CONNECTION_TEST_DATA = '1';
    delete process.env.SHALL_AUTH_COOKIE_SECURE;
    delete process.env.NODE_ENV;
    delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL;
    delete process.env.SHALL_API_TOKEN;

    const vaultEnv = memoryVaultEnvironment();
    runtime = createApp({
      dbPath,
      dataDir,
      autoStartScheduler: false,
      pluginHealthTimeoutMs: 50,
      pluginHealthCacheTtlMs: 0,
      pluginConnectionFlows: [],
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
      keychainChannel: CHANNEL,
      authTestIdp: idp,
    });
    evidence.runtime.port = port;

    // Prove the temp SQLite really went through the full migration chain 0065.
    const migrationRows = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
    const migrationVersions = migrationRows.map((row) => String(row.version));
    const has0065 = migrationVersions.some((version) => version.startsWith('0065_'));
    evidence.runtime.schemaMigrations = { count: migrationVersions.length, has0065, version0065: migrationVersions.find((version) => version.startsWith('0065_')) || null };
    assert.equal(has0065, true, 'temp SQLite applied migration 0065_v64_ownership_columns');

    principals = await seedAccounts(runtime);
    assert.equal(principals.a.userId, PRINCIPALS.a.userId);
    assert.equal(principals.b.userId, PRINCIPALS.b.userId);
    assert.ok(vaultEnv.calls.length === 0, 'no vault scope is created until a connection exists');

    // --- Serve the real app on a dynamic loopback port, observing begin/callback.
    const fetchWrapper = async (request) => {
      const url = new URL(request.url);
      const isBegin = request.method === 'POST' && /^\/api\/v1\/plugins\/connections\/[^/]+\/begin$/.test(url.pathname);
      const isCallback = request.method === 'GET' && /^\/api\/v1\/plugins\/connections\/[^/]+\/callback$/.test(url.pathname);
      const callbackRequest = isCallback ? {
        hasSessionCookie: /(?:^|;\s*)shall_web_session=/.test(request.headers.get('cookie') || ''),
        hasBindingCookie: /(?:^|;\s*)shall_plugin_connection_binding=/.test(request.headers.get('cookie') || ''),
        secFetchSite: request.headers.get('sec-fetch-site') || '',
        acceptHtml: (request.headers.get('accept') || '').includes('text/html'),
      } : null;
      const response = await runtime.app.fetch(request);
      if (isBegin) {
        let body = null;
        try { body = JSON.parse(await response.clone().text()); } catch { body = null; }
        const bindings = readSetCookies(response).map(cookieInfoFromSetCookieLine).filter(Boolean);
        for (const cookie of bindings) if (cookie.name === 'shall_plugin_connection_binding') noteSecret(cookie.value);
        for (const cookie of bindings) observed.beginBindings.push({ name: cookie.name, ...Object.fromEntries(cookie.attrs) });
        let state = null;
        try { state = new URL(body?.authorizationUrl).searchParams.get('state'); } catch { state = null; }
        if (state) noteSecret(state);
        observed.begins.push({
          status: response.status, ok: body?.ok === true,
          authorizationUrlIsLoopback: (() => { try { const u = new URL(body?.authorizationUrl); return u.protocol === 'http:' && u.hostname === 'localhost'; } catch { return false; } })(),
          pkceChallengeMethod: (() => { try { return new URL(body?.authorizationUrl).searchParams.get('code_challenge_method'); } catch { return null; } })(),
          stateLength: typeof state === 'string' ? state.length : 0,
          bindingCookieNames: bindings.map((c) => c.name),
        });
      }
      if (isCallback) {
        observed.callbacks.push({ ...callbackRequest, status: response.status });
      }
      return response;
    };

    server = (await import('@hono/node-server')).serve({ fetch: fetchWrapper, port, hostname: '127.0.0.1' });
    await once(server, 'listening');

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();

    // =====================================================================
    // A. Browser context 1: sign in account A through the real UI + IdP.
    // =====================================================================
    contextA = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageA = await contextA.newPage();
    attachDiagnostics(pageA, diagA);

    await tryGoto(pageA, `${base}/v3`);
    await pageA.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const landingA = (await pageA.locator('#v3-view h2').first().innerText()).trim();
    assert.match(landingA, /Sign in to open your workspace/, 'signed-out /v3 shows the real sign-in landing');
    await pageA.locator('[data-auth-action="signin"]').first().click();
    await pageA.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), USERS.a.name, { timeout: 30000 });
    await pageA.waitForFunction((ws) => new URL(location.href).searchParams.get('workspaceId') === ws, PRINCIPALS.a.workspaceId, { timeout: 30000 });
    await pageA.waitForFunction(() => Boolean(document.querySelector('#v3-input')), null, { timeout: 30000 });

    const meA = await pageA.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meA.principal?.userId, PRINCIPALS.a.userId, 'signed-in A principal is its own userId');
    assert.equal(meA.isInstanceOwner, false, 'A is an org owner, not the instance owner');
    assert.equal(new URL(pageA.url()).searchParams.get('workspaceId'), PRINCIPALS.a.workspaceId, 'A lands in its own default workspace');
    const sidebarWorkspaceA = await pageA.locator('#v3-sidebar-workspace').inputValue().catch(() => '');
    assert.equal(sidebarWorkspaceA, PRINCIPALS.a.workspaceId, 'the unified sidebar selects A own workspace');
    for (const cookie of await contextA.cookies()) noteSecret(cookie.value);
    const sessionCookieA = (await contextA.cookies(base)).find((c) => c.name === 'shall_web_session');
    assert.ok(sessionCookieA, 'A has a real first-party session cookie');
    assert.equal(sessionCookieA.httpOnly, true);
    assert.equal(sessionCookieA.sameSite, 'Strict');

    // A creates its own project in its own workspace through the signed-in API.
    const projectCreateA = await pageA.evaluate(async (workspaceId) => {
      const res = await fetch('/api/v1/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, name: 'V64 Provider UI Account A Project' }),
      });
      return { status: res.status, body: await res.json() };
    }, PRINCIPALS.a.workspaceId);
    assert.equal(projectCreateA.status, 201, `A project create: ${JSON.stringify(projectCreateA.body)}`);
    const projectA = projectCreateA.body.project.id;
    assert.ok(projectA);
    await tryGoto(pageA, `${base}/v3?workspaceId=${encodeURIComponent(PRINCIPALS.a.workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectA)}`);
    await pageA.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await pageA.waitForFunction((ws) => document.querySelector('#v3-sidebar-workspace')?.value === ws, PRINCIPALS.a.workspaceId, { timeout: 30000 });

    // Open Plugins → Connections from the unified sidebar.
    await pageA.locator('[data-sidebar-id="tool:plugins"]').click();
    await pageA.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'plugins', null, { timeout: 15000 });
    await pageA.waitForSelector('[data-plugin-tab="connections"]', { state: 'visible', timeout: 30000 });
    await pageA.locator('[data-plugin-tab="connections"]').click();
    await waitForConnections(pageA);

    const cardsAEmpty = await readConnections(pageA);
    const fixtureCardAEmpty = cardsAEmpty.find((c) => c.providerId === PROVIDER_ID);
    assert.ok(fixtureCardAEmpty, 'the configured fixture provider card is rendered for A');
    assert.equal(fixtureCardAEmpty.statusKind, 'not-connected');
    assert.equal(fixtureCardAEmpty.empty, true);
    assert.equal(fixtureCardAEmpty.accounts.length, 0);
    assert.deepEqual(fixtureCardAEmpty.connectButtons, ['Begin connect']);
    for (const card of cardsAEmpty.filter((c) => c.notConfigured)) assert.equal(card.connectButtons.length, 0);
    assert.match(fixtureCardAEmpty.summary, /^0 connected · 0 limited · 0 reconnect required · 0 recorded$/);

    const aListEmpty = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListEmpty.status, 200, `A list: ${aListEmpty.text}`);
    assert.equal(aListEmpty.body.scope.userKey, PRINCIPALS.a.userId, 'A list scope.userKey is A principal');
    assert.equal(aListEmpty.body.scope.workspaceId, PRINCIPALS.a.workspaceId);
    assert.deepEqual(aListEmpty.body.connections, []);
    const fixtureProviderAEmpty = aListEmpty.body.providers.find((p) => p.providerId === PROVIDER_ID);
    assert.ok(fixtureProviderAEmpty, 'fixture provider is in the list payload');
    assert.equal(fixtureProviderAEmpty.connectionCount, 0);
    assert.equal(fixtureProviderAEmpty.connected, false);
    assert.equal(aListEmpty.body.providers.every((p) => Number(p.connectionCount) === 0), true, 'no provider has any A connection before connecting');
    assert.equal(aListEmpty.text.includes('accessToken'), false);
    assert.equal(aListEmpty.text.includes('refreshToken'), false);
    const aStatusEmpty = await readStatusApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aStatusEmpty.status, 200);
    assert.equal(aStatusEmpty.body.scope.userKey, PRINCIPALS.a.userId, 'A status scope.userKey is A principal');
    assert.equal(aStatusEmpty.body.scope.workspaceId, PRINCIPALS.a.workspaceId);
    assert.equal(aStatusEmpty.body.providers.find((p) => p.providerId === PROVIDER_ID).connected, false);
    assert.deepEqual(cardsAEmpty.map((c) => c.providerId).sort(), aListEmpty.body.providers.map((p) => p.providerId).sort(), 'the DOM provider cards equal the API provider list');

    await recordDomSample('a-before-connect', pageA);
    await showProvider(pageA);
    await shot(pageA, 'a-empty');
    evidence.checks.signInAndConnectionsA = {
      landingHeading: landingA,
      signedInNameShown: USERS.a.name,
      principalUserId: meA.principal.userId,
      isInstanceOwner: meA.isInstanceOwner,
      workspaceId: PRINCIPALS.a.workspaceId,
      ownedProjectId: projectA,
      sidebarWorkspaceIsOwn: true,
      sessionCookie: { httpOnly: true, sameSite: 'Strict' },
      providerCards: cardsAEmpty.length,
      configuredProviders: cardsAEmpty.filter((c) => !c.notConfigured).length,
      notConfiguredProviders: cardsAEmpty.filter((c) => c.notConfigured).length,
      fixtureProvider: { providerId: PROVIDER_ID, providerName: fixtureCardAEmpty.heading, status: 'Not connected', summary: fixtureCardAEmpty.summary, emptyState: fixtureCardAEmpty.empty },
      listScopeUserKeyIsA: true,
      listWorkspaceIsA: true,
      listConnections: 0,
      statusScopeUserKeyIsA: true,
      statusProviderConnected: false,
      domProviderIdsEqualApiProviderIds: true,
    };

    // Regression for the fixed UI defect: a signed-in non-owner account must
    // not issue the instance-owner-only GET /api/v1/plugins (403), and the
    // Installed tab must show the honest owner-managed note, not an error or
    // an install control it cannot use.
    assert.deepEqual(diagA.serverErrors, [], `A non-owner Plugins load issued no denied requests: ${diagA.serverErrors.join(' | ')}`);
    assert.deepEqual(diagA.consoleErrors, [], `A non-owner Plugins load logged no console errors: ${diagA.consoleErrors.join(' | ')}`);
    await pageA.locator('[data-plugin-tab="installed"]').click();
    await pageA.waitForSelector('[data-plugin-installed-owner-only]', { state: 'visible', timeout: 15000 });
    const installedTabText = (await pageA.locator('#v3-view').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(installedTabText, /Installed plugins are managed by the instance owner\./, 'non-owner Installed tab explains the owner-only boundary');
    assert.match(installedTabText, /This account can still manage its own OAuth provider connections from Connections\./);
    assert.equal(await pageA.locator('[data-plugin-create]').count(), 0, 'no owner-only Create plugin control for a non-owner');
    assert.equal(await pageA.locator('.plugins-note:has-text("could not be loaded")').count(), 0, 'no failed admin read error is shown');
    assert.equal(diagA.serverErrors.length, 0, 'switching to Installed issued no denied request');
    await shot(pageA, 'installed-owner-only');
    evidence.checks.installedTabNonOwner = {
      ownerOnlyNoteShown: true,
      createPluginControlCount: 0,
      failedAdminReadErrorCount: 0,
      deniedOwnerOnlyRequests: 0,
      ownerOnlyPluginsFetchSkipped: true,
    };
    await pageA.locator('[data-plugin-tab="connections"]').click();
    await waitForConnections(pageA);

    // =====================================================================
    // A1. A clicks Begin connect → real provider redirect/PKCE → callback.
    // =====================================================================
    loop.state.nextIdentity = PROVIDER_ACCOUNTS.a1;
    const beginCountBeforeA1 = observed.begins.length;
    const authorizeCountBeforeA1 = loop.state.authorizeCount;
    const tokenCountBeforeA1 = loop.state.tokenRequests.length;
    await pageA.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"] [data-plugin-connection-action="connect"]`).first().click();
    await pageA.waitForURL((u) => u.pathname === `/api/v1/plugins/connections/${PROVIDER_ID}/callback`, { timeout: 30000 });
    await pageA.waitForFunction(() => (document.querySelector('h1')?.textContent || '').includes('Account connected'), null, { timeout: 30000 });

    assert.equal(observed.begins.length, beginCountBeforeA1 + 1, 'the Begin connect click made exactly one real POST /begin');
    const beginA1 = observed.begins[observed.begins.length - 1];
    assert.equal(beginA1.status, 200);
    assert.equal(beginA1.ok, true);
    assert.equal(beginA1.authorizationUrlIsLoopback, true, 'authorizationUrl points at the gated loopback provider');
    assert.equal(beginA1.pkceChallengeMethod, 'S256');
    assert.equal(beginA1.stateLength, 43, 'PKCE state is a 43-char random value');
    assert.ok(beginA1.bindingCookieNames.includes('shall_plugin_connection_binding'), 'begin sets the narrow binding cookie');
    assert.equal(observed.beginBindings.some((b) => b.name === 'shall_plugin_connection_binding' && b.path === '/api/v1/plugins/connections' && 'httponly' in b && String(b.samesite).toLowerCase() === 'lax'), true, 'binding cookie is HttpOnly + SameSite=Lax + narrow Path');
    assert.equal(loop.state.authorizeCount, authorizeCountBeforeA1 + 1, 'the browser made exactly one real top-level authorize request');
    assert.equal(loop.state.authorizeRequests[loop.state.authorizeRequests.length - 1].code_challenge_method, 'S256');
    assert.equal(loop.state.tokenRequests.length, tokenCountBeforeA1 + 1, 'the runtime exchanged the code once');
    assert.equal(loop.state.tokenRequests[loop.state.tokenRequests.length - 1].hasVerifier, true, 'PKCE code_verifier was sent');
    assert.equal(loop.state.codes.size, 0, 'the provider consumed its single-use code');

    const a1CallbackUrl = pageA.url();
    const a1CallbackText = await pageA.locator('body').innerText();
    assert.match(a1CallbackText, /Connected — connected as Provider Account A-One\./);
    assert.equal(await pageA.title(), 'Account connected — Shall Control Center');
    const a1ReturnLink = pageA.getByRole('link', { name: 'Return to Shall Control Center' });
    assert.equal(await a1ReturnLink.count(), 1);
    const a1ReturnUrl = new URL(await a1ReturnLink.getAttribute('href'), base);
    assert.equal(a1ReturnUrl.pathname, '/v3');
    assert.equal(a1ReturnUrl.searchParams.get('view'), 'plugins');
    assert.equal(a1ReturnUrl.searchParams.get('pluginConnection'), 'return');
    assert.equal(a1ReturnUrl.searchParams.get('pluginConnectionProvider'), PROVIDER_ID);
    assert.equal(a1ReturnUrl.searchParams.get('workspaceId'), PRINCIPALS.a.workspaceId);
    await recordDomSample('a1-callback', pageA);
    noteAccountSecrets();
    for (const token of [...loop.state.issuedAccessTokens, ...loop.state.issuedRefreshTokens]) assert.equal(a1CallbackText.includes(token), false, 'callback text has no token');
    for (const secret of secrets) assert.equal(a1CallbackText.includes(secret), false, 'callback text has no seen secret value');

    await a1ReturnLink.click();
    await pageA.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && u.searchParams.get('view') === 'plugins'
        && !u.searchParams.has('pluginConnection') && !u.searchParams.has('pluginConnectionProvider');
    }, null, { timeout: 30000 });
    await pageA.waitForSelector('[data-plugin-connection-result="success"]', { state: 'visible', timeout: 30000 });
    await pageA.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && card.dataset.pluginConnectionStatus === 'connected'
        && card.querySelectorAll('[data-plugin-connection-account]').length === 1;
    }, PROVIDER_ID, { timeout: 30000 });

    const resultA1Text = (await pageA.locator('[data-plugin-connection-result]').first().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(resultA1Text, /Account connected for Fixture Provider UI OAuth Provider\./);
    const cardsA1 = await readConnections(pageA);
    const fixtureA1 = cardsA1.find((c) => c.providerId === PROVIDER_ID);
    assert.equal(fixtureA1.statusKind, 'connected');
    assert.equal(fixtureA1.accounts.length, 1);
    const accountA1 = fixtureA1.accounts[0];
    assert.equal(accountA1.status, 'connected');
    assert.match(accountA1.text, /Provider Account A-One/);
    assert.match(accountA1.text, /Connected/);
    assert.equal(accountA1.hasDefault, true, 'the first connected account is the default');
    assert.equal(accountA1.hasDisconnect, true);
    assert.equal(accountA1.hasMakeDefault, false);
    assert.match(fixtureA1.summary, /^1 connected · 0 limited · 0 reconnect required · 1 recorded$/);
    assert.match(accountA1.text, /2 useful capabilities/);
    assert.equal(await pageA.locator('[data-plugin-connection-default]').count(), 1, 'exactly one Default badge');

    const aListA1 = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListA1.status, 200);
    assert.equal(aListA1.body.scope.userKey, PRINCIPALS.a.userId);
    assert.equal(aListA1.body.connections.length, 1);
    const a1Record = aListA1.body.connections[0];
    assert.equal(a1Record.status, 'Connected');
    assert.equal(a1Record.isDefault, true);
    assert.equal(a1Record.scope.userKey, PRINCIPALS.a.userId, 'the connection record scope.userKey is A');
    assert.equal(a1Record.scope.workspaceId, PRINCIPALS.a.workspaceId);
    assert.equal(a1Record.account.displayName, PROVIDER_ACCOUNTS.a1.name);
    assert.equal(a1Record.account.subject, PROVIDER_ACCOUNTS.a1.sub);
    const a1ConnectionId = a1Record.id;
    assert.match(a1ConnectionId, /^conn_/);
    for (const token of [...loop.state.issuedAccessTokens, ...loop.state.issuedRefreshTokens]) {
      assert.equal(aListA1.text.includes(token), false, 'list API response never contains an issued token');
      assert.equal(aStatusEmpty.text.includes(token), false);
    }
    const aStatusA1 = await readStatusApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aStatusA1.status, 200);
    assert.equal(aStatusA1.body.scope.userKey, PRINCIPALS.a.userId);
    const fixtureStatusA1 = aStatusA1.body.providers.find((p) => p.providerId === PROVIDER_ID);
    assert.equal(fixtureStatusA1.connected, true);
    assert.equal(fixtureStatusA1.connectedCount, 1);

    // Vault: A's credential landed only in A's (userKey, providerId, channel) store.
    assert.ok(vaultEnv.calls.some((c) => c.userKey === PRINCIPALS.a.userId && c.providerId === PROVIDER_ID && c.channel === CHANNEL), 'vault factory received A userKey + provider + channel');
    assert.equal(vaultEnv.calls.some((c) => c.userKey === PRINCIPALS.b.userId), false, 'no B vault scope exists before B connects');
    const aVaultA1 = vaultEnv.vaultFor(PRINCIPALS.a.userId);
    assert.ok(await aVaultA1.getSecret(a1ConnectionId), 'A vault holds the A connection credential');
    assert.equal(await vaultEnv.vaultFor(PRINCIPALS.b.userId).getSecret(a1ConnectionId), null, 'B vault cannot read A credential by connection id');

    await showProvider(pageA);
    await shot(pageA, 'connected');
    await recordDomSample('a1-connected', pageA);
    evidence.checks.aConnect = {
      beginStatus: 200,
      authorizationUrlLoopback: true,
      pkceS256: true,
      stateLength: 43,
      bindingCookie: { name: 'shall_plugin_connection_binding', path: '/api/v1/plugins/connections', httpOnly: true, sameSite: 'Lax' },
      authorizeRequests: 1,
      tokenExchangeUsedVerifier: true,
      codeConsumed: true,
      callbackHeading: 'Account connected',
      callbackMessage: 'Connected — connected as Provider Account A-One.',
      returnLinkGoesToPluginsConnections: true,
      returnLinkHasWorkspaceA: true,
      uiResult: 'success',
      accountLabel: 'Provider Account A-One',
      accountStatus: 'Connected',
      defaultBadgeShown: true,
      connectAnotherOffered: true,
      listScopeUserKeyIsA: true,
      listConnectionScopeUserKeyIsA: true,
      listConnectionCount: 1,
      connectionIdIsOwn: true,
      listApiHasNoTokens: true,
      vaultCallsContainA: true,
      vaultCredentialStoredForA: true,
      vaultBReadsANull: true,
    };

    // =====================================================================
    // A2. A connects a second provider account → Make default → disconnect
    //     the default → remaining account's Make default restores default.
    // =====================================================================
    loop.state.nextIdentity = PROVIDER_ACCOUNTS.a2;
    const beginCountBeforeA2 = observed.begins.length;
    await pageA.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"] [data-plugin-connection-action="connect"]`).first().click();
    await pageA.waitForURL((u) => u.pathname === `/api/v1/plugins/connections/${PROVIDER_ID}/callback`, { timeout: 30000 });
    await pageA.waitForFunction(() => (document.querySelector('h1')?.textContent || '').includes('Account connected'), null, { timeout: 30000 });
    assert.equal(observed.begins.length, beginCountBeforeA2 + 1);
    assert.match(await pageA.locator('body').innerText(), /Connected — connected as Provider Account A-Two\./);
    await pageA.getByRole('link', { name: 'Return to Shall Control Center' }).click();
    await pageA.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && u.searchParams.get('view') === 'plugins' && !u.searchParams.has('pluginConnection');
    }, null, { timeout: 30000 });
    await pageA.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && card.querySelectorAll('[data-plugin-connection-account]').length === 2;
    }, PROVIDER_ID, { timeout: 30000 });
    await pageA.waitForSelector('[data-plugin-connection-result="success"]', { state: 'visible', timeout: 30000 });

    const aListA2 = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListA2.body.connections.length, 2);
    const a2Record = aListA2.body.connections.find((c) => c.account.displayName === PROVIDER_ACCOUNTS.a2.name);
    assert.ok(a2Record, 'A second connection record exists');
    const a2ConnectionId = a2Record.id;
    assert.notEqual(a1ConnectionId, a2ConnectionId);
    assert.equal(a2Record.scope.userKey, PRINCIPALS.a.userId);
    assert.equal(a2Record.isDefault, false, 'the existing default is kept when a second account connects');
    const a1StillDefault = aListA2.body.connections.find((c) => c.id === a1ConnectionId);
    assert.equal(a1StillDefault.isDefault, true);

    let cardsA2 = await readConnections(pageA);
    let accountsA2 = cardsA2.find((c) => c.providerId === PROVIDER_ID).accounts;
    assert.equal(accountsA2.length, 2);
    assert.equal(accountsA2.find((a) => a.id === a1ConnectionId).hasDefault, true);
    assert.equal(accountsA2.find((a) => a.id === a2ConnectionId).hasDefault, false);
    assert.equal(accountsA2.find((a) => a.id === a2ConnectionId).hasMakeDefault, true, 'non-default second account exposes Make default');
    await showProvider(pageA);
    await shot(pageA, 'a-two-accounts');

    // Make default → POST /default (real UI click).
    const defaultResponsePromise = pageA.waitForResponse((res) => res.url().endsWith(`/api/v1/plugins/connections/${a2ConnectionId}/default`) && res.request().method() === 'POST', { timeout: 30000 });
    await pageA.locator(`[data-plugin-connection-account][data-plugin-connection-id="${a2ConnectionId}"] [data-plugin-connection-action="default"]`).click();
    const defaultResponse = await defaultResponsePromise;
    assert.equal(defaultResponse.status(), 200);
    await pageA.waitForFunction(({ id, a2 }) => {
      const row2 = document.querySelector(`[data-plugin-connection-account][data-plugin-connection-id="${a2}"]`);
      const row1 = document.querySelector(`[data-plugin-connection-account][data-plugin-connection-id="${id}"]`);
      return Boolean(row1 && row2) && !row1.querySelector('[data-plugin-connection-default]') && Boolean(row2.querySelector('[data-plugin-connection-default]'));
    }, { id: a1ConnectionId, a2: a2ConnectionId }, { timeout: 30000 });
    const aListDefault = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListDefault.body.connections.find((c) => c.id === a2ConnectionId).isDefault, true, 'A2 is the new default in the API');
    assert.equal(aListDefault.body.connections.find((c) => c.id === a1ConnectionId).isDefault, false, 'A1 is no longer default');
    const defaultResultText = (await pageA.locator('[data-plugin-connection-result]').first().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(defaultResultText, /Default account updated\./);

    // Disconnect the current default A2 through the UI + native confirm.
    let confirmMessageA2 = '';
    pageA.once('dialog', async (dialog) => { confirmMessageA2 = dialog.message(); await dialog.accept(); });
    await pageA.locator(`[data-plugin-connection-account][data-plugin-connection-id="${a2ConnectionId}"] [data-plugin-connection-action="disconnect"]`).click();
    await pageA.waitForSelector('[data-plugin-connection-revocation]', { state: 'visible', timeout: 30000 });
    await pageA.waitForFunction(({ id, a2 }) => {
      const row2 = document.querySelector(`[data-plugin-connection-account][data-plugin-connection-id="${a2}"]`);
      const row1 = document.querySelector(`[data-plugin-connection-account][data-plugin-connection-id="${id}"]`);
      return Boolean(row1 && row2) && row2.dataset.pluginConnectionStatus === 'disconnected' && Boolean(row1.querySelector('[data-plugin-connection-action="default"]'));
    }, { id: a1ConnectionId, a2: a2ConnectionId }, { timeout: 30000 });
    assert.match(confirmMessageA2, /^Disconnect Provider Account A-Two from Fixture Provider UI OAuth Provider\?/);
    assert.match(confirmMessageA2, /This removes the stored credential from this device/);
    const revocationText = (await pageA.locator('[data-plugin-connection-revocation]').innerText()).replace(/\s+/g, ' ').trim();
    assert.match(revocationText, /Access at Fixture Provider UI OAuth Provider may still be active/);
    assert.match(revocationText, /The stored credential for Provider Account A-Two was removed from this device\./);
    assert.match(revocationText, /The runtime did not return revocation instructions|revoke this app's access/);
    const disconnectResultText = (await pageA.locator('[data-plugin-connection-result]').first().innerText()).replace(/\s+/g, ' ').trim();
    assert.match(disconnectResultText, /Disconnected locally\. Review the provider revocation instructions below\./);

    const aListAfterDisconnect = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListAfterDisconnect.body.connections.length, 2);
    const a2After = aListAfterDisconnect.body.connections.find((c) => c.id === a2ConnectionId);
    assert.equal(a2After.status, 'Disconnected');
    assert.equal(a2After.isDefault, false);
    assert.equal(aListAfterDisconnect.body.connections.find((c) => c.id === a1ConnectionId).status, 'Connected');
    assert.equal(aListAfterDisconnect.body.connections.find((c) => c.id === a1ConnectionId).isDefault, false, 'disconnecting the default clears default; no implicit promotion');
    assert.equal(aListAfterDisconnect.body.scope.userKey, PRINCIPALS.a.userId);
    assert.equal(await pageA.locator('[data-plugin-connection-default]').count(), 0, 'no Default badge after disconnecting the default');
    assert.equal(await vaultEnv.vaultFor(PRINCIPALS.a.userId).getSecret(a2ConnectionId), null, 'A2 credential removed from A vault');
    assert.ok(await vaultEnv.vaultFor(PRINCIPALS.a.userId).getSecret(a1ConnectionId), 'A1 credential remains in A vault');

    cardsA2 = await readConnections(pageA);
    const accountsAfterDisconnect = cardsA2.find((c) => c.providerId === PROVIDER_ID).accounts;
    assert.equal(accountsAfterDisconnect.length, 2, 'disconnected history row remains in the account list');
    const disconnectedRow = accountsAfterDisconnect.find((a) => a.id === a2ConnectionId);
    assert.equal(disconnectedRow.status, 'disconnected');
    assert.equal(disconnectedRow.hasDisconnect, false);
    assert.equal(disconnectedRow.hasDefault, false);
    assert.equal(accountsAfterDisconnect.find((a) => a.id === a1ConnectionId).hasMakeDefault, true, 'remaining connected account can be made default again');

    await scrollTop(pageA);
    await shot(pageA, 'disconnected');
    await showProvider(pageA);
    await shot(pageA, 'disconnected-account');
    await recordDomSample('a2-disconnected', pageA);

    // Make the remaining connected account A1 default again.
    const defaultA1ResponsePromise = pageA.waitForResponse((res) => res.url().endsWith(`/api/v1/plugins/connections/${a1ConnectionId}/default`) && res.request().method() === 'POST', { timeout: 30000 });
    await pageA.locator(`[data-plugin-connection-account][data-plugin-connection-id="${a1ConnectionId}"] [data-plugin-connection-action="default"]`).click();
    const defaultA1Response = await defaultA1ResponsePromise;
    assert.equal(defaultA1Response.status(), 200);
    await pageA.waitForFunction((id) => Boolean(document.querySelector(`[data-plugin-connection-account][data-plugin-connection-id="${id}"] [data-plugin-connection-default]`)), a1ConnectionId, { timeout: 30000 });
    const aListRestored = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListRestored.body.connections.find((c) => c.id === a1ConnectionId).isDefault, true, 'A1 is default again');
    assert.equal(aListRestored.body.connections.find((c) => c.id === a2ConnectionId).status, 'Disconnected');
    assert.equal(await pageA.locator('[data-plugin-connection-default]').count(), 1, 'exactly one Default badge restored');
    await recordDomSample('a1-default-restored', pageA);

    evidence.checks.aSecondDefaultDisconnect = {
      secondAccountLabel: 'Provider Account A-Two',
      twoAccountsRendered: true,
      secondAccountIdIsDistinct: true,
      defaultKeptOnFirstAfterSecondConnect: true,
      makeDefaultOfferedOnSecond: true,
      makeDefaultPostStatus: 200,
      defaultMovedToSecondInApi: true,
      defaultMovedToSecondInDom: true,
      defaultResultText: 'Default account updated.',
      confirmMessageMentionsAccountAndProvider: true,
      disconnectResultText: 'Disconnected locally. Review the provider revocation instructions below.',
      revocationInstructionsShown: true,
      disconnectedRowStatus: 'Disconnected',
      disconnectedRowHasNoActions: true,
      defaultClearedAfterDisconnectingDefault: true,
      remainingAccountOffersMakeDefault: true,
      a2CredentialRemovedFromAVault: true,
      a1CredentialRemainsInAVault: true,
      makeDefaultA1PostStatus: 200,
      a1DefaultRestoredInApiAndDom: true,
    };

    // =====================================================================
    // B. Browser context 2: a separate signed-in account B, own workspace.
    // =====================================================================
    contextB = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
    const pageB = await contextB.newPage();
    attachDiagnostics(pageB, diagB);
    await tryGoto(pageB, `${base}/v3`);
    await pageB.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    const landingB = (await pageB.locator('#v3-view h2').first().innerText()).trim();
    assert.match(landingB, /Sign in to open your workspace/);
    // Start the real sign-in from the page origin, then choose the second
    // verified loopback IdP user (test_user=1) exactly like a user picking B.
    const startedB = await pageB.evaluate(async () => {
      const res = await fetch('/api/v1/auth/google/start', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnTo: '/v3' }),
      });
      return { status: res.status, body: await res.json() };
    });
    assert.equal(startedB.status, 200, 'B auth start returned 200');
    const authUrlB = new URL(startedB.body.authorizationUrl);
    authUrlB.searchParams.set('test_user', '1');
    await tryGoto(pageB, authUrlB.toString());
    await pageB.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), USERS.b.name, { timeout: 30000 });
    await pageB.waitForFunction((ws) => new URL(location.href).searchParams.get('workspaceId') === ws, PRINCIPALS.b.workspaceId, { timeout: 30000 });
    await pageB.waitForFunction(() => Boolean(document.querySelector('#v3-input')), null, { timeout: 30000 });

    const meB = await pageB.evaluate(async () => (await fetch('/api/v1/auth/me')).json());
    assert.equal(meB.principal?.userId, PRINCIPALS.b.userId, 'signed-in B principal is its own userId');
    assert.equal(meB.isInstanceOwner, false);
    assert.equal(new URL(pageB.url()).searchParams.get('workspaceId'), PRINCIPALS.b.workspaceId, 'B lands in its own default workspace');
    assert.equal(await pageB.locator('#v3-sidebar-workspace').inputValue().catch(() => ''), PRINCIPALS.b.workspaceId, 'B sidebar selects B workspace');
    for (const cookie of await contextB.cookies()) noteSecret(cookie.value);
    const sessionCookieB = (await contextB.cookies(base)).find((c) => c.name === 'shall_web_session');
    assert.ok(sessionCookieB);
    assert.notEqual(sessionCookieB.value, sessionCookieA.value, 'A and B have separate sessions');
    assert.equal(sessionCookieB.httpOnly, true);

    const projectCreateB = await pageB.evaluate(async (workspaceId) => {
      const res = await fetch('/api/v1/projects', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ workspaceId, name: 'V64 Provider UI Account B Project' }),
      });
      return { status: res.status, body: await res.json() };
    }, PRINCIPALS.b.workspaceId);
    assert.equal(projectCreateB.status, 201, `B project create: ${JSON.stringify(projectCreateB.body)}`);
    const projectB = projectCreateB.body.project.id;
    assert.ok(projectB);

    await tryGoto(pageB, `${base}/v3?workspaceId=${encodeURIComponent(PRINCIPALS.b.workspaceId)}&experience=chat&view=chat&projectId=${encodeURIComponent(projectB)}`);
    await pageB.waitForSelector('#v3-input', { state: 'visible', timeout: 30000 });
    await pageB.locator('[data-sidebar-id="tool:plugins"]').click();
    await pageB.waitForFunction(() => new URLSearchParams(location.search).get('view') === 'plugins', null, { timeout: 15000 });
    await pageB.waitForSelector('[data-plugin-tab="connections"]', { state: 'visible', timeout: 30000 });
    await pageB.locator('[data-plugin-tab="connections"]').click();
    await waitForConnections(pageB);

    const cardsBEmpty = await readConnections(pageB);
    const fixtureBEmpty = cardsBEmpty.find((c) => c.providerId === PROVIDER_ID);
    assert.ok(fixtureBEmpty);
    assert.equal(fixtureBEmpty.statusKind, 'not-connected', 'B fixture provider is Not connected, independent of A');
    assert.equal(fixtureBEmpty.empty, true);
    assert.equal(fixtureBEmpty.accounts.length, 0);
    assert.match(fixtureBEmpty.summary, /^0 connected · 0 limited · 0 reconnect required · 0 recorded$/);

    const bListEmpty = await readListApi(pageB, PRINCIPALS.b.workspaceId);
    assert.equal(bListEmpty.status, 200);
    assert.equal(bListEmpty.body.scope.userKey, PRINCIPALS.b.userId, 'B list scope.userKey is B principal');
    assert.equal(bListEmpty.body.scope.workspaceId, PRINCIPALS.b.workspaceId);
    assert.deepEqual(bListEmpty.body.connections, [], 'B own workspace list is empty — A accounts are not visible');
    const bStatusEmpty = await readStatusApi(pageB, PRINCIPALS.b.workspaceId);
    assert.equal(bStatusEmpty.status, 200);
    assert.equal(bStatusEmpty.body.scope.userKey, PRINCIPALS.b.userId);
    assert.equal(bStatusEmpty.body.providers.find((p) => p.providerId === PROVIDER_ID).connected, false);
    assert.equal(bStatusEmpty.body.providers.every((p) => Number(p.connectionCount) === 0), true);
    assert.equal(bListEmpty.text.includes(a1ConnectionId), false, 'B own list has no A connection id');
    assert.equal(bListEmpty.text.includes(a2ConnectionId), false);
    assert.equal(bListEmpty.text.includes(PROVIDER_ACCOUNTS.a1.name), false, 'B own list has no A account label');

    const bDomContent = await pageB.content();
    assert.equal(bDomContent.includes(a1ConnectionId), false, 'B Connections DOM has no A connection id');
    assert.equal(bDomContent.includes(a2ConnectionId), false);
    assert.equal(bDomContent.includes(PROVIDER_ACCOUNTS.a1.name), false, 'B Connections DOM has no A account label');
    assert.equal(bDomContent.includes(PROVIDER_ACCOUNTS.a2.name), false);
    await recordDomSample('b-before-connect', pageB);
    await showProvider(pageB);
    await shot(pageB, 'b-empty');

    // B cannot read/status A's workspace; cannot disconnect/default A's record
    // in B's own workspace (not_found) or in A's workspace (w58 denial).
    const bListA = await listForContext(contextB, PRINCIPALS.a.workspaceId);
    deniedByWorkspaceAuthz(bListA, 'B list A workspace');
    const bStatusA = await contextApi(contextB, `/api/v1/plugins/connections/status?workspaceId=${encodeURIComponent(PRINCIPALS.a.workspaceId)}`);
    deniedByWorkspaceAuthz(bStatusA, 'B status A workspace');
    const bBeginA = await contextApi(contextB, `/api/v1/plugins/connections/${PROVIDER_ID}/begin`, {
      method: 'POST', data: { workspaceId: PRINCIPALS.a.workspaceId, returnTarget: { windowId: 'w-v64-b', route: '/v3' } },
    });
    deniedByWorkspaceAuthz(bBeginA, 'B begin in A workspace');
    const bDisconnectAOwn = await contextApi(contextB, `/api/v1/plugins/connections/${a1ConnectionId}/disconnect`, { method: 'POST', data: { workspaceId: PRINCIPALS.b.workspaceId } });
    assert.equal(bDisconnectAOwn.status, 404, `B disconnect A id in B workspace must be 404: ${JSON.stringify(bDisconnectAOwn.body)}`);
    assert.equal(bDisconnectAOwn.body?.error?.code ?? bDisconnectAOwn.body?.code, 'not_found');
    const bDisconnectAA = await contextApi(contextB, `/api/v1/plugins/connections/${a1ConnectionId}/disconnect`, { method: 'POST', data: { workspaceId: PRINCIPALS.a.workspaceId } });
    deniedByWorkspaceAuthz(bDisconnectAA, 'B disconnect A id in A workspace');
    const bDefaultAOwn = await contextApi(contextB, `/api/v1/plugins/connections/${a1ConnectionId}/default`, { method: 'POST', data: { workspaceId: PRINCIPALS.b.workspaceId } });
    assert.equal(bDefaultAOwn.status, 404, 'B default A id in B workspace must be 404');
    assert.equal(bDefaultAOwn.body?.error?.code ?? bDefaultAOwn.body?.code, 'not_found');
    const bDefaultAA = await contextApi(contextB, `/api/v1/plugins/connections/${a1ConnectionId}/default`, { method: 'POST', data: { workspaceId: PRINCIPALS.a.workspaceId } });
    deniedByWorkspaceAuthz(bDefaultAA, 'B default A id in A workspace');

    // A's account is intact after B's attempts.
    const aStillAfterBProbe = await listForContext(contextA, PRINCIPALS.a.workspaceId);
    assert.equal(aStillAfterBProbe.status, 200);
    assert.equal(aStillAfterBProbe.body.scope.userKey, PRINCIPALS.a.userId);
    assert.equal(aStillAfterBProbe.body.connections.find((c) => c.id === a1ConnectionId).status, 'Connected');
    assert.equal(aStillAfterBProbe.body.connections.find((c) => c.id === a1ConnectionId).isDefault, true);
    assert.equal(aStillAfterBProbe.body.connections.some((c) => c.id === a2ConnectionId && c.status === 'Disconnected'), true);
    assert.equal(aStillAfterBProbe.body.connections.length, 2, 'B attempts did not add/remove any A record');

    evidence.checks.bEmptyAndIsolation = {
      signedInNameShown: USERS.b.name,
      principalUserId: meB.principal.userId,
      workspaceId: PRINCIPALS.b.workspaceId,
      ownedProjectId: projectB,
      separateSessionCookie: true,
      listScopeUserKeyIsB: true,
      statusScopeUserKeyIsB: true,
      ownConnections: 0,
      providerConnected: false,
      domHasNoAIdOrLabel: true,
      bListAWorkspaceDeniedByAuthz: true,
      bStatusAWorkspaceDeniedByAuthz: true,
      bBeginAWorkspaceDeniedByAuthz: true,
      bDisconnectAInBOwnWorkspace: bDisconnectAOwn.status,
      bDisconnectAInAWorkspaceDeniedByAuthz: true,
      bDefaultAInBOwnWorkspace: bDefaultAOwn.status,
      bDefaultAInAWorkspaceDeniedByAuthz: true,
      aRecordIntactAfterBProbes: true,
    };

    // B connects its OWN provider account in B's own workspace via the UI.
    loop.state.nextIdentity = PROVIDER_ACCOUNTS.b1;
    const tokenCountBeforeB1 = loop.state.tokenRequests.length;
    await pageB.locator(`[data-plugin-connection-provider="${PROVIDER_ID}"] [data-plugin-connection-action="connect"]`).first().click();
    await pageB.waitForURL((u) => u.pathname === `/api/v1/plugins/connections/${PROVIDER_ID}/callback`, { timeout: 30000 });
    await pageB.waitForFunction(() => (document.querySelector('h1')?.textContent || '').includes('Account connected'), null, { timeout: 30000 });
    assert.equal(loop.state.tokenRequests.length, tokenCountBeforeB1 + 1, 'B token exchange is real and separate');
    assert.match(await pageB.locator('body').innerText(), /Connected — connected as Provider Account B-One\./);
    await pageB.getByRole('link', { name: 'Return to Shall Control Center' }).click();
    await pageB.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && u.searchParams.get('view') === 'plugins' && !u.searchParams.has('pluginConnection');
    }, null, { timeout: 30000 });
    await pageB.waitForSelector('[data-plugin-connection-result="success"]', { state: 'visible', timeout: 30000 });
    await pageB.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && card.dataset.pluginConnectionStatus === 'connected'
        && card.querySelectorAll('[data-plugin-connection-account]').length === 1;
    }, PROVIDER_ID, { timeout: 30000 });

    const cardsB1 = await readConnections(pageB);
    const fixtureB1 = cardsB1.find((c) => c.providerId === PROVIDER_ID);
    assert.equal(fixtureB1.accounts.length, 1);
    const accountB1 = fixtureB1.accounts[0];
    assert.match(accountB1.text, /Provider Account B-One/);
    assert.equal(accountB1.status, 'connected');
    assert.equal(accountB1.hasDefault, true);
    assert.equal(accountB1.hasDisconnect, true);

    const bListConnected = await readListApi(pageB, PRINCIPALS.b.workspaceId);
    assert.equal(bListConnected.status, 200);
    assert.equal(bListConnected.body.scope.userKey, PRINCIPALS.b.userId);
    assert.equal(bListConnected.body.scope.workspaceId, PRINCIPALS.b.workspaceId);
    assert.equal(bListConnected.body.connections.length, 1);
    const b1Record = bListConnected.body.connections[0];
    assert.equal(b1Record.scope.userKey, PRINCIPALS.b.userId, 'B connection record scope.userKey is B');
    assert.equal(b1Record.scope.workspaceId, PRINCIPALS.b.workspaceId);
    assert.equal(b1Record.account.displayName, PROVIDER_ACCOUNTS.b1.name);
    assert.equal(b1Record.isDefault, true);
    const b1ConnectionId = b1Record.id;
    assert.notEqual(b1ConnectionId, a1ConnectionId);
    assert.notEqual(b1ConnectionId, a2ConnectionId);
    const bStatusConnected = await readStatusApi(pageB, PRINCIPALS.b.workspaceId);
    assert.equal(bStatusConnected.body.scope.userKey, PRINCIPALS.b.userId);
    assert.equal(bStatusConnected.body.providers.find((p) => p.providerId === PROVIDER_ID).connectedCount, 1);
    assert.equal(bListConnected.text.includes(a1ConnectionId), false, 'B list still has no A connection id after its own connect');
    for (const token of [...loop.state.issuedAccessTokens, ...loop.state.issuedRefreshTokens]) {
      assert.equal(bListConnected.text.includes(token), false, 'B list API response has no token');
    }
    assert.ok(vaultEnv.calls.some((c) => c.userKey === PRINCIPALS.b.userId && c.providerId === PROVIDER_ID && c.channel === CHANNEL), 'vault factory received B userKey + provider + channel');
    const bVaultB1 = vaultEnv.vaultFor(PRINCIPALS.b.userId);
    assert.ok(await bVaultB1.getSecret(b1ConnectionId), 'B vault holds B credential');
    assert.equal(await bVaultB1.getSecret(a1ConnectionId), null, 'B vault cannot read A1 credential');
    assert.equal(await vaultEnv.vaultFor(PRINCIPALS.a.userId).getSecret(b1ConnectionId), null, 'A vault cannot read B credential');
    assert.ok(await vaultEnv.vaultFor(PRINCIPALS.a.userId).getSecret(a1ConnectionId), 'A vault still holds its own credential');
    assert.notEqual(
      JSON.stringify(vaultEnv.calls.find((c) => c.userKey === PRINCIPALS.a.userId)),
      JSON.stringify(vaultEnv.calls.find((c) => c.userKey === PRINCIPALS.b.userId)),
      'per-account vault scopes are distinct');

    await showProvider(pageB);
    await shot(pageB, 'b');
    await recordDomSample('b-connected', pageB);
    evidence.checks.bConnect = {
      callbackMessage: 'Connected — connected as Provider Account B-One.',
      uiAccountLabel: 'Provider Account B-One',
      uiAccountStatus: 'Connected',
      uiDefaultBadge: true,
      listScopeUserKeyIsB: true,
      listConnectionScopeUserKeyIsB: true,
      listConnectionCount: 1,
      distinctConnectionIdFromA: true,
      vaultCallsContainB: true,
      vaultCredentialStoredForB: true,
      vaultACannotReadB: true,
      vaultBCannotReadA: true,
      vaultScopesDistinct: true,
    };

    // =====================================================================
    // C. A re-loads Connections after B connected: still only A's own rows.
    // =====================================================================
    await tryGoto(pageA, `${base}/v3?workspaceId=${encodeURIComponent(PRINCIPALS.a.workspaceId)}&experience=chat&view=plugins&projectId=${encodeURIComponent(projectA)}`);
    await pageA.waitForSelector('[data-plugin-tab="connections"]', { state: 'visible', timeout: 30000 });
    if ((await pageA.locator('[data-plugin-tab="connections"]').getAttribute('aria-selected')) !== 'true') {
      await pageA.locator('[data-plugin-tab="connections"]').click();
    }
    await waitForConnections(pageA);
    await pageA.waitForFunction((id) => {
      const card = document.querySelector(`[data-plugin-connection-provider="${id}"]`);
      return Boolean(card) && card.dataset.pluginConnectionStatus === 'connected' && card.querySelectorAll('[data-plugin-connection-account]').length === 2;
    }, PROVIDER_ID, { timeout: 30000 });

    const cardsAAfterB = await readConnections(pageA);
    const fixtureAAfterB = cardsAAfterB.find((c) => c.providerId === PROVIDER_ID);
    const aIdsAfterB = fixtureAAfterB.accounts.map((a) => a.id).sort();
    assert.deepEqual(aIdsAfterB, [a1ConnectionId, a2ConnectionId].sort(), 'A DOM shows exactly its own two history rows — no B record');
    assert.equal(fixtureAAfterB.accounts.some((a) => a.id === b1ConnectionId), false);
    assert.equal(fixtureAAfterB.text.includes(PROVIDER_ACCOUNTS.b1.name), false, 'A DOM has no B account label');
    assert.equal(fixtureAAfterB.accounts.find((a) => a.id === a1ConnectionId).hasDefault, true, 'A1 still default for A');
    assert.equal(fixtureAAfterB.accounts.find((a) => a.id === a2ConnectionId).status, 'disconnected');
    assert.match(fixtureAAfterB.summary, /^1 connected · 0 limited · 0 reconnect required · 2 recorded$/, 'provider summary counts only A rows');
    const aDomAfterB = await pageA.content();
    assert.equal(aDomAfterB.includes(b1ConnectionId), false, 'A DOM contains no B connection id');
    assert.equal(aDomAfterB.includes(PROVIDER_ACCOUNTS.b1.name), false, 'A DOM contains no B provider label');

    const aListAfterB = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListAfterB.body.scope.userKey, PRINCIPALS.a.userId);
    assert.equal(aListAfterB.body.connections.length, 2, 'A list still has exactly its own 2 records');
    assert.deepEqual(aListAfterB.body.connections.map((c) => c.id).sort(), [a1ConnectionId, a2ConnectionId].sort());
    assert.equal(aListAfterB.text.includes(b1ConnectionId), false, 'A list has no B connection id');
    assert.equal(aListAfterB.text.includes(PROVIDER_ACCOUNTS.b1.name), false, 'A list has no B account label');
    const aStatusAfterB = await readStatusApi(pageA, PRINCIPALS.a.workspaceId);
    const fixtureStatusAfterB = aStatusAfterB.body.providers.find((p) => p.providerId === PROVIDER_ID);
    assert.equal(aStatusAfterB.body.scope.userKey, PRINCIPALS.a.userId);
    assert.equal(fixtureStatusAfterB.connectedCount, 1, 'A provider count stays 1 after B connected own account');
    assert.equal(fixtureStatusAfterB.connectionCount, 2, 'A provider recorded count stays 2');
    assert.equal(aStatusAfterB.text.includes(b1ConnectionId), false);

    // A likewise cannot see/disconnect B in B's workspace (w58) or own workspace (404).
    const aListB = await listForContext(contextA, PRINCIPALS.b.workspaceId);
    deniedByWorkspaceAuthz(aListB, 'A list B workspace');
    const aDisconnectBOwn = await contextApi(contextA, `/api/v1/plugins/connections/${b1ConnectionId}/disconnect`, { method: 'POST', data: { workspaceId: PRINCIPALS.a.workspaceId } });
    assert.equal(aDisconnectBOwn.status, 404, 'A disconnect B id in A workspace must be 404');
    const aDisconnectBA = await contextApi(contextA, `/api/v1/plugins/connections/${b1ConnectionId}/disconnect`, { method: 'POST', data: { workspaceId: PRINCIPALS.b.workspaceId } });
    deniedByWorkspaceAuthz(aDisconnectBA, 'A disconnect B id in B workspace');
    const bRecordStill = await listForContext(contextB, PRINCIPALS.b.workspaceId);
    assert.equal(bRecordStill.status, 200);
    assert.equal(bRecordStill.body.connections.length, 1);
    assert.equal(bRecordStill.body.connections[0].id, b1ConnectionId);
    assert.equal(bRecordStill.body.connections[0].status, 'Connected');
    assert.equal(bRecordStill.body.connections[0].isDefault, true);

    await showProvider(pageA);
    await shot(pageA, 'a-after-b');
    await recordDomSample('a-after-b', pageA);

    evidence.checks.aAfterB = {
      aOwnConnectionIds: [a1ConnectionId, a2ConnectionId],
      aUiAccountsAfterB: 2,
      aUiHasBRecord: false,
      aUiHasBLabel: false,
      aProviderSummary: fixtureAAfterB.summary,
      aStatusConnectedCount: 1,
      aStatusConnectionCount: 2,
      aListHasBId: false,
      aListHasBLabel: false,
      aListBWorkspaceDeniedByAuthz: true,
      aDisconnectBInAWorkspace: aDisconnectBOwn.status,
      aDisconnectBInBWorkspaceDeniedByAuthz: true,
      bRecordIntactAfterAProbes: true,
      aA1DefaultAfterB: true,
    };

    // =====================================================================
    // D. Secret hygiene over every captured DOM/storage/console sample.
    // =====================================================================
    noteAccountSecrets();
    const secretList = [...secrets];
    assert.ok(secretList.length >= 10, `the leak check knows the state, codes, tokens and cookies (got ${secretList.length})`);
    const leaked = { dom: [], local: [], session: [], cookie: [], console: [], pageErrors: [] };
    for (const sample of domSamples) {
      for (const secret of secretList) {
        if (sample.html.includes(secret)) leaked.dom.push(sample.label);
        if (sample.local.includes(secret)) leaked.local.push(sample.label);
        if (sample.session.includes(secret)) leaked.session.push(sample.label);
        if (sample.cookie.includes(secret)) leaked.cookie.push(sample.label);
      }
    }
    for (const bucket of [diagA, diagB]) {
      for (const secret of secretList) {
        if (bucket.consoleAll.some((text) => String(text).includes(secret))) leaked.console.push('console');
        if (bucket.pageErrors.some((text) => String(text).includes(secret))) leaked.pageErrors.push('pageerror');
      }
    }
    assert.deepEqual(leaked.dom, [], 'no secret value appears in any captured DOM');
    assert.deepEqual(leaked.local, [], 'no secret value appears in localStorage');
    assert.deepEqual(leaked.session, [], 'no secret value appears in sessionStorage');
    assert.deepEqual(leaked.cookie, [], 'no secret value appears in document.cookie');
    assert.deepEqual(leaked.console, [], 'no secret value appears in console text');
    assert.deepEqual(leaked.pageErrors, [], 'no secret value appears in page error text');
    for (const result of [aListEmpty, aListA1, aStatusA1, aListA2, aListAfterDisconnect, aListRestored, bListEmpty, bListConnected, bStatusConnected, aListAfterB, aStatusAfterB, aStillAfterBProbe, bRecordStill]) {
      for (const token of [...loop.state.issuedAccessTokens, ...loop.state.issuedRefreshTokens]) {
        assert.equal(result.text.includes(token), false, 'no API list/status response contains a raw token');
      }
      assert.equal(result.text.includes('accessToken'), false, 'API list/status responses have no accessToken field');
      assert.equal(result.text.includes('refreshToken'), false, 'API list/status responses have no refreshToken field');
    }
    // The A2 disconnect audit never returns a token either.
    const aListFinal = await readListApi(pageA, PRINCIPALS.a.workspaceId);
    assert.equal(aListFinal.text.includes(loop.state.issuedAccessTokens[0]), false);

    evidence.checks.secretHygiene = {
      secretValuesChecked: secretList.length,
      domSamples: domSamples.map((s) => s.label),
      domLeaks: 0, localStorageLeaks: 0, sessionStorageLeaks: 0, documentCookieLeaks: 0,
      consoleLeaks: 0, pageErrorLeaks: 0,
      issuedAccessTokens: loop.state.issuedAccessTokens.length,
      issuedRefreshTokens: loop.state.issuedRefreshTokens.length,
      issuedCodes: loop.state.issuedCodes.length,
      listStatusApiTokenFields: 0,
    };

    // =====================================================================
    // E. Console / HTTP accounting for both browser contexts.
    // =====================================================================
    const consoleAllZero = diagA.consoleErrors.length === 0 && diagA.pageErrors.length === 0
      && diagA.serverErrors.length === 0 && diagA.requestFailures.length === 0
      && diagB.consoleErrors.length === 0 && diagB.pageErrors.length === 0
      && diagB.serverErrors.length === 0 && diagB.requestFailures.length === 0;
    evidence.checks.console = {
      a: { consoleErrors: diagA.consoleErrors.slice(), pageErrors: diagA.pageErrors.slice(), serverErrors: diagA.serverErrors.slice(), requestFailures: diagA.requestFailures.slice() },
      b: { consoleErrors: diagB.consoleErrors.slice(), pageErrors: diagB.pageErrors.slice(), serverErrors: diagB.serverErrors.slice(), requestFailures: diagB.requestFailures.slice() },
      allZero: consoleAllZero,
      note: 'Both signed-in org-owner contexts complete the full flow with zero console errors, zero page errors, zero HTTP >=400 responses and zero failed requests (after the non-owner owner-only /api/v1/plugins skip fix).',
    };
    assert.deepEqual(diagA.pageErrors, [], `A page errors: ${diagA.pageErrors.join(' | ')}`);
    assert.deepEqual(diagB.pageErrors, [], `B page errors: ${diagB.pageErrors.join(' | ')}`);
    assert.deepEqual(diagA.consoleErrors, [], `A console errors: ${diagA.consoleErrors.join(' | ')}`);
    assert.deepEqual(diagB.consoleErrors, [], `B console errors: ${diagB.consoleErrors.join(' | ')}`);
    assert.deepEqual(diagA.serverErrors, [], `A HTTP >=400 responses: ${diagA.serverErrors.join(' | ')}`);
    assert.deepEqual(diagB.serverErrors, [], `B HTTP >=400 responses: ${diagB.serverErrors.join(' | ')}`);
    assert.deepEqual(diagA.requestFailures, [], `A failed requests: ${diagA.requestFailures.join(' | ')}`);
    assert.deepEqual(diagB.requestFailures, [], `B failed requests: ${diagB.requestFailures.join(' | ')}`);

    evidence.ok = true;
    t.diagnostic(`V64 provider UI live E2E ok — browser ${evidence.browser}; ${loop.state.issuedAccessTokens.length} real PKCE token exchanges; A connected 2/disconnected 1/default restored 1; B connected 1; A/B isolated; ${secretList.length} secret values checked; screenshots ${screenshots.length}`);
  } catch (error) {
    evidence.ok = false;
    evidence.error = {
      name: error?.name || 'Error',
      message: String(error?.message || error).replace(/\?[^\s)"']+/g, '?[redacted-query]'),
    };
    try {
      for (const [label, page] of [['A', contextA?.pages()[0]], ['B', contextB?.pages()[0]]]) {
        if (!page) continue;
        t.diagnostic(`failure page ${label}: url=${new URL(page.url()).pathname} title=${JSON.stringify(await page.title().catch(() => ''))} view=${JSON.stringify(((await page.locator('#v3-view').innerText({ timeout: 2000 }).catch(() => '')) || '').slice(0, 600))}`);
      }
      t.diagnostic(`failure page errors A=${JSON.stringify(diagA.pageErrors)} B=${JSON.stringify(diagB.pageErrors)}`);
      t.diagnostic(`failure console A=${JSON.stringify(diagA.consoleErrors).slice(0, 800)} B=${JSON.stringify(diagB.consoleErrors).slice(0, 800)}`);
      t.diagnostic(`failure http A=${JSON.stringify(diagA.serverErrors).slice(0, 800)} B=${JSON.stringify(diagB.serverErrors).slice(0, 800)}`);
      t.diagnostic(`failure requestFailures A=${JSON.stringify(diagA.requestFailures).slice(0, 500)} B=${JSON.stringify(diagB.requestFailures).slice(0, 500)}`);
      mkdirSync(screenshotDir, { recursive: true });
      const fp = contextA?.pages()[0];
      if (fp) await fp.screenshot({ path: join(screenshotDir, 'v64-provider-ui-live-e2e-failure.png') }).catch(() => {});
    } catch { /* diagnostics best-effort */ }
    throw error;
  } finally {
    try { writeEvidence(); } catch (writeError) { t.diagnostic(`evidence write skipped: ${writeError.message}`); }
    try { if (browser) await browser.close(); } catch { /* best effort */ }
    try { if (server) await new Promise((res) => { server.close(res); server.closeAllConnections?.(); }); } catch { /* best effort */ }
    try { runtime?.db?.close?.(); } catch { /* best effort */ }
    try { if (tempBase) rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});

// V6.5 A06 D3 — per-account plugin provider connections (w143).
//
// Real auth-gated createApp + a real temp SQLite file (full migrations) + the
// real loopback test IdP + the gated loopback OAuth provider seam. Two
// distinct org-owner accounts A and B (same tenant, each with its own
// organization/workspace) plus the linked instance owner O prove:
//   * A and B can begin/complete/list/default/disconnect their OWN provider
//     connection through the existing six routes;
//   * list/status need w58 workspace `read` for an explicit workspaceId;
//     begin/disconnect/default need w58 workspace `write`; an omitted
//     workspaceId keeps the caller's own default workspace;
//   * a read workspace share lets B list that workspace only with B's own
//     userKey (never A's records) and never write; a write share lets B
//     connect in A's workspace under B's own userKey, still invisible to A;
//   * B can never read, disconnect, default or complete A's connection /
//     attempt; the instance owner is scoped to its own principal userKey only;
//   * the Lax binding-cookie callback works per account and returns escaped
//     HTML with no state/code/token;
//   * credentials live only in the per-(userKey, providerId, channel) vault
//     (distinct disposable-Keychain services per account) and metadata
//     survives a restart in the existing 0600 scoped JSON store;
//   * legacy (auth unconfigured) behaviour is unchanged.
// No vendor network; tokens are synthetic loopback fixtures.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { createCredentialVault, createMemoryCredentialStore } from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { createMacosKeychainVault } from '../../../scripts/macos-keychain-vault.mjs';

const CLIENT_ID = '1234567890-w143account.apps.googleusercontent.com';
const CLIENT_SECRET = 'w143-account-providers-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43143/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const PROVIDER_ID = 'fixture-account';
const CHANNEL = 'shall-control-center-dev';
const BINDING_COOKIE = 'shall_plugin_connection_binding';
const ACCESS_TOKEN_PREFIX = 'fixture-loopback-access-token-';
const REFRESH_TOKEN_PREFIX = 'fixture-loopback-refresh-token-';
const SECURITY_BIN = '/usr/bin/security';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w143-owner', email: 'w143.owner@example.invalid', email_verified: true, name: 'W143 Instance Owner',
});
const USERS = Object.freeze({
  a: Object.freeze({ sub: 'google-sub-w143-a', email: 'w143.a@example.invalid', email_verified: true, name: 'W143 Account A' }),
  b: Object.freeze({ sub: 'google-sub-w143-b', email: 'w143.b@example.invalid', email_verified: true, name: 'W143 Account B' }),
});
const IDP_USERS = [OWNER_USER, USERS.a, USERS.b];

const ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_TEST_ONLY_IDP',
  'SHALL_PLUGIN_CONNECTION_TEST_PROVIDER', 'SHALL_PLUGIN_CONNECTION_TEST_DATA',
  'SHALL_PLUGIN_CONNECTION_FLOWS', 'SHALL_KEYCHAIN_CHANNEL', 'SHALL_STATE_DIR', 'SHALL_DATA_DIR',
  'SHALL_ALLOWED_HOSTS', 'SHALL_TRUSTED_ORIGINS',
];

async function withEnv(overrides, run) {
  const merged = { ...Object.fromEntries(ENV_KEYS.map((key) => [key, undefined])), ...overrides };
  const saved = {};
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

// ---------------------------------------------------------------------------
// Loopback auth IdP + loopback OAuth provider fixtures
// ---------------------------------------------------------------------------

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: IDP_USERS, issuer: ISSUER,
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

async function startOAuthProvider(t) {
  const state = {
    authorizeRequests: [], tokenRequests: [], codes: new Map(), tokens: new Map(),
    issued: [], counter: 0, nextSubject: null,
  };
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
          clientId: query.client_id ?? '', subject: state.nextSubject ?? `fixture-subject-${state.counter}`,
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
      const accessToken = `${ACCESS_TOKEN_PREFIX}${state.counter}`;
      const refreshToken = `${REFRESH_TOKEN_PREFIX}${state.counter}`;
      state.tokens.set(accessToken, { sub: pending.subject });
      state.issued.push({ subject: pending.subject, accessToken, refreshToken });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        token_type: 'Bearer', access_token: accessToken, refresh_token: refreshToken,
        expires_in: 3600, scope: pending.scope,
      }));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/userinfo') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      const info = state.tokens.get(token);
      if (!info) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid_token"}');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        sub: info.sub,
        preferred_username: `fixture-user-${info.sub}`,
        email: `${info.sub}@example.invalid`,
        name: `Fixture ${info.sub}`,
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

function descriptorFor(oauth) {
  return {
    providerId: PROVIDER_ID,
    displayName: 'Fixture Account Provider',
    clientId: 'fixture-account-public-client',
    authorizationEndpoint: `${oauth.origin}/authorize`,
    tokenEndpoint: `${oauth.origin}/token`,
    userinfoEndpoint: `${oauth.origin}/userinfo`,
    redirectUri: `${oauth.origin}/api/v1/plugins/connections/${PROVIDER_ID}/callback`,
    scopes: ['account.read', 'account.write'],
    capabilities: [
      { id: 'account.read', title: 'Read the loopback account', requiresScopes: ['account.read'] },
      { id: 'account.write', title: 'Write the loopback account', requiresScopes: ['account.write'] },
    ],
  };
}

function memoryVaultEnvironment() {
  const stores = new Map();
  const calls = [];
  const factory = (scope) => {
    calls.push({ ...scope });
    const key = JSON.stringify([scope.userKey, scope.providerId, scope.channel]);
    if (!stores.has(key)) stores.set(key, createMemoryCredentialStore());
    return createCredentialVault({ store: stores.get(key) });
  };
  const vaultFor = (userKey, providerId = PROVIDER_ID) =>
    createCredentialVault({ store: stores.get(JSON.stringify([userKey, providerId, CHANNEL])) });
  return { factory, calls, stores, vaultFor };
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (eq < 0 || pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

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

const get = (app, path, cookie) => api(app, 'GET', path, cookie);
const post = (app, path, cookie, body) => api(app, 'POST', path, cookie, body ?? {});

// w58 workspace denials are classified by the authorization core as 404
// authz/not-found (workspace resources carry no tenantScoped marker) or 403
// authz/forbidden depending on the row; both mean "denied by w58", never a
// handler not_found. Plugin connection handler `not_found` uses code not_found.
function assertAuthzDenied(res, label) {
  assert.ok([403, 404].includes(res.status),
    `${label}: expected 403/404, got ${res.status} ${res.text}`);
  assert.match(String(res.json?.code ?? ''), /^authz\//,
    `${label}: expected an authz/* code, got ${res.text}`);
}

async function signIn(app, testUser) {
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
      verifiedAt: new Date().toISOString(), method: 'w143-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w143-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w143-test-verified-identity' },
  });
}

// Two org owners A/B in the same tenant (own org + workspace) and the linked
// instance owner O. Everything below runs over the real HTTP API.
async function seedAccounts(runtime) {
  const db = runtime.db;
  const ownerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const tenantId = ownerRow.tenant_id;
  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id, key: 'w143-link-owner' });
  for (const key of ['a', 'b']) {
    const orgId = `o_w143_${key}`;
    const userId = `u_w143_${key}`;
    const workspaceId = `w_w143_${key}`;
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(orgId, tenantId, `W143 Org ${key.toUpperCase()}`);
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(userId, tenantId, USERS[key].email, USERS[key].name, 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(orgId, userId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(workspaceId, orgId, `W143 Workspace ${key.toUpperCase()}`);
    await linkIdentity(runtime, { subject: USERS[key].sub, ownerUserId: userId, key: `w143-link-${key}` });
  }
  const sessions = {
    owner: await signIn(runtime.app, 0),
    a: await signIn(runtime.app, 1),
    b: await signIn(runtime.app, 2),
  };
  const ctx = {};
  for (const key of ['owner', 'a', 'b']) {
    const session = sessions[key];
    const me = await get(runtime.app, '/api/v1/auth/me', session.cookie);
    assert.equal(me.status, 200, `${key}: auth/me failed: ${me.text}`);
    ctx[key] = {
      cookie: session.cookie,
      token: session.token,
      ...me.json.principal,
      isInstanceOwner: me.json.isInstanceOwner,
      workspaceId: key === 'owner' ? runtime.bootstrap.workspaceId : `w_w143_${key}`,
    };
  }
  assert.equal(ctx.owner.isInstanceOwner, true, 'only O is the instance owner');
  assert.equal(ctx.a.isInstanceOwner, false);
  assert.equal(ctx.b.isInstanceOwner, false);
  assert.equal(new Set([ctx.owner.accountId, ctx.a.accountId, ctx.b.accountId]).size, 3);
  assert.equal(ctx.a.tenantId, ctx.b.tenantId, 'A/B share the same tenant (tenant-only predicates must not explain isolation)');
  assert.equal(ctx.a.userId, 'u_w143_a');
  assert.equal(ctx.b.userId, 'u_w143_b');
  return ctx;
}

async function beginConnection(app, cookie, { workspaceId, body = {}, extraHeaders = {} } = {}) {
  const payload = {
    returnTarget: { windowId: 'w143-window', route: '/v3' },
    ...(workspaceId === undefined ? {} : { workspaceId }),
    ...body,
  };
  const result = await api(app, 'POST', `/api/v1/plugins/connections/${PROVIDER_ID}/begin`, cookie, payload, extraHeaders);
  if (result.status !== 200) return { ...result, state: null, binding: null };
  const url = new URL(result.json.authorizationUrl);
  return {
    ...result,
    state: url.searchParams.get('state'),
    url,
    binding: setCookieInfo(result.res, BINDING_COOKIE),
  };
}

async function authorizeAtProvider(authorizationUrl) {
  const url = new URL(authorizationUrl);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback provider authorize status ${response.status}`);
  const location = response.headers.get('location');
  assert.ok(location, 'loopback provider redirects to the runtime callback');
  return { state: url.searchParams.get('state'), location };
}

function readAllFiles(root) {
  const out = [];
  for (const name of readdirSync(root)) {
    const path = join(root, name);
    let st;
    try { st = statSync(path); } catch { continue; }
    if (!st.isFile()) continue;
    out.push({ name, text: readFileSync(path).toString('latin1') });
  }
  return out;
}

async function withAccountRuntime(t, { vaultFactory, extraOptions = {} }, run) {
  const idp = await startIdp();
  t.after(() => idp.close());
  const oauth = await startOAuthProvider(t);
  const descriptor = descriptorFor(oauth);
  const dir = mkdtempSync(join(tmpdir(), 'shall-w143-account-'));
  t.after(() => { rmSync(dir, { recursive: true, force: true }); });
  const options = {
    dbPath: join(dir, 'runtime.sqlite'),
    dataDir: dir,
    autoStartScheduler: false,
    authTestIdp: idp,
    pluginConnectionTestProvider: descriptor,
    pluginConnectionVaultFactory: vaultFactory,
    keychainChannel: CHANNEL,
    pluginHealthTimeoutMs: 50,
    pluginHealthCacheTtlMs: 0,
    ...extraOptions,
  };
  const env = {
    SHALL_GOOGLE_CLIENT_ID: idp.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1',
    SHALL_AUTH_TEST_DATA: '1',
    SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: '1',
    SHALL_PLUGIN_CONNECTION_TEST_DATA: '1',
  };
  return withEnv(env, async () => {
    const holder = { runtime: createApp(options) };
    try {
      return await run({ holder, idp, oauth, descriptor, dir, options });
    } finally {
      try { holder.runtime.db.close(); } catch { /* already closed by a reload */ }
    }
  });
}

// ---------------------------------------------------------------------------
// 1. Two accounts: loopback begin → binding-cookie HTML callback → isolation
// ---------------------------------------------------------------------------

test('V6.5 A06 D3: two accounts connect per-account through loopback IdP+provider; binding-cookie HTML callback; no cross-account read/revoke; reload', async (t) => {
  const vaultEnv = memoryVaultEnvironment();
  await withAccountRuntime(t, { vaultFactory: vaultEnv.factory }, async ({ holder, oauth, dir, options }) => {
    const ctx = await seedAccounts(holder.runtime);
    let app = holder.runtime.app;

    // ---- A begins in its own default workspace (no explicit workspaceId) ----
    oauth.state.nextSubject = 'fixture-a-subject';
    const aStart = await beginConnection(app, ctx.a.cookie);
    assert.equal(aStart.status, 200, aStart.text);
    assert.ok(aStart.state, 'begin returns a state inside the authorizationUrl');
    assert.ok(aStart.binding, 'begin sets the narrow binding cookie');
    const aBindingAttrs = new Map(aStart.binding.attributes.map((part) => {
      const eq = part.indexOf('=');
      return eq < 0 ? [part.toLowerCase(), ''] : [part.slice(0, eq).toLowerCase(), part.slice(eq + 1)];
    }));
    assert.equal(aBindingAttrs.get('path'), '/api/v1/plugins/connections');
    assert.equal(aBindingAttrs.get('httponly'), '');
    assert.equal(String(aBindingAttrs.get('samesite')).toLowerCase(), 'lax');
    assert.equal(aStart.text.includes(aStart.binding.value), false, 'begin JSON never echoes the raw binding cookie value');
    const aAuth = await authorizeAtProvider(aStart.json.authorizationUrl);

    // B's signed-in session cannot consume A's pending state (403, attempt untouched).
    const bStolen = await api(app, 'GET', aAuth.location, ctx.b.cookie);
    assert.equal(bStolen.status, 403, bStolen.text);
    assert.equal(bStolen.json.code, 'authz/forbidden');
    assert.equal(oauth.state.tokenRequests.length, 0, 'cross-account callback never reaches token exchange');

    // Real browser path: ONLY the Lax binding cookie (no Strict session), HTML.
    const aCb = await api(app, 'GET', aAuth.location, undefined, undefined,
      { cookie: `${BINDING_COOKIE}=${aStart.binding.value}`, accept: 'text/html,application/xhtml+xml' });
    assert.equal(aCb.status, 200, aCb.text);
    assert.match(aCb.headers.get('content-type') ?? '', /text\/html/);
    assert.match(aCb.text, /Account connected/);
    assert.match(aCb.text, /Return to Shall Control Center/);
    assert.equal(aCb.headers.get('cache-control'), 'no-store');
    assert.equal(oauth.state.tokenRequests.length, 1, 'binding-cookie callback completed one PKCE exchange');
    assert.equal(oauth.state.tokenRequests[0].hasVerifier, true);
    assert.equal(oauth.state.codes.size, 0, 'single-use authorization code consumed');
    const aIssued = oauth.state.issued.at(-1);
    assert.equal(aIssued.subject, 'fixture-a-subject');
    for (const forbidden of [aIssued.accessToken, aIssued.refreshToken, aStart.state, aStart.binding.value, 'fixture-loopback-code-']) {
      assert.equal(aCb.text.includes(forbidden), false, `HTML callback must not contain raw credential/code/state/cookie material (${forbidden.slice(0, 12)}…)`);
    }
    const cleared = setCookieInfo(aCb.res, BINDING_COOKIE);
    assert.ok(cleared && cleared.value === '', 'the callback clears the binding cookie');

    // ---- A's list/status are scoped to A's exact principal + workspace ----
    const aList = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.equal(aList.status, 200, aList.text);
    assert.equal(aList.json.scope.userKey, ctx.a.userId);
    assert.equal(aList.json.scope.workspaceId, ctx.a.workspaceId);
    assert.equal(aList.json.connections.length, 1);
    const aConn = aList.json.connections[0];
    assert.equal(aConn.status, 'Connected');
    assert.equal(aConn.scope.userKey, ctx.a.userId);
    assert.equal(aConn.scope.workspaceId, ctx.a.workspaceId);
    assert.equal(aConn.account.subject, 'fixture-a-subject');
    for (const forbidden of [aIssued.accessToken, aIssued.refreshToken]) {
      assert.equal(aList.text.includes(forbidden), false, 'list must never return tokens');
    }
    const aStatus = await get(app, '/api/v1/plugins/connections/status', ctx.a.cookie);
    assert.equal(aStatus.status, 200, aStatus.text);
    assert.equal(aStatus.json.scope.userKey, ctx.a.userId);
    const aProviderRow = aStatus.json.providers.find((row) => row.providerId === PROVIDER_ID);
    assert.equal(aProviderRow.status, 'Connected');
    assert.equal(aProviderRow.activeConnectionCount, 1);
    assert.equal(aStatus.text.includes('fixture-a-subject'), false, 'status carries no account identities');

    // A's credential bundle lives only in A's per-(userKey, providerId, channel) vault.
    const aVault = vaultEnv.vaultFor(ctx.a.userId);
    const aStored = await aVault.getSecret(aConn.id);
    assert.ok(aStored, 'A credential bundle exists in the A vault');
    assert.equal(aStored.accessToken, aIssued.accessToken);
    assert.equal(aStored.refreshToken, aIssued.refreshToken);
    assert.equal(await aVault.getSecret('conn_not_a_w143'), null);
    assert.equal(vaultEnv.stores.has(JSON.stringify([ctx.b.userId, PROVIDER_ID, CHANNEL])), false, 'B vault not created before B connects');
    assert.ok(vaultEnv.calls.some((call) => call.userKey === ctx.a.userId && call.providerId === PROVIDER_ID && call.channel === CHANNEL),
      'vault factory receives A userKey + channel');
    assert.ok(vaultEnv.calls.every((call) => typeof call.channel === 'string' && call.channel.length > 0), 'vault factory always receives a channel');

    // ---- B cannot read, disconnect, default or complete A's connection ----
    const bList0 = await get(app, '/api/v1/plugins/connections', ctx.b.cookie);
    assert.equal(bList0.status, 200, bList0.text);
    assert.equal(bList0.json.scope.userKey, ctx.b.userId);
    assert.equal(bList0.json.scope.workspaceId, ctx.b.workspaceId);
    assert.deepEqual(bList0.json.connections, [], 'B own scope has no A connection');
    assert.equal(bList0.text.includes(aConn.id), false);

    const aWorkspaceQuery = encodeURIComponent(ctx.a.workspaceId);
    const bForeignList = await get(app, `/api/v1/plugins/connections?workspaceId=${aWorkspaceQuery}`, ctx.b.cookie);
    assertAuthzDenied(bForeignList, 'B list in A workspace');
    const bForeignStatus = await get(app, `/api/v1/plugins/connections/status?workspaceId=${aWorkspaceQuery}`, ctx.b.cookie);
    assertAuthzDenied(bForeignStatus, 'B status in A workspace');

    const bDisconnectOwn = await post(app, `/api/v1/plugins/connections/${aConn.id}/disconnect`, ctx.b.cookie, {});
    assert.equal(bDisconnectOwn.status, 404, bDisconnectOwn.text);
    assert.equal(bDisconnectOwn.json.code, 'not_found');
    const bDisconnectForeign = await post(app, `/api/v1/plugins/connections/${aConn.id}/disconnect`, ctx.b.cookie,
      { workspaceId: ctx.a.workspaceId });
    assertAuthzDenied(bDisconnectForeign, 'B disconnect in A workspace');
    const bDefaultOwn = await post(app, `/api/v1/plugins/connections/${aConn.id}/default`, ctx.b.cookie, {});
    assert.equal(bDefaultOwn.status, 404);
    assert.equal(bDefaultOwn.json.code, 'not_found');
    const bDefaultForeign = await post(app, `/api/v1/plugins/connections/${aConn.id}/default`, ctx.b.cookie,
      { workspaceId: ctx.a.workspaceId });
    assertAuthzDenied(bDefaultForeign, 'B default in A workspace');
    const bBeginForeign = await beginConnection(app, ctx.b.cookie, { workspaceId: ctx.a.workspaceId });
    assertAuthzDenied(bBeginForeign, 'B begin in A workspace');

    // The instance owner is NOT a wildcard: own principal only, never A's record.
    const oList = await get(app, '/api/v1/plugins/connections', ctx.owner.cookie);
    assert.equal(oList.status, 200, oList.text);
    assert.equal(oList.json.scope.userKey, ctx.owner.userId);
    assert.deepEqual(oList.json.connections, [], 'instance owner does not see A/B connection records');
    assert.equal(oList.text.includes(aConn.id), false);
    const oDisconnect = await post(app, `/api/v1/plugins/connections/${aConn.id}/disconnect`, ctx.owner.cookie, {});
    assert.equal(oDisconnect.status, 404, oDisconnect.text);
    assert.equal(oDisconnect.json.code, 'not_found');
    const oDisconnectForeign = await post(app, `/api/v1/plugins/connections/${aConn.id}/disconnect`, ctx.owner.cookie,
      { workspaceId: ctx.a.workspaceId });
    assertAuthzDenied(oDisconnectForeign, 'owner disconnect in A workspace');

    // A's connection is untouched by all of the above.
    const aListStill = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.equal(aListStill.json.connections.length, 1);
    assert.equal(aListStill.json.connections[0].id, aConn.id);
    assert.equal(aListStill.json.connections[0].status, 'Connected');

    // ---- B connects its own account (session-cookie callback path) ----
    oauth.state.nextSubject = 'fixture-b-subject';
    const bStart = await beginConnection(app, ctx.b.cookie, { workspaceId: ctx.b.workspaceId });
    assert.equal(bStart.status, 200, bStart.text);
    const bAuth = await authorizeAtProvider(bStart.json.authorizationUrl);
    const bCb = await api(app, 'GET', bAuth.location, ctx.b.cookie);
    assert.equal(bCb.status, 200, bCb.text);
    assert.equal(bCb.json.ok, true);
    assert.equal(bCb.json.status, 'Connected');
    assert.equal(bCb.json.connection.account.subject, 'fixture-b-subject');
    assert.equal(bCb.json.connection.scope.userKey, ctx.b.userId);
    assert.equal(bCb.json.connection.scope.workspaceId, ctx.b.workspaceId);
    const bIssued = oauth.state.issued.at(-1);
    assert.equal(bIssued.subject, 'fixture-b-subject');
    assert.equal(bCb.text.includes(bIssued.accessToken), false, 'JSON callback never returns the access token');
    assert.equal(bCb.text.includes(bIssued.refreshToken), false);

    const bList1 = await get(app, '/api/v1/plugins/connections', ctx.b.cookie);
    assert.equal(bList1.status, 200, bList1.text);
    assert.equal(bList1.json.connections.length, 1);
    const bConn = bList1.json.connections[0];
    assert.equal(bConn.scope.userKey, ctx.b.userId);
    assert.notEqual(bConn.id, aConn.id);
    const aList2 = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.deepEqual(aList2.json.connections.map((c) => c.id), [aConn.id], 'A still sees only its own one connection');
    assert.equal(aList2.text.includes(bConn.id), false);
    assert.equal(bList1.text.includes(aConn.id), false);
    assert.equal(bList1.text.includes('fixture-a-subject'), false);

    // Vaults are per account: A cannot read B's credential and vice versa.
    const bVault = vaultEnv.vaultFor(ctx.b.userId);
    const bStored = await bVault.getSecret(bConn.id);
    assert.ok(bStored);
    assert.equal(bStored.accessToken, bIssued.accessToken);
    assert.equal(await bVault.getSecret(aConn.id), null, 'B vault cannot read A connection id');
    assert.equal(await aVault.getSecret(bConn.id), null, 'A vault cannot read B connection id');
    const userKeysSeen = new Set(vaultEnv.calls.map((call) => call.userKey));
    assert.ok(userKeysSeen.has(ctx.a.userId) && userKeysSeen.has(ctx.b.userId), 'vault scopes are distinct by principal userId');
    assert.equal(userKeysSeen.has(ctx.owner.userId), false, 'no vault was created for the owner (never connected)');

    // ---- metadata file: one 0600 JSON store, two keyed user scopes, no secrets ----
    const metadataPath = join(dir, 'plugin-connections.json');
    assert.equal(statSync(metadataPath).mode & 0o777, 0o600);
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8'));
    assert.equal(metadata.format, 'shall.plugin-connections.metadata');
    assert.equal(metadata.version, 1);
    const scopeKeys = metadata.scopes.map((scope) => `${scope.userKey}|${scope.workspaceId}|${scope.providerId}`).sort();
    assert.deepEqual(scopeKeys, [
      `${ctx.a.userId}|${ctx.a.workspaceId}|${PROVIDER_ID}`,
      `${ctx.b.userId}|${ctx.b.workspaceId}|${PROVIDER_ID}`,
    ].sort());
    for (const scope of metadata.scopes) {
      assert.equal(scope.state.connections.length, 1);
      assert.equal(scope.state.connections[0].scope.userKey, scope.userKey, 'each persisted record keeps its principal scope');
    }
    const forbiddenOnDisk = [aIssued.accessToken, aIssued.refreshToken, bIssued.accessToken, bIssued.refreshToken,
      aStart.state, bStart.state, aStart.binding.value, bStart.binding.value];
    for (const file of readAllFiles(dir)) {
      for (const forbidden of forbiddenOnDisk) {
        assert.equal(file.text.includes(forbidden), false, `${file.name} must not contain raw token/code/state/cookie material`);
      }
    }

    // ---- restart: hydrate metadata + reconcile the same stable vault ids ----
    holder.runtime.db.close();
    holder.runtime = createApp(options);
    app = holder.runtime.app;
    const aReload = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.equal(aReload.status, 200, aReload.text);
    assert.equal(aReload.json.connections.length, 1);
    assert.equal(aReload.json.connections[0].id, aConn.id, 'A connection id survives the restart');
    assert.equal(aReload.json.connections[0].account.subject, 'fixture-a-subject');
    assert.equal(aReload.json.connections[0].status, 'Connected', 'vault reconciliation finds the same credential');
    const bReload = await get(app, '/api/v1/plugins/connections', ctx.b.cookie);
    assert.equal(bReload.status, 200, bReload.text);
    assert.equal(bReload.json.connections.length, 1);
    assert.equal(bReload.json.connections[0].id, bConn.id, 'B connection id survives the restart');
    assert.equal(bReload.json.connections[0].account.subject, 'fixture-b-subject');
    assert.equal(aReload.text.includes(bConn.id), false, 'post-reload isolation: A sees only A');
    assert.equal(bReload.text.includes(aConn.id), false, 'post-reload isolation: B sees only B');

    // Default + disconnect routes still authorize the owner of the connection.
    const aDefault = await post(app, `/api/v1/plugins/connections/${aConn.id}/default`, ctx.a.cookie, {});
    assert.equal(aDefault.status, 200, aDefault.text);
    assert.equal(aDefault.json.ok, true);
    assert.equal(aDefault.json.connectionId, aConn.id);
    const bDefaultOnA = await post(app, `/api/v1/plugins/connections/${aConn.id}/default`, ctx.b.cookie, {});
    assert.equal(bDefaultOnA.status, 404, bDefaultOnA.text);
    assert.equal(bDefaultOnA.json.code, 'not_found');
    const aDisconnect = await post(app, `/api/v1/plugins/connections/${aConn.id}/disconnect`, ctx.a.cookie, {});
    assert.equal(aDisconnect.status, 200, aDisconnect.text);
    assert.equal(aDisconnect.json.localCredentialRemoved, true);
    assert.equal(await aVault.getSecret(aConn.id), null, 'A credential removed from A vault');
    assert.ok(await bVault.getSecret(bConn.id), 'B credential untouched by A disconnect');
    const aAfter = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.deepEqual(aAfter.json.connections, [], 'disconnected connection is excluded from the default list');
    const aHistory = await get(app, '/api/v1/plugins/connections?includeDisconnected=1', ctx.a.cookie);
    assert.equal(aHistory.json.connections.length, 1);
    assert.equal(aHistory.json.connections[0].status, 'Disconnected');
    const bAfter = await get(app, '/api/v1/plugins/connections', ctx.b.cookie);
    assert.equal(bAfter.json.connections.length, 1);
    assert.equal(bAfter.json.connections[0].id, bConn.id);
  });
});

// ---------------------------------------------------------------------------
// 2. Workspace share semantics: read vs write, own userKey only, revoke
// ---------------------------------------------------------------------------

test('V6.5 A06 D3: workspace read share lists only own scope, write share lets B connect in A workspace without exposing A records; revoke cancels binding callback', async (t) => {
  const vaultEnv = memoryVaultEnvironment();
  await withAccountRuntime(t, { vaultFactory: vaultEnv.factory }, async ({ holder, oauth }) => {
    const ctx = await seedAccounts(holder.runtime);
    const app = holder.runtime.app;

    // A connects in A's own workspace.
    oauth.state.nextSubject = 'fixture-share-a';
    const aStart = await beginConnection(app, ctx.a.cookie, { workspaceId: ctx.a.workspaceId });
    assert.equal(aStart.status, 200, aStart.text);
    const aAuth = await authorizeAtProvider(aStart.json.authorizationUrl);
    const aCb = await api(app, 'GET', aAuth.location, ctx.a.cookie);
    assert.equal(aCb.status, 200, aCb.text);
    const aConnId = aCb.json.connection.id;

    const bListA = () => get(app, `/api/v1/plugins/connections?workspaceId=${encodeURIComponent(ctx.a.workspaceId)}`, ctx.b.cookie);
    const bBeginA = () => beginConnection(app, ctx.b.cookie, { workspaceId: ctx.a.workspaceId });
    const bDisconnectA = (body) => post(app, `/api/v1/plugins/connections/${aConnId}/disconnect`, ctx.b.cookie, body);
    const bDefaultA = (body) => post(app, `/api/v1/plugins/connections/${aConnId}/default`, ctx.b.cookie, body);

    // Before any share: B has no w58 workspace access to A's workspace.
    assertAuthzDenied(await bListA(), 'B list in A workspace before share');
    assertAuthzDenied(await bBeginA(), 'B begin in A workspace before share');
    assertAuthzDenied(await bDisconnectA({ workspaceId: ctx.a.workspaceId }), 'B disconnect in A workspace before share');
    assertAuthzDenied(await bDefaultA({ workspaceId: ctx.a.workspaceId }), 'B default in A workspace before share');

    // ---- read-only workspace share ----
    const readShare = await post(app, '/api/v1/shares', ctx.a.cookie, {
      accountId: ctx.b.accountId, resourceType: 'workspace', resourceId: ctx.a.workspaceId, actions: ['read'],
    });
    assert.equal(readShare.status, 201, readShare.text);
    const readShareId = readShare.json.share.id;

    const bReadList = await bListA();
    assert.equal(bReadList.status, 200, bReadList.text);
    assert.equal(bReadList.json.scope.userKey, ctx.b.userId, 'even in A workspace the scope is B principal');
    assert.equal(bReadList.json.scope.workspaceId, ctx.a.workspaceId);
    assert.deepEqual(bReadList.json.connections, [], 'a read share does NOT expose A connection records');
    assert.equal(bReadList.text.includes(aConnId), false);
    assert.equal(bReadList.text.includes('fixture-share-a'), false);
    const bReadStatus = await get(app, `/api/v1/plugins/connections/status?workspaceId=${encodeURIComponent(ctx.a.workspaceId)}`, ctx.b.cookie);
    assert.equal(bReadStatus.status, 200, bReadStatus.text);
    assert.equal(bReadStatus.json.scope.userKey, ctx.b.userId);
    const bReadProvider = bReadStatus.json.providers.find((row) => row.providerId === PROVIDER_ID);
    assert.equal(bReadProvider.connectionCount, 0, 'B status does not count A connections');
    assert.equal(bReadProvider.connected, false);

    // Read share is not write: begin/disconnect/default are refused.
    assertAuthzDenied(await bBeginA(), 'B begin with only workspace read');
    assertAuthzDenied(await bDisconnectA({ workspaceId: ctx.a.workspaceId }), 'B disconnect with only workspace read');
    assertAuthzDenied(await bDefaultA({ workspaceId: ctx.a.workspaceId }), 'B default with only workspace read');

    // Revoke → the next request loses access immediately.
    const revokeRead = await post(app, `/api/v1/shares/${readShareId}/revoke`, ctx.a.cookie, { reason: 'w143 read share done' });
    assert.equal(revokeRead.status, 200, revokeRead.text);
    assertAuthzDenied(await bListA(), 'B list after read-share revoke');

    // ---- read+write workspace share ----
    const writeShare = await post(app, '/api/v1/shares', ctx.a.cookie, {
      accountId: ctx.b.accountId, resourceType: 'workspace', resourceId: ctx.a.workspaceId, actions: ['read', 'write'],
    });
    assert.equal(writeShare.status, 201, writeShare.text);
    const writeShareId = writeShare.json.share.id;

    const bWriteList = await bListA();
    assert.equal(bWriteList.status, 200, bWriteList.text);
    assert.deepEqual(bWriteList.json.connections, [], 'still B own scope only');

    oauth.state.nextSubject = 'fixture-share-b';
    const bStart = await bBeginA();
    assert.equal(bStart.status, 200, bStart.text);
    const bAuth = await authorizeAtProvider(bStart.json.authorizationUrl);
    const bStartCallback = await api(app, 'GET', bAuth.location, undefined, undefined,
      { cookie: `${BINDING_COOKIE}=${bStart.binding.value}`, accept: 'text/html' });
    assert.equal(bStartCallback.status, 200, bStartCallback.text);
    assert.match(bStartCallback.text, /Account connected/);
    const bIssued = oauth.state.issued.at(-1);

    const bInAWorkspace = await bListA();
    assert.equal(bInAWorkspace.status, 200, bInAWorkspace.text);
    assert.equal(bInAWorkspace.json.connections.length, 1);
    const bSharedConn = bInAWorkspace.json.connections[0];
    assert.equal(bSharedConn.scope.userKey, ctx.b.userId);
    assert.equal(bSharedConn.scope.workspaceId, ctx.a.workspaceId);
    assert.equal(bSharedConn.account.subject, 'fixture-share-b');
    assert.equal(bInAWorkspace.text.includes(aConnId), false, 'B list in shared workspace still excludes A record');
    assert.equal(bInAWorkspace.text.includes(bIssued.accessToken), false);

    // A (owner of the workspace) sees only A's record in the same workspace.
    const aInOwnWorkspace = await get(app, `/api/v1/plugins/connections?workspaceId=${encodeURIComponent(ctx.a.workspaceId)}`, ctx.a.cookie);
    assert.equal(aInOwnWorkspace.status, 200, aInOwnWorkspace.text);
    assert.deepEqual(aInOwnWorkspace.json.connections.map((c) => c.id), [aConnId],
      'A sees only its own connection even in the same workspace');
    assert.equal(aInOwnWorkspace.text.includes(bSharedConn.id), false);

    // Workspace write share does not grant control of another principal's record.
    const bAttemptDisconnectA = await bDisconnectA({ workspaceId: ctx.a.workspaceId });
    assert.equal(bAttemptDisconnectA.status, 404, bAttemptDisconnectA.text);
    assert.equal(bAttemptDisconnectA.json.code, 'not_found');
    const bAttemptDefaultA = await bDefaultA({ workspaceId: ctx.a.workspaceId });
    assert.equal(bAttemptDefaultA.status, 404);
    assert.equal(bAttemptDefaultA.json.code, 'not_found');
    const aAttemptDisconnectB = await post(app, `/api/v1/plugins/connections/${bSharedConn.id}/disconnect`, ctx.a.cookie,
      { workspaceId: ctx.a.workspaceId });
    assert.equal(aAttemptDisconnectB.status, 404, aAttemptDisconnectB.text);
    assert.equal(aAttemptDisconnectB.json.code, 'not_found');
    const aStill = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.deepEqual(aStill.json.connections.map((c) => c.id), [aConnId]);
    const bStill = await bListA();
    assert.deepEqual(bStill.json.connections.map((c) => c.id), [bSharedConn.id]);

    // ---- revoking a share cancels an in-flight binding-cookie callback ----
    oauth.state.nextSubject = 'fixture-share-b-second';
    const pending = await bBeginA();
    assert.equal(pending.status, 200, pending.text);
    const pendingAuth = await authorizeAtProvider(pending.json.authorizationUrl);
    const tokenCountBefore = oauth.state.tokenRequests.length;
    const revokeWrite = await post(app, `/api/v1/shares/${writeShareId}/revoke`, ctx.a.cookie, { reason: 'w143 write share done' });
    assert.equal(revokeWrite.status, 200, revokeWrite.text);
    const cancelled = await api(app, 'GET', pendingAuth.location, undefined, undefined,
      { cookie: `${BINDING_COOKIE}=${pending.binding.value}`, accept: 'text/html' });
    assert.equal(cancelled.status, 401, cancelled.text);
    assert.equal(cancelled.json.code, 'auth/not-signed-in');
    assert.equal(oauth.state.tokenRequests.length, tokenCountBefore, 'revoked workspace write never reaches verification');

    // Re-granting write lets the SAME live attempt complete (admission re-checked live).
    const reShare = await post(app, '/api/v1/shares', ctx.a.cookie, {
      accountId: ctx.b.accountId, resourceType: 'workspace', resourceId: ctx.a.workspaceId, actions: ['read', 'write'],
    });
    assert.equal(reShare.status, 201, reShare.text);
    const resumed = await api(app, 'GET', pendingAuth.location, undefined, undefined,
      { cookie: `${BINDING_COOKIE}=${pending.binding.value}`, accept: 'text/html' });
    assert.equal(resumed.status, 200, resumed.text);
    assert.match(resumed.text, /Account connected/);
    assert.equal(oauth.state.tokenRequests.length, tokenCountBefore + 1);

    // After another revoke B loses the shared workspace but keeps its own data.
    const revokeAgain = await post(app, `/api/v1/shares/${reShare.json.share.id}/revoke`, ctx.a.cookie, { reason: 'w143 done' });
    assert.equal(revokeAgain.status, 200, revokeAgain.text);
    assertAuthzDenied(await bListA(), 'B list after write-share revoke');
    const bOwnAfterRevoke = await get(app, '/api/v1/plugins/connections', ctx.b.cookie);
    assert.equal(bOwnAfterRevoke.status, 200, bOwnAfterRevoke.text);
    assert.equal(bOwnAfterRevoke.json.scope.workspaceId, ctx.b.workspaceId);
    assert.equal(bOwnAfterRevoke.text.includes(bSharedConn.id), false,
      'a connection in the no-longer-shared workspace is not visible without workspace access');

    // A's own record is still intact after all share churn.
    const aFinal = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    assert.deepEqual(aFinal.json.connections.map((c) => c.id), [aConnId]);
  });
});

// ---------------------------------------------------------------------------
// 3. Disposable macOS Keychain: distinct service per userKey + channel
// ---------------------------------------------------------------------------

function keychainSkipReason() {
  if (process.platform !== 'darwin') return 'macOS Keychain integration runs only on darwin';
  if (!existsSync(SECURITY_BIN)) return '/usr/bin/security is unavailable';
  if (existsSync('/usr/bin/swiftc')) {
    const probe = spawnSync('/usr/bin/swiftc', ['--version'], { encoding: 'utf8', timeout: 20_000 });
    return probe.status === 0 ? false : 'swiftc is not runnable';
  }
  const found = spawnSync('/usr/bin/xcrun', ['--find', 'swiftc'], { encoding: 'utf8', timeout: 20_000 });
  if (found.status === 0 && found.stdout.trim()) return false;
  return 'swiftc was not found (needed to build the Keychain helper)';
}

const KEYCHAIN_SKIP = keychainSkipReason();

test('V6.5 A06 D3: two accounts use distinct disposable-Keychain services by userKey + channel and cannot read each other', { skip: KEYCHAIN_SKIP }, async (t) => {
  const keyDir = mkdtempSync(join(tmpdir(), 'shall-w143-keychain-'));
  const keychainPath = join(keyDir, 'disposable.keychain-db');
  const password = randomBytes(24).toString('base64url');
  const security = (args) => spawnSync(SECURITY_BIN, args, { encoding: 'utf8', timeout: 30_000 });
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    try { security(['delete-keychain', keychainPath]); } finally { rmSync(keyDir, { recursive: true, force: true }); }
  };
  t.after(cleanup);
  const before = security(['list-keychains', '-d', 'user']);
  assert.equal(before.status, 0);
  assert.equal(security(['create-keychain', '-p', password, keychainPath]).status, 0);
  assert.equal(security(['unlock-keychain', '-p', password, keychainPath]).status, 0);

  const calls = [];
  const vaultFactory = (scope) => {
    calls.push({ ...scope });
    return createMacosKeychainVault({
      userKey: scope.userKey, providerId: scope.providerId, channel: scope.channel, keychainPath,
    });
  };
  await withAccountRuntime(t, { vaultFactory }, async ({ holder, oauth }) => {
    const ctx = await seedAccounts(holder.runtime);
    const app = holder.runtime.app;

    // A completes via the Lax binding-cookie HTML callback path.
    oauth.state.nextSubject = 'fixture-kc-a';
    const aStart = await beginConnection(app, ctx.a.cookie);
    assert.equal(aStart.status, 200, aStart.text);
    const aAuth = await authorizeAtProvider(aStart.json.authorizationUrl);
    const aCb = await api(app, 'GET', aAuth.location, undefined, undefined,
      { cookie: `${BINDING_COOKIE}=${aStart.binding.value}`, accept: 'text/html' });
    assert.equal(aCb.status, 200, aCb.text);
    // B completes via its own Strict session cookie.
    oauth.state.nextSubject = 'fixture-kc-b';
    const bStart = await beginConnection(app, ctx.b.cookie);
    assert.equal(bStart.status, 200, bStart.text);
    const bAuth = await authorizeAtProvider(bStart.json.authorizationUrl);
    const bCb = await api(app, 'GET', bAuth.location, ctx.b.cookie);
    assert.equal(bCb.status, 200, bCb.text);

    const aList = await get(app, '/api/v1/plugins/connections', ctx.a.cookie);
    const bList = await get(app, '/api/v1/plugins/connections', ctx.b.cookie);
    assert.equal(aList.json.connections.length, 1);
    assert.equal(bList.json.connections.length, 1);
    const aConnId = aList.json.connections[0].id;
    const bConnId = bList.json.connections[0].id;
    const aIssued = oauth.state.issued.find((entry) => entry.subject === 'fixture-kc-a');
    const bIssued = oauth.state.issued.find((entry) => entry.subject === 'fixture-kc-b');
    assert.ok(aIssued && bIssued);

    // The injected factory received distinct principal userKeys + one channel.
    const aCall = calls.find((call) => call.userKey === ctx.a.userId);
    const bCall = calls.find((call) => call.userKey === ctx.b.userId);
    assert.ok(aCall && bCall, 'vault factory was called with both principal userKeys');
    assert.equal(aCall.channel, CHANNEL);
    assert.equal(bCall.channel, CHANNEL);
    assert.notEqual(aCall.userKey, bCall.userKey);
    assert.equal(calls.some((call) => call.userKey === ctx.owner.userId), false, 'owner never connected');

    const aVault = createMacosKeychainVault({ userKey: ctx.a.userId, providerId: PROVIDER_ID, channel: CHANNEL, keychainPath });
    const bVault = createMacosKeychainVault({ userKey: ctx.b.userId, providerId: PROVIDER_ID, channel: CHANNEL, keychainPath });
    const aService = aVault.describe().service;
    const bService = bVault.describe().service;
    assert.equal(aVault.describe().backend, 'macos-keychain');
    assert.equal(aVault.describe().persistent, true);
    assert.equal(aVault.describe().channel, CHANNEL);
    assert.match(aService, /shall-control-center-dev/);
    assert.ok(aService.includes(ctx.a.userId));
    assert.notEqual(aService, bService, 'two accounts use distinct Keychain services');
    assert.ok(bService.includes(ctx.b.userId));

    // Each account's credential is readable only by its own vault.
    const aStored = await aVault.getSecret(aConnId);
    const bStored = await bVault.getSecret(bConnId);
    assert.equal(aStored.accessToken, aIssued.accessToken);
    assert.equal(bStored.accessToken, bIssued.accessToken);
    assert.equal(await aVault.getSecret(bConnId), null, 'A vault cannot read B connection');
    assert.equal(await bVault.getSecret(aConnId), null, 'B vault cannot read A connection');

    // The SAME connection id in both accounts is two distinct Keychain items.
    await aVault.putSecret('conn_w143_shared_id', { accessToken: 'fixture-kc-a-same-id' });
    await bVault.putSecret('conn_w143_shared_id', { accessToken: 'fixture-kc-b-same-id' });
    assert.equal((await aVault.getSecret('conn_w143_shared_id')).accessToken, 'fixture-kc-a-same-id');
    assert.equal((await bVault.getSecret('conn_w143_shared_id')).accessToken, 'fixture-kc-b-same-id');

    // Disconnecting A removes only A's item.
    const aDisconnect = await post(app, `/api/v1/plugins/connections/${aConnId}/disconnect`, ctx.a.cookie, {});
    assert.equal(aDisconnect.status, 200, aDisconnect.text);
    assert.equal(await aVault.getSecret(aConnId), null);
    assert.equal((await bVault.getSecret(bConnId)).accessToken, bIssued.accessToken);
    assert.equal((await aVault.getSecret('conn_w143_shared_id')).accessToken, 'fixture-kc-a-same-id',
      'A disconnect touched only its own connection id');
    assert.equal((await bVault.getSecret('conn_w143_shared_id')).accessToken, 'fixture-kc-b-same-id');

    // The user's login-keychain search list was never changed.
    const after = security(['list-keychains', '-d', 'user']);
    assert.equal(after.status, 0);
    assert.equal(after.stdout, before.stdout);
  });
  cleanup();
});

// ---------------------------------------------------------------------------
// 4. Legacy (auth unconfigured) remains bootstrap-owner-scoped
// ---------------------------------------------------------------------------

test('V6.5 A06 D3: legacy unconfigured runtime keeps the bootstrap-owner scope and works without any session', async (t) => {
  const oauth = await startOAuthProvider(t);
  const descriptor = descriptorFor(oauth);
  await withEnv({ SHALL_PLUGIN_CONNECTION_TEST_PROVIDER: '1', SHALL_PLUGIN_CONNECTION_TEST_DATA: '1' }, async () => {
    const vaultEnv = memoryVaultEnvironment();
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false,
      pluginConnectionTestProvider: descriptor,
      pluginConnectionVaultFactory: vaultEnv.factory,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try {
      const status = await get(runtime.app, '/api/v1/plugins/connections/status');
      assert.equal(status.status, 200, status.text);
      assert.equal(status.json.scope.userKey, runtime.bootstrap.owner.id);
      assert.equal(status.json.scope.workspaceId, runtime.bootstrap.workspaceId);
      oauth.state.nextSubject = 'fixture-legacy-subject';
      const started = await beginConnection(runtime.app);
      assert.equal(started.status, 200, started.text);
      const auth = await authorizeAtProvider(started.json.authorizationUrl);
      // No session and no binding cookie: the legacy runtime has no auth gate.
      const completed = await api(runtime.app, 'GET', auth.location);
      assert.equal(completed.status, 200, completed.text);
      assert.equal(completed.json.status, 'Connected');
      assert.equal(completed.json.connection.scope.userKey, runtime.bootstrap.owner.id);
      assert.equal(completed.json.connection.account.subject, 'fixture-legacy-subject');
      const list = await get(runtime.app, '/api/v1/plugins/connections');
      assert.equal(list.status, 200, list.text);
      assert.equal(list.json.scope.userKey, runtime.bootstrap.owner.id);
      assert.equal(list.json.connections.length, 1);
      const issued = oauth.state.issued.at(-1);
      assert.equal(list.text.includes(issued.accessToken), false);
    } finally {
      runtime.db.close();
    }
  });
});

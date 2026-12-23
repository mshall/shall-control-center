// V7.1 / V10 P1-06 / SW-542 / G2 / R05 — INDEPENDENT VALIDATION of the WIRED
// owner-only GET /api/v1/plugins/health route in the real local-runtime app.
//
// Validation only: this file edits no source. It boots the REAL createApp with
// a temp SQLite FILE through all 68 real migrations + a temp dataDir, the gated
// loopback test IdP and real first-party sessions (instance owner + a linked
// signed-in non-owner), plus a REAL plugin-connections.json written by the
// runtime's own begin/callback routes. The store is then synthetically edited
// (expired / revoked / reauth / missing / invalid expiry) and re-hydrated by a
// reboot through the real store path. No vendor network, credential, browser,
// real owner data or source edit is involved.
//
// Requirements exercised:
//   - owner GET 200 before /api/v1/plugins/:id; 40 catalog rows, 7/8/25 kinds
//   - canonical Verified only with valid future expiry + verified identity
//   - expired / revoked / reauth / missing / invalid expiry are never Verified
//   - live verification (dated catalog snapshot, explicit receipts, empty) is
//     honest and separate from the canonical connection state
//   - provenance counts reconcile; every reply is cache-control: no-store
//   - signed-out 401, signed-in non-owner 403 authz/route-not-wired
//   - POST/PUT/PATCH/DELETE/HEAD -> 405 Allow: GET
//   - userKey/ownerId/accountId spoofing ignored; foreign workspace 404
//   - source read-only: business DB content + connection-store bytes unchanged
//   - no network, no local health probe/spawn, no vault reconcile
//   - route order: /api/v1/plugins/:id still serves an installed plugin
//   - wire scrub: a persisted token/path never reaches the reply
//   - negative controls: route shadowing, pure canonical states, leak detector

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { derivePluginConnectionState } from '../../../packages/shall-product/src/pluginConnectionState.js';
import { CATALOG_ENTRIES, toPluginManifest } from '../../../packages/shall-plugins/src/catalog.js';
import {
  PROVIDER_FLOW_CONFIGS, configureProviderFlow,
} from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import {
  CONNECTION_STORE_FILENAME, readConnectionStoreFile, writeConnectionStoreFile,
} from '../../../packages/shall-plugins/src/connection-store.js';
import {
  createCredentialVault, createMemoryCredentialStore,
} from '../../../packages/shall-plugins/src/secure-store-contract.js';
import { createCatalogAdapters, LOCAL_IDS } from '../../../packages/shall-plugins/src/adapters.js';
import { PLUGIN_HEALTH_ADAPTER_LIMITATIONS } from '../src/pluginHealthAdapter.js';
import {
  PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA,
  PLUGIN_HEALTH_ROUTE_LIMITATIONS,
  PLUGIN_HEALTH_ROUTE_PATH,
  PLUGIN_HEALTH_ROUTE_SCHEMA,
  PLUGIN_HEALTH_ROUTE_VERSION,
  registerPluginHealthRoute,
  scrubWireText,
} from '../src/pluginHealthRoute.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_PATH = resolve(HERE, '../src/app.js');
const WIRING_PATH = resolve(HERE, '../src/v7PluginHealthWiring.js');
const ROUTE_PATH = resolve(HERE, '../src/pluginHealthRoute.js');

const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const HOUR = 60 * 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

// Built at runtime so this file contains no credential-shaped literal.
const SYNTHETIC_TOKEN = ['ghp_', 'W542SyntheticPluginHealthToken0123456789'].join('');
const SYNTHETIC_PATH = '/Users/w542-synthetic/private/plugin-health/connection.json';
const LEAK_NEEDLES = Object.freeze([
  SYNTHETIC_TOKEN, 'ghp_', '/Users/', 'w542-synthetic', 'connection.json',
]);
const leakScan = (text) => LEAK_NEEDLES.filter((needle) => text.includes(needle));

const CLIENT_ID = '1234567890-w542test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w542', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-5421', email: 'w542-owner@example.invalid', email_verified: true,
  name: 'W542 Owner', picture: 'https://example.invalid/w542-owner.png',
});
const NONOWNER_USER = Object.freeze({
  sub: 'google-sub-nonowner-5422', email: 'w542-nonowner@example.invalid', email_verified: true,
  name: 'W542 Nonowner', picture: 'https://example.invalid/w542-nonowner.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

// The six OAuth providers whose real connections are seeded and then edited.
const FLOW_IDS = Object.freeze(['github', 'gitlab', 'slack', 'dropbox', 'linear', 'gmail']);
const NONOWNER_ID = 'u_w542_nonowner';
const OWNER_OTHER_WORKSPACE = 'w_w542_owner_other';
const FOREIGN_TENANT = 't_w542_foreign';
const FOREIGN_ORG = 'o_w542_foreign';
const FOREIGN_WORKSPACE = 'w_w542_foreign';
const FOREIGN_SCOPE_USER = 'u_w542_foreign_scope';
const FOREIGN_SCOPE_WORKSPACE = 'w_w542_foreign_scope';
const FOREIGN_CONNECTION_ID = 'conn_w542foreignscope0001';
const ATTACKER = 'ATTACKER_W542';

const EXPECTED_KIND_COUNTS = Object.freeze({
  'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
  declared: 0, 'not-implemented': 0, unknown: 0,
});
// From the hydrated 6-record matrix below (verified github, expired gitlab,
// revoked slack, reauth_required dropbox, unknown linear+gmail, 2 unconfigured
// OAuth flows -> configuration-required, 25 credential-gated, 7 local unknown).
const EXPECTED_STATE_COUNTS = Object.freeze({
  available: 0, enabled: 0, connected: 0, verified: 1, limited: 0,
  expired: 3, 'configuration-required': 27, unavailable: 0, unknown: 9,
});
const DEFAULT_SNAPSHOT_IDS = Object.freeze(['docker', 'git', 'playwright', 'sqlite', 'ollama']);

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
      verifiedAt: new Date().toISOString(), method: 'w542-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w542-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w542-synthetic-test-identity' },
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

/** Digest real tables; callers exclude (or select only) the session table. */
function tableSnapshot(db, { exclude = [], only = null } = {}) {
  const skip = new Set(exclude);
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((row) => row.name)
    .filter((name) => (only === null ? !skip.has(name) : only.includes(name)));
  const out = {};
  for (const name of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all();
    out[name] = {
      count: rows.length,
      sha256: sha256(JSON.stringify(rows.map((row) => JSON.stringify(row)).sort())),
    };
  }
  return out;
}

function storeSnapshot(path) {
  const bytes = readFileSync(path);
  const stat = statSync(path);
  return {
    sha256: sha256(bytes),
    size: stat.size,
    mode: stat.mode & 0o777,
    mtimeMs: stat.mtimeMs,
    json: JSON.parse(bytes.toString('utf8')),
  };
}

let savedEnv = null;
let previousTestIdp;
let provider = null;
let tempDir = null;
let baseOptions = null;
let ctx = null;
let pluginProbeCalls = 0;
const vaultCalls = { get: 0, set: 0, delete: 0 };
const setup = {};

/**
 * Boot one real runtime on the shared temp DB/dataDir/store and mint fresh
 * first-party sessions for the linked owner and the linked signed-in non-owner.
 */
async function bootApp(overrides = {}) {
  const runtime = createApp({ ...baseOptions, ...overrides });
  const owner = await signIn(runtime.app);
  const nonowner = await signIn(runtime.app, { params: { test_user: '1' } });
  return {
    runtime, app: runtime.app, db: runtime.db, owner, nonowner,
    ownerApi: clientFor(runtime.app, owner.cookie),
    nonownerApi: clientFor(runtime.app, nonowner.cookie),
  };
}

function closeRuntime(runtimeContext) {
  try { runtimeContext?.runtime?.db?.close(); } catch { /* already closed */ }
}

function buildSyntheticReceipts() {
  const entry = CATALOG_ENTRIES.find((item) => item.id === 'git');
  assert.ok(entry, 'catalog entry git must exist');
  const actionId = entry.primaryAction ?? (Array.isArray(entry.actions) ? entry.actions[0]?.id : null);
  assert.ok(actionId, 'git catalog entry must declare an action');
  const valid = {
    id: 'w542-explicit-receipt:git',
    integrationId: 'git',
    actionId,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: iso(NOW - 60_000),
    evidence: `Synthetic w542 evidence (not a vendor measurement) ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`,
    source: 'w542-explicit-synthetic',
  };
  const fixture = {
    id: 'w542-explicit-receipt:fixture',
    integrationId: 'git',
    actionId,
    kind: 'live',
    live: true,
    outcome: 'passed',
    verifiedAt: iso(NOW - 60_000),
    evidence: 'Synthetic w542 fixture that must never count',
    source: 'w542-fixture',
    fixture: true,
  };
  return { valid, fixture };
}

before(async () => {
  savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;

  // ---- loopback test IdP + temp dir + temp SQLite file -------------------
  process.env.SHALL_TEST_ONLY_IDP = '1';
  provider = await startLoopbackTestIdentityProvider({
    clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
    users: [OWNER_USER, NONOWNER_USER], issuer: ISSUER,
  });
  if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
  else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
  Object.assign(process.env, AUTH_ENV);

  tempDir = mkdtempSync(join(tmpdir(), 'shall-w542-p106-'));
  const dbPath = join(tempDir, 'runtime.sqlite');
  const storePath = join(tempDir, CONNECTION_STORE_FILENAME);

  // Counting memory vault store: proves the health route reads no credential.
  const memoryStore = createMemoryCredentialStore();
  const countingStore = {
    backend: memoryStore.backend,
    persistent: memoryStore.persistent,
    get size() { return memoryStore.size; },
    keys: () => memoryStore.keys(),
    clear: () => memoryStore.clear(),
    async get(key) { vaultCalls.get += 1; return memoryStore.get(key); },
    async set(key, value) { vaultCalls.set += 1; return memoryStore.set(key, value); },
    async delete(key) { vaultCalls.delete += 1; return memoryStore.delete(key); },
  };

  // Real catalog adapters with a counting local healthCheck wrapper: if the
  // health route triggered a local probe/spawn, this counter would move.
  const adapters = createCatalogAdapters();
  const countingAdapters = adapters.map((adapter) => (LOCAL_IDS.has(adapter.id)
    ? { ...adapter, healthCheck: async (...args) => { pluginProbeCalls += 1; return adapter.healthCheck(...args); } }
    : adapter));

  const flows = FLOW_IDS.map((id) => configureProviderFlow(PROVIDER_FLOW_CONFIGS[id], {
    clientId: `w542-public-client-${id}`,
    redirectUri: `http://localhost/api/v1/plugins/connections/${id}/callback`,
  }));
  const verify = {};
  for (const id of FLOW_IDS) {
    verify[id] = async ({ flow }) => ({
      identity: {
        subject: `w542-${id}-subject`, displayName: `W542 ${id} Account`, username: `w542-${id}`,
      },
      grantedScopes: [...flow.scopes.requested],
      credentials: { accessToken: `w542-fixture-${id}-access`, refreshToken: `w542-fixture-${id}-refresh` },
      expiresIn: 3600,
    });
  }

  baseOptions = {
    dbPath, dataDir: tempDir, autoStartScheduler: false, authTestIdp: provider,
    v7Now: () => NOW, v7HostResourceFacts: () => ({}), v7WatchdogTickMs: 0,
    pluginConnectionFlows: flows, pluginConnectionNow: () => NOW, pluginConnectionVerify: verify,
    pluginConnectionVaultFactory: () => createCredentialVault({ store: countingStore }),
    pluginAdapters: countingAdapters,
  };

  // ---- seed runtime: real bootstrap, identity links, real connections ----
  const seed = createApp(baseOptions);
  try {
    await linkIdentity(seed, { subject: OWNER_USER.sub });
    const db = seed.db;
    const ownerId = seed.bootstrap.owner.id;
    const workspaceId = seed.bootstrap.workspaceId;
    const tenantId = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(ownerId).tenant_id;
    const orgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(workspaceId).org_id;
    setup.ownerId = ownerId;
    setup.workspaceId = workspaceId;
    setup.tenantId = tenantId;
    setup.orgId = orgId;

    // Linked signed-in non-owner: same org, not the instance-owner account.
    db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run(NONOWNER_ID, tenantId, NONOWNER_USER.email, 'W542 Nonowner', 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(orgId, NONOWNER_ID, 'org_owner');
    await linkIdentity(seed, { subject: NONOWNER_USER.sub, ownerUserId: NONOWNER_ID });

    // A second workspace inside the owner's tenant (valid explicit scope, no
    // connections) and a genuinely foreign-tenant workspace.
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(OWNER_OTHER_WORKSPACE, orgId, 'W542 Second Workspace');
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
      .run(FOREIGN_TENANT, 'w542-foreign-tenant', 'W542 Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(FOREIGN_ORG, FOREIGN_TENANT, 'W542 Foreign Org');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(FOREIGN_WORKSPACE, FOREIGN_ORG, 'W542 Foreign Workspace');

    const owner = await signIn(seed.app);
    const ownerApi = clientFor(seed.app, owner.cookie);

    // A real installed catalog plugin, persisted in the temp DB.
    const install = await ownerApi.post('/api/v1/plugins/install', {
      manifest: toPluginManifest('git'), source: 'catalog',
    });
    assert.equal(install.status, 201, `install git manifest failed: ${install.text.slice(0, 300)}`);

    // Six real persisted connections via the REAL begin + callback routes.
    for (const id of FLOW_IDS) {
      const started = await ownerApi.post(`/api/v1/plugins/connections/${id}/begin`, {
        returnTarget: { windowId: 'w542-plugin-health-validation' }, workspaceId,
      });
      assert.equal(started.status, 200, `begin ${id} failed: ${started.text.slice(0, 300)}`);
      const state = new URL(started.body.authorizationUrl).searchParams.get('state');
      assert.ok(state, `begin ${id} returned a state`);
      const callback = await seed.app.request(
        `http://localhost/api/v1/plugins/connections/${id}/callback?code=w542-fixture-code&state=${encodeURIComponent(state)}`,
        { headers: { cookie: owner.cookie } },
      );
      const cbText = await callback.text();
      assert.equal(callback.status, 200, `callback ${id} failed: ${cbText.slice(0, 300)}`);
    }
    setup.seededConnectionCount = FLOW_IDS.length;
  } finally {
    seed.db.close();
  }

  // ---- synthetic state matrix written to the REAL metadata store ---------
  const loaded = readConnectionStoreFile(storePath);
  assert.equal(loaded.ok, true, 'the runtime-written connection store must be readable');
  const document = loaded.state;
  assert.equal(document.scopes.length, 6, 'six owner-scope connections were persisted');
  const scopeOf = (providerId) => {
    const entry = document.scopes.find((item) => item.providerId === providerId);
    assert.ok(entry, `persisted scope for ${providerId}`);
    assert.equal(entry.state.connections.length, 1, `one persisted ${providerId} connection`);
    return entry;
  };
  const recordOf = (providerId) => scopeOf(providerId).state.connections[0];

  // A verified record in a DIFFERENT user/workspace scope: it must never be
  // selected for the owner's scoped health GET (provenance rawRecords stays 6).
  const foreignScope = structuredClone(scopeOf('github'));
  foreignScope.userKey = FOREIGN_SCOPE_USER;
  foreignScope.workspaceId = FOREIGN_SCOPE_WORKSPACE;
  foreignScope.state.connections[0].id = FOREIGN_CONNECTION_ID;
  foreignScope.state.connections[0].scope = {
    userKey: FOREIGN_SCOPE_USER, workspaceId: FOREIGN_SCOPE_WORKSPACE,
  };
  foreignScope.state.connections[0].account = {
    subject: 'w542-foreign-scope-subject', username: 'w542-foreign-scope',
    displayName: 'W542 Foreign Scope Account',
  };
  foreignScope.state.connections[0].credentialExpiresAt = iso(NOW + 3 * HOUR);
  document.scopes.push(foreignScope);

  // github: valid future expiry + verified identity -> Verified (only one).
  // Its persisted account label also carries a token + path that must be
  // scrubbed before the wire (hidden token/path check).
  const github = recordOf('github');
  github.credentialExpiresAt = iso(NOW + HOUR);
  github.account.displayName = `W542 github Account ${SYNTHETIC_TOKEN} ${SYNTHETIC_PATH}`;
  // gitlab: explicit expiry in the past -> expired / credential_expired.
  recordOf('gitlab').credentialExpiresAt = iso(NOW - HOUR);
  // slack: revocation marker wins even with a future expiry + identity.
  Object.assign(recordOf('slack'), {
    status: 'Reconnect required', needsReconnect: true, credentialState: 'expired',
    errorCode: 'credential_revoked', credentialExpiresAt: iso(NOW + 2 * HOUR),
  });
  // dropbox: reconnect requirement with a future expiry -> reauth_required.
  Object.assign(recordOf('dropbox'), {
    status: 'Reconnect required', needsReconnect: true, credentialState: 'expired',
    errorCode: 'reconnect_required', credentialExpiresAt: iso(NOW + 2 * HOUR),
  });
  // linear: identity verified, no expiry -> Unknown (credential_expiry_missing).
  recordOf('linear').credentialExpiresAt = null;
  // gmail: invalid expiry text -> hydration drops it -> Unknown, never Verified.
  recordOf('gmail').credentialExpiresAt = 'not-a-date';

  writeConnectionStoreFile(storePath, document);
  setup.storePath = storePath;
  setup.dbPath = dbPath;

  // ---- reboot: the real hydrate-from-store path --------------------------
  ctx = await bootApp();
  ctx.storePath = storePath;
  ctx.ownerId = setup.ownerId;
  ctx.workspaceId = setup.workspaceId;
  ctx.tenantId = setup.tenantId;
  ctx.orgId = setup.orgId;
});

after(async () => {
  closeRuntime(ctx);
  ctx = null;
  try { if (tempDir) rmSync(tempDir, { recursive: true, force: true }); } catch { /* best effort */ }
  try { await provider?.close?.(); } catch { /* best effort */ }
  if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
  else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  if (savedEnv) for (const [key, value] of savedEnv) process.env[key] = value;
});

// ---------------------------------------------------------------------------
// 1. Fixture: real temp createApp SQLite through 68 migrations + dataDir
// ---------------------------------------------------------------------------

test('SW-542 fixture boots the real createApp on a temp SQLite file through all 68 migrations + temp dataDir, with a hydrated synthetic store', () => {
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 68,
    'all 68 real migrations applied');
  assert.equal(CATALOG_ENTRIES.length, 40, 'the real merged catalog has 40 entries');
  assert.ok(existsSync(setup.dbPath), 'the temp SQLite database file exists');
  assert.notEqual(setup.dbPath, ':memory:', 'the temp DB is a real FILE');
  assert.equal(dirname(setup.dbPath), tempDir, 'the DB file lives under the temp dataDir');
  assert.equal(dirname(setup.storePath), tempDir, 'the store file lives under the temp dataDir');
  assert.ok(statSync(tempDir).isDirectory(), 'temp dataDir exists');
  assert.ok(resolve(tempDir).includes('shall-w542-p106-'), 'temp dataDir is the mkdtemp fixture dir');

  // The persisted runtime state: installed plugin row + the seeded store.
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM plugins WHERE id = 'git'").get().c, 1,
    'the real installed git plugin row persisted through the reboot');
  const stored = readConnectionStoreFile(setup.storePath);
  assert.equal(stored.ok, true);
  assert.equal(stored.state.scopes.length, 7,
    'six owner-scope hydrated records + one foreign-scope record in the real store');
  assert.equal(stored.state.scopes.filter((scope) => scope.userKey === ctx.ownerId).length, 6);
  assert.equal(stored.state.scopes.filter((scope) => scope.userKey === FOREIGN_SCOPE_USER).length, 1);
});

// ---------------------------------------------------------------------------
// 2. Owner GET: 200, route order, 40 rows 7/8/25, no-store, scrub
// ---------------------------------------------------------------------------

test('SW-542 owner GET returns the wired 200 report before /:id: 40 rows in catalog order, 7/8/25 kinds, no-store, scrubbed', async () => {
  const res = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(res.status, 200, `owner GET failed: ${res.text.slice(0, 500)}`);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = res.body;

  assert.equal(body.ok, true);
  assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
  assert.equal(body.version, PLUGIN_HEALTH_ROUTE_VERSION);
  assert.equal(body.readOnly, true);
  assert.equal(body.asOf, NOW_ISO, 'asOf is the single injected v7Now instant');
  assert.deepEqual(body.adapter, { schema: 'shall.pluginHealthAdapter.v1', version: 1 });
  assert.deepEqual(body.scope, { workspaceId: ctx.workspaceId },
    'only the validated server-derived workspaceId is echoed');
  assert.equal('userKey' in body.scope, false);
  assert.equal('input' in body, false, 'raw adapter input/sources are never on the wire');

  // 40 real catalog rows in real catalog order; implementation kinds 7/8/25.
  assert.equal(body.report.rows.length, 40);
  assert.equal(body.report.catalogCount, 40);
  assert.equal(body.report.summary.total, 40);
  assert.equal(body.report.summary.invalidCatalogEntries, 0);
  assert.equal(body.report.schemaVersion, 1);
  assert.equal(body.report.kind, 'shall.plugin-health');
  assert.equal(body.report.asOf, NOW_ISO);
  assert.equal(body.canonical.asOf, NOW_ISO);
  assert.equal(body.provenance.asOf, NOW_ISO);
  assert.deepEqual(body.report.rows.map((row) => row.id), CATALOG_ENTRIES.map((entry) => entry.id));
  assert.deepEqual(body.report.summary.implementationCounts, EXPECTED_KIND_COUNTS);
  const counted = { 'local-adapter': 0, 'oauth-flow': 0, 'credential-gated': 0 };
  for (const row of body.report.rows) counted[row.implementation.kind] += 1;
  assert.deepEqual(counted, { 'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25 });

  // Route order: the aggregate route won, and /api/v1/plugins/:id still works.
  const installed = await ctx.ownerApi.get('/api/v1/plugins/git');
  assert.equal(installed.status, 200, installed.text.slice(0, 200));
  assert.equal(installed.body.id, 'git');
  const missing = await ctx.ownerApi.get('/api/v1/plugins/not-a-plugin-w542');
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error, 'plugin not found');
  assert.equal(body.error, undefined, 'health was not captured by the :id route');

  // Hidden token/path: the persisted account displayName carried a synthetic
  // token + /Users path; neither may reach the response text or headers.
  assert.deepEqual(leakScan(res.text), [], 'no synthetic token/path in the health reply');
  const headerText = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\n');
  assert.deepEqual(leakScan(headerText), [], 'no synthetic token/path in the response headers');
  assert.equal(res.text.includes(tempDir), false, 'temp dataDir path must not be echoed');
  assert.equal(res.text.includes('runtime.sqlite'), false);
  assert.equal(res.text.includes('plugin-connections.json'), false);
  assert.ok(res.text.includes('[path redacted]'), 'the persisted path was scrubbed to a marker');
  assert.ok(res.text.includes('[redacted]'), 'the persisted token was scrubbed to a marker');

  // Scaffolding the handler must not echo the owner user key either.
  assert.equal(res.text.includes(ctx.ownerId), false, 'owner userKey is not echoed');
});

// ---------------------------------------------------------------------------
// 3. Canonical honesty matrix from the real hydrated store
// ---------------------------------------------------------------------------

test('SW-542 canonical Verified only for valid future expiry + verified identity; expired/revoked/reauth/missing/invalid are never Verified', async () => {
  const res = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(res.status, 200);
  const body = res.body;
  const provider = (id) => body.canonical.providers.find((item) => item.providerId === id);
  const row = (id) => body.report.rows.find((item) => item.id === id);

  const matrix = [
    { id: 'github', canonical: 'verified', reason: 'identity_verified', row: 'verified', expiry: 'valid' },
    { id: 'gitlab', canonical: 'expired', reason: 'credential_expired', row: 'expired', expiry: 'expired' },
    { id: 'slack', canonical: 'revoked', reason: 'credential_revoked', row: 'expired', expiry: 'valid' },
    { id: 'dropbox', canonical: 'reauth_required', reason: 'reconnect_required', row: 'expired', expiry: 'valid' },
    { id: 'linear', canonical: 'unknown', reason: 'credential_expiry_missing', row: 'unknown', expiry: 'missing' },
    { id: 'gmail', canonical: 'unknown', reason: 'credential_expiry_missing', row: 'unknown', expiry: 'missing' },
  ];
  for (const expected of matrix) {
    const canonical = provider(expected.id);
    assert.ok(canonical, `canonical provider ${expected.id} present`);
    assert.equal(canonical.basis, 'connection');
    assert.equal(canonical.state, expected.canonical, `${expected.id} canonical state`);
    assert.equal(canonical.reason, expected.reason, `${expected.id} canonical reason`);
    assert.equal(canonical.expiryStatus, expected.expiry, `${expected.id} expiryStatus`);

    const reportRow = row(expected.id);
    assert.ok(reportRow, `report row ${expected.id} present`);
    assert.equal(reportRow.state, expected.row, `${expected.id} row state`);
    assert.equal(reportRow.connectionState.state, expected.canonical);
    assert.equal(reportRow.connectionState.reason, expected.reason);
    if (expected.canonical !== 'verified') {
      assert.notEqual(reportRow.state, 'verified', `${expected.id} row must not be Verified`);
      assert.equal(reportRow.liveVerification.verified, false);
    }
  }

  // github: future expiry + verified identity = the ONLY Verified.
  const githubCanonical = provider('github');
  assert.equal(githubCanonical.expiresAt, iso(NOW + HOUR));
  assert.equal(githubCanonical.provisional, false);
  assert.equal(githubCanonical.revoked, false);
  // Observation SW-542-O1 (INFO): the shared cred-shaped redactor matches the
  // 41-char conn_<uuid> value as a long opaque string, so the wire keeps the
  // canonical state/reason/basis but shows connectionId as [redacted].
  assert.equal(githubCanonical.connectionId, '[redacted]');
  assert.deepEqual(
    body.canonical.providers.filter((item) => item.state === 'verified').map((item) => item.providerId),
    ['github'],
  );
  assert.deepEqual(
    body.report.rows.filter((item) => item.state === 'verified').map((item) => item.id),
    ['github'],
  );
  assert.equal(body.report.summary.stateCounts.verified, 1);
  // Revocation / reconnect win over a future expiry + verified identity.
  assert.equal(provider('slack').revoked, true);
  assert.equal(provider('slack').expiresAt, iso(NOW + 2 * HOUR));
  assert.equal(provider('dropbox').expiresAt, iso(NOW + 2 * HOUR));
  // Unknown expiry states are provisional and have no expiry anchor.
  assert.equal(provider('linear').provisional, true);
  assert.equal(provider('gmail').provisional, true);
  assert.equal(provider('linear').expiresAt, null);
  assert.equal(provider('gmail').expiresAt, null);

  // Reconciled state buckets: 1 + 3 expired + 27 config-required + 9 unknown = 40.
  assert.deepEqual(body.report.summary.stateCounts, EXPECTED_STATE_COUNTS);
  assert.equal(
    Object.values(body.report.summary.stateCounts).reduce((sum, count) => sum + count, 0), 40,
  );

  // The two remaining OAuth flows are unconfigured -> configuration-required.
  for (const id of ['google-drive', 'onedrive']) {
    const canonical = provider(id);
    assert.equal(canonical.basis, 'provider');
    assert.equal(canonical.state, 'config_required');
    assert.equal(canonical.reason, 'provider_not_configured');
  }
});

// ---------------------------------------------------------------------------
// 4. Default live evidence is the dated catalog snapshot — separate axis
// ---------------------------------------------------------------------------

test('SW-542 default live evidence is the dated 2026-12-21 catalog snapshot (5/40); it never upgrades a row to Verified and a canonical Verified is not live-verified', async () => {
  const res = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(res.status, 200);
  const body = res.body;
  const summary = body.report.summary;

  assert.equal(summary.liveVerifiedCount, 5, 'the dated catalog baseline, not a fresh measurement');
  assert.equal(summary.liveVerifiedTotal, 40);
  assert.equal(summary.liveVerifiedLabel, '5/40 live verified');
  assert.equal(summary.acceptedLiveReceipts, 5);
  assert.deepEqual(summary.rejectedLiveReceipts, []);
  assert.deepEqual([...summary.liveVerifiedIds].sort(), [...DEFAULT_SNAPSHOT_IDS].sort());

  const liveRows = body.report.rows.filter((row) => row.liveVerification.verified === true);
  assert.deepEqual(liveRows.map((row) => row.id).sort(), [...DEFAULT_SNAPSHOT_IDS].sort());
  for (const row of liveRows) {
    assert.equal(row.liveVerification.status, 'verified');
    assert.equal(row.liveVerification.verifiedAt, '2026-12-21T00:00:00.000Z',
      'the baseline is explicitly dated, not "now"');
    assert.notEqual(row.state, 'verified',
      'a dated live receipt must not turn a row into a canonical Verified state');
  }

  // The other direction: github is canonical Verified but NOT live-verified.
  const githubRow = body.report.rows.find((row) => row.id === 'github');
  assert.equal(githubRow.state, 'verified');
  assert.equal(githubRow.liveVerification.verified, false);
  assert.equal(githubRow.liveVerification.status, 'not-verified');

  // The state counts are the same canonical matrix (live evidence adds no state).
  assert.deepEqual(summary.stateCounts, EXPECTED_STATE_COUNTS);
  assert.equal(body.provenance.sources.liveEvidence.status, 'ok');
  assert.equal(body.provenance.sources.liveEvidence.receipts, 5);
  assert.equal(body.provenance.observed.receipts, 5);
});

// ---------------------------------------------------------------------------
// 5. Provenance counts reconcile
// ---------------------------------------------------------------------------

test('SW-542 provenance counts reconcile: health missing (no probe), installed 1, scoped connections 6, providers 8, live 5; the foreign-scope record is excluded', async () => {
  const res = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(res.status, 200);
  const body = res.body;
  const p = body.provenance;

  assert.equal(p.schema, 'shall.pluginHealthAdapter.provenance.v1');
  assert.equal(p.version, 1);
  assert.equal(p.readOnly, true);

  // No local health probe was run, so the health source is honestly missing.
  assert.deepEqual(p.sources.health, { status: 'missing', records: null });
  assert.deepEqual(p.sources.installed, { status: 'ok', plugins: 1 });
  assert.deepEqual(p.sources.connections, {
    status: 'ok', connections: 6, providers: 8, rawRecords: 6,
  });
  assert.deepEqual(p.sources.liveEvidence, { status: 'ok', receipts: 5 });
  assert.deepEqual(p.sources.implementation, {
    status: 'ok', records: 40, counts: {
      'local-adapter': 7, 'oauth-flow': 8, 'credential-gated': 25,
    },
  });
  assert.deepEqual(p.sources.operations, { status: 'missing', records: null });

  assert.equal(p.observed.catalogEntries, 40);
  assert.equal(p.observed.healthRecords, null);
  assert.equal(p.observed.installedPlugins, 1);
  assert.equal(p.observed.connectionRecordsRaw, 6,
    'the foreign user/workspace-scope record in the same store must not be counted');
  assert.equal(p.observed.connectionRecordsInvalid, 0);
  assert.equal(p.observed.connectionRecordsIgnored, 0);
  assert.equal(p.observed.selectedConnections, 6);
  assert.equal(p.observed.providers, 8);
  assert.deepEqual(p.observed.canonicalStates, {
    verified: 1, expired: 1, unknown: 2, revoked: 1, config_required: 2, reauth_required: 1,
  });
  assert.equal(p.observed.receipts, 5);
  assert.deepEqual(p.notes, []);

  // Provenance reconciles to the report summary.
  assert.equal(p.observed.selectedConnections,
    body.canonical.providers.filter((item) => item.basis === 'connection').length);
  assert.equal(p.observed.providers, body.canonical.providers.length);
  assert.equal(p.observed.receipts, body.report.summary.acceptedLiveReceipts);
  assert.equal(p.observed.catalogEntries, body.report.rows.length);

  // Limitations: the adapter's 13 + the route's 4 are all present, unique.
  assert.equal(body.limitations.length, PLUGIN_HEALTH_ADAPTER_LIMITATIONS.length + PLUGIN_HEALTH_ROUTE_LIMITATIONS.length);
  assert.equal(new Set(body.limitations).size, body.limitations.length);
  // Limitations cross the same wire-scrub boundary as every other string
  // (e.g. the adapter note naming /api/v1/plugins/health gets path-redacted).
  for (const note of PLUGIN_HEALTH_ROUTE_LIMITATIONS) {
    assert.ok(body.limitations.includes(scrubWireText(note)), 'route limitation present (wire form)');
  }
  for (const note of PLUGIN_HEALTH_ADAPTER_LIMITATIONS) {
    assert.ok(body.limitations.includes(scrubWireText(note)), 'adapter limitation present (wire form)');
  }
  // Observation SW-542-O2 (INFO): adapter limitation #3 embeds "{ now }"; the
  // shared redactor treats that brace text as structured details and replaces
  // it with [structured details omitted]. Callers comparing limitation strings
  // must use the wire form (scrubWireText), not the raw constant.
  assert.equal(PLUGIN_HEALTH_ADAPTER_LIMITATIONS.findIndex((note) => scrubWireText(note) !== note), 3);
  assert.equal(body.limitations.includes(PLUGIN_HEALTH_ADAPTER_LIMITATIONS[3]), false);
  assert.ok(body.limitations.includes(scrubWireText(PLUGIN_HEALTH_ADAPTER_LIMITATIONS[3])));

  // A foreign-scope record never reaches the owner's reply.
  assert.equal(res.text.includes(FOREIGN_CONNECTION_ID), false);
  assert.equal(res.text.includes(FOREIGN_SCOPE_USER), false);
  assert.equal(res.text.includes(FOREIGN_SCOPE_WORKSPACE), false);
  assert.equal(res.text.includes('W542 Foreign Scope Account'), false);
});

// ---------------------------------------------------------------------------
// 6. Auth: signed-out 401, signed-in non-owner 403 (authz), owner 200
// ---------------------------------------------------------------------------

test('SW-542 auth: signed-out 401, signed-in non-owner 403 authz/route-not-wired, owner 200; every reply no-store with no report on denial', async () => {
  const anonymous = clientFor(ctx.app, null);
  const signedOut = await anonymous.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(signedOut.status, 401, signedOut.text.slice(0, 200));
  assert.equal(signedOut.headers.get('cache-control'), 'no-store');
  assert.equal(signedOut.body?.report, undefined, 'signed-out never receives report rows');
  assert.equal(signedOut.body?.code, 'auth/not-signed-in');

  // Query identity spoofing cannot make a signed-out request succeed.
  const spoofed = await anonymous.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?userKey=${ATTACKER}&ownerId=${ATTACKER}&accountId=${ATTACKER}`,
  );
  assert.equal(spoofed.status, 401);
  assert.equal(spoofed.text.includes(ATTACKER), false);
  assert.equal(spoofed.body?.report, undefined);

  const nonowner = await ctx.nonownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(nonowner.status, 403, nonowner.text.slice(0, 200));
  assert.equal(nonowner.headers.get('cache-control'), 'no-store');
  assert.equal(nonowner.body?.code, 'authz/route-not-wired');
  assert.equal(nonowner.body?.report, undefined, 'a non-owner never receives the 40-row report');

  const nonownerWithQuery = await ctx.nonownerApi.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(ctx.workspaceId)}&userKey=${ATTACKER}`,
  );
  assert.equal(nonownerWithQuery.status, 403);
  assert.equal(nonownerWithQuery.body?.code, 'authz/route-not-wired');
  assert.equal(nonownerWithQuery.text.includes(ATTACKER), false);

  // The same signed-in sessions are real: owner gets the route through the
  // existing instance-owner fallthrough (no auth allowlist entry added).
  const owner = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(owner.status, 200);
  assert.equal(owner.body.ok, true);
  assert.equal(owner.body.report.rows.length, 40);
});

// ---------------------------------------------------------------------------
// 7. Non-GET: 405 + Allow: GET for every method, no-store, no evaluation
// ---------------------------------------------------------------------------

test('SW-542 GET only: owner POST/PUT/PATCH/DELETE/HEAD -> 405 Allow: GET, no-store, method_not_allowed, no report; a later GET still evaluates', async () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = await ctx.ownerApi.call(method, PLUGIN_HEALTH_ROUTE_PATH, {});
    assert.equal(res.status, 405, `${method}: ${res.text.slice(0, 200)}`);
    assert.equal(res.headers.get('allow'), 'GET', `${method} allow header`);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body?.ok, false);
    assert.equal(res.body?.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
    assert.equal(res.body?.code, 'method_not_allowed');
    assert.equal(res.body?.report, undefined);
  }
  const head = await ctx.ownerApi.call('HEAD', PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(head.status, 405, 'HEAD is not GET');
  assert.equal(head.headers.get('allow'), 'GET');
  assert.equal(head.headers.get('cache-control'), 'no-store');
  assert.equal(head.text.includes('"report"'), false, 'HEAD leaks no report');

  // A following GET is still a fresh, complete 40-row evaluation.
  const after = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(after.status, 200);
  assert.equal(after.body.report.rows.length, 40);
  assert.deepEqual(after.body.report.summary.implementationCounts, EXPECTED_KIND_COUNTS);
});

// ---------------------------------------------------------------------------
// 8. Spoofed identity + workspace scope (valid, same-tenant other, foreign)
// ---------------------------------------------------------------------------

test('SW-542 spoof audit: userKey/ownerId/accountId ignored; valid same-tenant workspace accepted in isolation; foreign-tenant workspace 404 with no echo', async () => {
  const spoof = await ctx.ownerApi.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(ctx.workspaceId)}`
    + `&userKey=${ATTACKER}&ownerId=${ATTACKER}&accountId=${ATTACKER}`,
  );
  assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
  assert.deepEqual(spoof.body.scope, { workspaceId: ctx.workspaceId });
  assert.equal(spoof.text.includes(ATTACKER), false, 'request-supplied identity never reaches the reply');
  assert.equal(spoof.text.includes(ctx.ownerId), false, 'the owner userKey is not echoed');

  // A query-only userKey cannot change the default server-derived scope.
  const userKeyOnly = await ctx.ownerApi.get(`${PLUGIN_HEALTH_ROUTE_PATH}?userKey=${ATTACKER}`);
  assert.equal(userKeyOnly.status, 200);
  assert.deepEqual(userKeyOnly.body.scope, { workspaceId: ctx.workspaceId });
  assert.equal(userKeyOnly.text.includes(ATTACKER), false);

  // A real second workspace of the SAME owner tenant is a valid explicit scope;
  // it has no connection records and must not inherit the owner's verified one.
  const other = await ctx.ownerApi.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(OWNER_OTHER_WORKSPACE)}`,
  );
  assert.equal(other.status, 200, other.text.slice(0, 300));
  assert.deepEqual(other.body.scope, { workspaceId: OWNER_OTHER_WORKSPACE });
  assert.equal(other.body.report.rows.length, 40);
  assert.equal(other.body.report.summary.stateCounts.verified, 0,
    'no connection leaked from the default workspace');
  assert.equal(other.body.canonical.providers.some((item) => item.state === 'verified'), false);
  assert.equal(other.body.provenance.sources.connections.connections, 0);
  assert.equal(other.body.provenance.observed.connectionRecordsRaw, 0);
  assert.deepEqual(other.body.report.summary.implementationCounts, EXPECTED_KIND_COUNTS);

  // A real workspace in a FOREIGN tenant -> 404 workspace_not_found.
  const foreign = await ctx.ownerApi.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(FOREIGN_WORKSPACE)}`,
  );
  assert.equal(foreign.status, 404, foreign.text.slice(0, 200));
  assert.equal(foreign.headers.get('cache-control'), 'no-store');
  assert.equal(foreign.body?.ok, false);
  assert.equal(foreign.body?.schema, PLUGIN_HEALTH_ROUTE_ERROR_SCHEMA);
  assert.equal(foreign.body?.code, 'workspace_not_found');
  assert.equal(foreign.body?.report, undefined, 'a foreign workspace never receives a report');
  assert.equal(foreign.text.includes(FOREIGN_WORKSPACE), false, 'the foreign id is not echoed');

  // A non-existent workspace id is equally rejected (404).
  const missing = await ctx.ownerApi.get(`${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=ws_does_not_exist_w542`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body?.code, 'workspace_not_found');
  assert.equal(missing.body?.report, undefined);

  // A hostile workspaceId (token + path) is rejected 404 and not echoed.
  const hostileWorkspaceId = `ws_${SYNTHETIC_TOKEN}_${SYNTHETIC_PATH}`;
  const hostile = await ctx.ownerApi.get(
    `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(hostileWorkspaceId)}`,
  );
  assert.equal(hostile.status, 404);
  assert.equal(hostile.body?.code, 'workspace_not_found');
  assert.deepEqual(leakScan(hostile.text), [], 'a denied workspace query is never echoed');

  // The default scope is unchanged after all the rejected/foreign probes.
  const back = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
  assert.equal(back.status, 200);
  assert.deepEqual(back.body.scope, { workspaceId: ctx.workspaceId });
  assert.equal(back.body.report.summary.stateCounts.verified, 1);
});

// ---------------------------------------------------------------------------
// 9. Read-only: business DB content, store bytes, vault/probe/fetch counters
// ---------------------------------------------------------------------------

test('SW-542 read-only proof: business DB tables and the connection-store bytes are unchanged; zero vault reads/writes, zero local probes, zero fetch calls', async () => {
  const beforeDb = tableSnapshot(ctx.db, { exclude: ['shall_account_sessions'] });
  const beforeStore = storeSnapshot(ctx.storePath);
  const beforeDirEntries = readdirSync(tempDir).sort();
  const beforeVault = { ...vaultCalls };
  const beforeProbes = pluginProbeCalls;
  const beforeSessions = tableSnapshot(ctx.db, { only: ['shall_account_sessions'] });

  let fetchCalls = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => { fetchCalls += 1; throw new Error('SW-542: health route must not use the network'); };
  try {
    const first = await ctx.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
    const second = await ctx.ownerApi.get(
      `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(ctx.workspaceId)}`,
    );
    const anonymous = await clientFor(ctx.app, null).get(PLUGIN_HEALTH_ROUTE_PATH);
    const nonowner = await ctx.nonownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
    const post = await ctx.ownerApi.call('POST', PLUGIN_HEALTH_ROUTE_PATH, {});
    const foreign = await ctx.ownerApi.get(
      `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(FOREIGN_WORKSPACE)}`,
    );
    const otherWorkspace = await ctx.ownerApi.get(
      `${PLUGIN_HEALTH_ROUTE_PATH}?workspaceId=${encodeURIComponent(OWNER_OTHER_WORKSPACE)}`,
    );
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(anonymous.status, 401);
    assert.equal(nonowner.status, 403);
    assert.equal(post.status, 405);
    assert.equal(foreign.status, 404);
    assert.equal(otherWorkspace.status, 200);
    assert.equal(fetchCalls, 0, 'no fetch during any health request (including denials)');
  } finally {
    globalThis.fetch = originalFetch;
  }

  const afterDb = tableSnapshot(ctx.db, { exclude: ['shall_account_sessions'] });
  assert.deepEqual(afterDb, beforeDb,
    'no business-table row changed across 200/401/403/404/405 health requests');
  const afterStore = storeSnapshot(ctx.storePath);
  assert.equal(afterStore.sha256, beforeStore.sha256, 'plugin-connections.json bytes must be identical');
  assert.equal(afterStore.size, beforeStore.size);
  assert.equal(afterStore.mode, beforeStore.mode, 'store file mode unchanged');
  assert.equal(afterStore.mtimeMs, beforeStore.mtimeMs, 'the store file was not rewritten');
  assert.deepEqual(afterStore.json, beforeStore.json);
  assert.deepEqual(readdirSync(tempDir).sort(), beforeDirEntries, 'no new temp files/sidecars were created');
  assert.deepEqual({ ...vaultCalls }, beforeVault,
    'no vault get/set/delete (a vault reconcile would have read credentials)');
  assert.equal(pluginProbeCalls, beforeProbes, 'no local adapter healthCheck ran (no spawn/probe)');

  // Documented pre-existing exception: the auth gate slides the session row.
  // This is the ONLY table that changes and belongs to auth, not this route.
  const afterSessions = tableSnapshot(ctx.db, { only: ['shall_account_sessions'] });
  assert.notDeepEqual(afterSessions, beforeSessions,
    'only the pre-existing auth session heartbeat writes; it is excluded from the business snapshot');

  // The hydrated records are still in the store after the read-only requests.
  const stored = readConnectionStoreFile(ctx.storePath);
  assert.equal(stored.ok, true);
  assert.equal(stored.state.scopes.length, 7);
});

// ---------------------------------------------------------------------------
// 10. Source hygiene (read-only validation): wiring is before :id, no probe
// ---------------------------------------------------------------------------

test('SW-542 static wiring hygiene: app.js registers the helper immediately before :id; helper/route source has no fetch/spawn/DB-write/vault-reconcile/probe', () => {
  const appSource = readFileSync(APP_PATH, 'utf8');
  const wiringSource = readFileSync(WIRING_PATH, 'utf8');
  const routeSource = readFileSync(ROUTE_PATH, 'utf8');

  const importIndex = appSource.indexOf("from './v7PluginHealthWiring.js'");
  const callIndex = appSource.indexOf('registerV7PluginHealthRoute(app, {');
  const idIndex = appSource.indexOf("app.get('/api/v1/plugins/:id'");
  assert.ok(importIndex > 0, 'app.js imports the wiring helper');
  assert.ok(callIndex > 0, 'app.js calls the wiring helper');
  assert.ok(idIndex > 0, 'app.js still has the /api/v1/plugins/:id route');
  assert.ok(callIndex < idIndex, 'health registration precedes the :id catch-all');
  assert.equal(appSource.includes('pluginHealthAdapter'), false, 'app.js never imports the adapter directly');

  for (const [label, source] of [['wiring', wiringSource], ['route', routeSource]]) {
    assert.equal(
      /\bchild_process\b|\bspawnSync\b|\bexecFile\b|\bexecSync\b|\bfetch\s*\(|\bnode:https?\b|\bnode:net\b/.test(source),
      false, `${label} source has no network/spawn token`,
    );
    assert.equal(
      /\bwriteFile|\bappendFile|\bcreateWriteStream|\bDatabaseSync\b|\b\.prepare\s*\(|process\.env|Math\.random|Date\.now|setTimeout|setInterval/.test(source),
      false, `${label} source has no write/DB/ambient-clock token`,
    );
  }
  assert.equal(/\bpluginHealthFor\b/.test(wiringSource), false, 'the wiring never triggers a local probe');
  assert.equal(/\breconcileWithVault\s*\(/.test(wiringSource), false, 'the wiring never reconciles the vault');
  assert.match(wiringSource, /liveReceiptsFromCatalogSnapshot/);
  assert.match(wiringSource, /registerPluginHealthRoute/);
  assert.match(routeSource, /cache-control/);
  assert.match(routeSource, /no-store/);

  // The counting healthCheck wrapper was in place for the whole validation.
  assert.ok(Array.isArray(baseOptions.pluginAdapters), 'probe-counting adapters were injected');
});

// ---------------------------------------------------------------------------
// 11. Explicit receipts runtime (reboot on the same temp DB/store)
// ---------------------------------------------------------------------------

test('SW-542 explicit live receipts: one valid synthetic git receipt counts 1/40, a fixture receipt is rejected, states are unchanged, and the poisoned evidence is scrubbed', async () => {
  closeRuntime(ctx);
  ctx = null;
  const { valid, fixture } = buildSyntheticReceipts();
  const explicit = await bootApp({ pluginHealthReceipts: [valid, fixture] });
  try {
    const res = await explicit.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 300));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = res.body;
    const summary = body.report.summary;

    assert.equal(summary.liveVerifiedCount, 1, 'only the explicit valid synth receipt counts');
    assert.equal(summary.liveVerifiedLabel, '1/40 live verified');
    assert.deepEqual(summary.liveVerifiedIds, ['git']);
    assert.equal(summary.acceptedLiveReceipts, 1);
    assert.equal(summary.rejectedLiveReceipts.length, 1,
      'the fixture receipt was rejected, not counted');
    assert.equal(summary.rejectedLiveReceipts[0].reason, 'fixture_never_counts');
    assert.equal(body.provenance.sources.liveEvidence.status, 'ok');
    assert.equal(body.provenance.sources.liveEvidence.receipts, 2);
    assert.equal(body.provenance.observed.receipts, 2);

    // Live evidence changes neither canonical states nor state buckets.
    assert.deepEqual(summary.stateCounts, EXPECTED_STATE_COUNTS);
    assert.deepEqual(body.canonical.providers.find((item) => item.providerId === 'github').state, 'verified');
    const liveRows = body.report.rows.filter((row) => row.liveVerification.verified === true);
    assert.deepEqual(liveRows.map((row) => row.id), ['git']);
    assert.notEqual(body.report.rows.find((row) => row.id === 'git').state, 'verified',
      'a live receipt does not make the git row canonical Verified');
    const githubRow = body.report.rows.find((row) => row.id === 'github');
    assert.equal(githubRow.state, 'verified');
    assert.equal(githubRow.liveVerification.verified, false,
      'a canonical Verified connection is not live-verified by the receipt');

    // The poisoned receipt evidence is scrubbed on the wire.
    assert.deepEqual(leakScan(res.text), [], 'no synthetic token/path from the receipt evidence');
    assert.equal(res.text.includes('w542-explicit-synthetic'), false, 'raw receipt details are not echoed');
    assert.ok(res.text.includes('[path redacted]'), 'path marker present');
    assert.ok(res.text.includes('[redacted]'), 'token marker present');
    assert.equal(res.text.includes('w542-fixture'), false, 'the fixture receipt is not accepted/re-echoed as evidence');
  } finally {
    closeRuntime(explicit);
  }
});

// ---------------------------------------------------------------------------
// 12. Explicit empty receipts runtime — honest 0/40 not-verified
// ---------------------------------------------------------------------------

test('SW-542 explicit empty receipts: 0/40 not-verified, every row liveVerification.verified=false, while canonical github stays Verified', async () => {
  const empty = await bootApp({ pluginHealthReceipts: [] });
  try {
    const res = await empty.ownerApi.get(PLUGIN_HEALTH_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 300));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const body = res.body;
    const summary = body.report.summary;

    assert.equal(summary.liveVerifiedCount, 0);
    assert.equal(summary.liveVerifiedTotal, 40);
    assert.equal(summary.liveVerifiedLabel, '0/40 live verified');
    assert.deepEqual(summary.liveVerifiedIds, []);
    assert.equal(summary.acceptedLiveReceipts, 0);
    assert.deepEqual(summary.rejectedLiveReceipts, []);
    assert.equal(body.provenance.sources.liveEvidence.status, 'ok',
      'an explicit empty receipt list is present evidence of nothing verified');
    assert.equal(body.provenance.sources.liveEvidence.receipts, 0);
    assert.equal(body.provenance.observed.receipts, 0);

    assert.equal(body.report.rows.every((row) => row.liveVerification.verified === false), true);
    assert.equal(body.report.rows.every((row) => row.state !== 'verified'
      || row.id === 'github'), true, 'only github is canonical Verified');
    assert.deepEqual(
      body.report.rows.filter((row) => row.state === 'verified').map((row) => row.id), ['github'],
    );
    assert.deepEqual(body.report.summary.stateCounts, EXPECTED_STATE_COUNTS);
  } finally {
    closeRuntime(empty);
  }
});

// ---------------------------------------------------------------------------
// 13. Negative controls: route shadowing, canonical identity/expiry, detector
// ---------------------------------------------------------------------------

test('SW-542 negative controls: :id registered first shadows health (0 work); future expiry without identity is never Verified; revoked wins; leak detector is sensitive', async () => {
  // --- route-order negative control: a pre-fix (:id first) registration wins.
  {
    const shadowed = new Hono();
    shadowed.get('/api/v1/plugins/:id', (c) => c.json({ error: 'plugin not found' }, 404));
    const calls = { owner: 0, resolve: 0, collect: 0, now: 0 };
    registerPluginHealthRoute(shadowed, {
      isInstanceOwner: () => { calls.owner += 1; return true; },
      resolveScope: () => { calls.resolve += 1; return { ok: true, scope: { userKey: 'o', workspaceId: 'w' } }; },
      collectSources: () => { calls.collect += 1; return {}; },
      now: () => { calls.now += 1; return NOW; },
    });
    const res = await shadowed.request(healthUrl());
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'plugin not found' });
    assert.deepEqual(calls, { owner: 0, resolve: 0, collect: 0, now: 0 },
      'the shadowed health handler never ran');
    assert.notEqual(res.headers.get('cache-control'), 'no-store',
      'the shadowing :id reply does not have the health no-store contract -> real order matters');
  }
  // --- positive route-order control: health first -> 200, 40 rows.
  {
    const ordered = new Hono();
    ordered.use('*', async (c, next) => {
      c.set('authContext', { principal: { userId: 'o' }, session: { id: 's' } });
      await next();
    });
    registerPluginHealthRoute(ordered, {
      isInstanceOwner: () => true,
      resolveScope: () => ({ ok: true, scope: { userKey: 'o', workspaceId: 'w' } }),
      collectSources: () => ({}),
      now: NOW,
    });
    ordered.get('/api/v1/plugins/:id', (c) => c.json({ error: 'plugin not found' }, 404));
    const res = await ordered.request(healthUrl());
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.schema, PLUGIN_HEALTH_ROUTE_SCHEMA);
    assert.equal(body.report.rows.length, 40);
  }

  // --- canonical negative controls (pure real derivation, explicit now).
  const record = {
    status: 'Connected', credentialState: 'valid', credentialPresent: true,
    identityVerified: true, identityVerifiedAt: iso(NOW), credentialExpiresAt: iso(NOW + HOUR),
  };
  const derive = (patch, now = NOW) => derivePluginConnectionState({ ...record, ...patch }, { now });
  assert.equal(derive({}).state, 'verified');
  const noIdentity = derive({ identityVerified: false, identityVerifiedAt: undefined });
  assert.equal(noIdentity.state, 'available');
  assert.equal(noIdentity.reason, 'identity_not_verified',
    'a valid future expiry WITHOUT verified identity is not Verified');
  assert.equal(derive({ revoked: true }).state, 'revoked',
    'revocation wins over a future expiry + verified identity');
  assert.equal(derive({ credentialExpiresAt: iso(NOW) }).state, 'expired',
    'the expiry boundary is inclusive (now >= expiry)');
  assert.equal(derive({ credentialExpiresAt: iso(NOW - 1) }).state, 'expired');
  const missingExpiry = derive({ credentialExpiresAt: null });
  assert.equal(missingExpiry.state, 'unknown');
  assert.equal(missingExpiry.reason, 'credential_expiry_missing');
  const invalidExpiry = derive({ credentialExpiresAt: 'not-a-date' });
  assert.equal(invalidExpiry.state, 'unknown');
  assert.equal(invalidExpiry.reason, 'credential_expiry_invalid');
  assert.equal(derive({ needsReconnect: true }).state, 'reauth_required');

  // --- leak-detector sensitivity: the scanner really flags raw token/path.
  assert.deepEqual(leakScan(JSON.stringify({ evidence: `${SYNTHETIC_PATH} ${SYNTHETIC_TOKEN}` })),
    [...LEAK_NEEDLES], 'the leak scanner flags a raw poisoned payload (positive control)');
  assert.deepEqual(leakScan(JSON.stringify({ state: 'verified', providerId: 'github' })), [],
    'the same scanner is clean on an ordinary payload (negative control)');
});

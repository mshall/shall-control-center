// V6.4 §security — adversarial auth/security matrix (w165).
//
// One auth-gated createApp over a temp SQLite file through migration 0065, one
// loopback test IdP with three linked accounts (owner / other org in the same
// tenant / third tenant), real HTTP routes via app.request.
//
// This is an adversarial *matrix*: every probe asserts a fail-closed status AND
// compares table snapshots (or bytes on disk for the filesystem surfaces) before
// and after the refused attempt. The tests exercise only synthetic temp data.
// No product code is changed by this workstream.
//
// The loopback test IdP is imported HERE only (never by runtime/release code)
// and requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, readFileSync, lstatSync,
  utimesSync, existsSync, realpathSync, openSync, closeSync, ftruncateSync, writeSync, unlinkSync,
  readdirSync, statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { createApp } from '../src/app.js';
import { AccountMigrationService, hashAccountToken } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { defineProviderFlow } from '../../../packages/shall-plugins/src/connection-lifecycle.js';
import { createCredentialVault, createMemoryCredentialStore } from '../../../packages/shall-plugins/src/secure-store-contract.js';

const CLIENT_ID = '1234567890-w165test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w165-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43165/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const CAPTURE_ORIGIN = 'https://capture.matrix.example';
const FIXTURE_PROVIDER = 'matrix-oauth';
const FIXTURE_ACCESS_TOKEN = 'matrix-fixture-access-token-not-a-real-credential';
const FIXTURE_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nTUxUSUdSSVQ=\n-----END PUBLIC KEY-----\n';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-matrix-owner-165', email: 'matrix-owner@example.invalid', email_verified: true,
  name: 'Matrix Owner', picture: 'https://example.invalid/matrix-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-matrix-second-165', email: 'matrix-second@example.invalid', email_verified: true,
  name: 'Matrix Second', picture: 'https://example.invalid/matrix-second.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-matrix-third-165', email: 'matrix-third@example.invalid', email_verified: true,
  name: 'Matrix Third', picture: 'https://example.invalid/matrix-third.png',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TRUSTED_ORIGINS: undefined, SHALL_ALLOWED_HOSTS: undefined, SHALL_CAPTURE_ALLOWED_ORIGINS: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

// ---------------------------------------------------------------------------
// Probe ledger (written to reports/evidence when SHALL_SECURITY_MATRIX_EVIDENCE
// is set — the normal test run only asserts).
// ---------------------------------------------------------------------------
const evidence = {
  kind: 'v64-security-matrix',
  title: 'V6.4 adversarial auth/security matrix — auth-gated createApp, temp SQLite 0065, loopback IdP',
  branch: 'swarm/v64-security-matrix',
  base: '453a2c4b3edad440660943685215a8474c7abd67',
  node: process.version,
  startedAt: new Date().toISOString(),
  runtime: {
    createApp: true, db: 'temp SQLite file', headMigration: '0065_v64_ownership_columns',
    auth: 'loopback test IdP (SHALL_AUTH_TEST_IDP + SHALL_AUTH_TEST_DATA), 3 linked accounts',
    accounts: 'owner (bootstrap) / second org_owner same tenant / third tenant org_owner',
    repairRoots: 'injected temp directories', scheduler: false, network: 'no vendor network',
  },
  groups: [],
  probes: [],
  defects: [],
  boundaries: [],
  limits: [],
};
let currentGroup = null;
function beginGroup(id, label) {
  currentGroup = id;
  evidence.groups.push({ id, label, probes: 0, passed: 0, failed: 0 });
}
function recordProbe(id, r, ok, expected) {
  const g = evidence.groups.find((entry) => entry.id === currentGroup);
  evidence.probes.push({
    id, group: currentGroup, pass: ok, status: r.status, code: r.data?.code ?? null, expected,
  });
  if (g) { g.probes += 1; if (ok) g.passed += 1; else g.failed += 1; }
}
function codeMatches(actual, expected) {
  if (expected === undefined || expected === null) return true;
  if (expected instanceof RegExp) return expected.test(String(actual ?? ''));
  return actual === expected;
}
/** Assert a status (number or array) plus optional code (+ record the probe). */
function check(id, r, status, code) {
  const statuses = Array.isArray(status) ? status : [status];
  const ok = statuses.includes(r.status) && codeMatches(r.data?.code, code);
  recordProbe(id, r, ok, `${statuses.join('|')}${code === undefined ? '' : ` ${String(code)}`}`);
  assert.ok(ok, `${id}: expected ${statuses.join('|')}${code === undefined ? '' : ` ${String(code)}`}, got ${r.status} ${r.data?.code ?? ''} — ${String(r.text).slice(0, 300)}`);
  return r;
}
/** Assert a 2xx and record the probe. */
function ok(id, r, status = 200) {
  const statuses = Array.isArray(status) ? status : [status];
  const pass = statuses.includes(r.status);
  recordProbe(id, r, pass, statuses.join('|'));
  assert.ok(pass, `${id}: expected ${statuses.join('|')}, got ${r.status} ${r.data?.code ?? ''} — ${String(r.text).slice(0, 300)}`);
  return r;
}

// ---------------------------------------------------------------------------
// Environment / fixtures
// ---------------------------------------------------------------------------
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

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER, THIRD_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  };
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
  }
  return null;
}

async function hit(app, method, path, { body, cookie, headers = {}, host } = {}) {
  const h = { ...headers };
  if (cookie) h.cookie = cookie;
  if (host) h.host = host;
  // Hono app.request() does not synthesize a Host header; a browser always sends it.
  if (h.origin && !h.host) h.host = 'localhost';
  let payload;
  if (body !== undefined) {
    h['content-type'] = h['content-type'] ?? 'application/json';
    payload = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, { method, headers: h, ...(payload !== undefined ? { body: payload } : {}) });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* HTML / plain text */ }
  return { res, status: res.status, text, data, headers: res.headers };
}
const get = (app, path, opts = {}) => hit(app, 'GET', path, opts);
const post = (app, path, body, opts = {}) => hit(app, 'POST', path, { ...opts, body });
const put = (app, path, body, opts = {}) => hit(app, 'PUT', path, { ...opts, body });

async function signIn(app, { params = {} } = {}) {
  const startRes = await hit(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${startRes.text}`);
  const binding = setCookieInfo(startRes.res, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startRes.data.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w165-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w165-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w165-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w165_second';
  const userId = 'u_w165_second_owner';
  const workspaceId = 'w_w165_second';
  const projectId = 'p_w165_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W165 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W165 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W165 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W165 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w165_third_tenant';
  const orgId = 'o_w165_third';
  const userId = 'u_w165_third_owner';
  const workspaceId = 'w_w165_third';
  const projectId = 'p_w165_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w165-third', 'W165 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W165 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W165 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W165 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W165 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

/** A target account inside the second account's own org (same tenant as owner). */
function createShareTargetAccount(runtime, second) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const userId = 'u_w165_share_target';
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'matrix-share-target@example.invalid', 'W165 Share Target', 'org_admin', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(second.orgId, userId, 'org_admin');
  const account = runtime.accountMigration.ensureAccountForUser(userId);
  return { userId, accountId: account.id };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const otherTenant = await signIn(runtime.app, { params: { test_user: '2' } });
  const me = async (session) => (await get(runtime.app, '/api/v1/auth/me', { cookie: session.cookie })).data;
  const ownerMe = await me(owner);
  const otherMe = await me(other);
  const thirdMe = await me(otherTenant);
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  assert.notEqual(ownerMe.principal.tenantId, thirdMe.principal.tenantId);
  assert.equal(ownerMe.principal.tenantId, otherMe.principal.tenantId);
  return {
    second, third, owner, other, otherTenant,
    ownerAccountId: ownerMe.principal.accountId,
    secondAccountId: otherMe.principal.accountId,
    thirdAccountId: thirdMe.principal.accountId,
    ownerUserId: ownerMe.principal.userId,
    secondUserId: otherMe.principal.userId,
    thirdUserId: thirdMe.principal.userId,
    tenantId: ownerMe.principal.tenantId,
    thirdTenantId: thirdMe.principal.tenantId,
  };
}

function seedOwnerProject(runtime, id = 'p_w165_owner', repoPath = null) {
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status, repo_path)
    VALUES (?,?,?,?,?,?)`)
    .run(id, runtime.bootstrap.workspaceId, 'W165 Owner Project', 'existing', 'active', repoPath);
  return id;
}

function matrixFlow() {
  return defineProviderFlow({
    providerId: FIXTURE_PROVIDER,
    displayName: 'Matrix fixture OAuth provider',
    authorizationEndpoint: `https://${FIXTURE_PROVIDER}.fixture.invalid/oauth/authorize`,
    tokenEndpoint: `https://${FIXTURE_PROVIDER}.fixture.invalid/oauth/token`,
    clientId: 'matrix-fixture-public-client-id',
    redirectUri: `http://localhost/api/v1/plugins/connections/${FIXTURE_PROVIDER}/callback`,
    scopes: { requested: ['read:account'] },
    capabilities: [{ id: 'account.read', title: 'Read the fixture account', requiresScopes: ['read:account'] }],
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

/** Real auth-gated runtime on a temp SQLite file, with all fixture seams injected. */
async function withMatrixRuntime(provider, run, extraOptions = {}) {
  return withAuthEnv({ ...googleEnv(provider) }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v64-security-matrix-'));
    const repairRoots = {
      dataDir: join(dir, 'repair', 'data'), backupDir: join(dir, 'repair', 'backups'),
      runDir: join(dir, 'repair', 'run'), logDir: join(dir, 'repair', 'logs'),
      cacheDir: join(dir, 'repair', 'cache'), tempDir: join(dir, 'repair', 'tmp'),
    };
    for (const root of Object.values(repairRoots)) mkdirSync(root, { recursive: true, mode: 0o700 });
    mkdirSync(join(dir, 'data'), { recursive: true });
    const vaultEnv = memoryVaultEnvironment();
    let runtime = null;
    try {
      runtime = createApp({
        dbPath: join(dir, 'matrix.sqlite'), dataDir: join(dir, 'data'), autoStartScheduler: false,
        authTestIdp: provider, pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
        captureAllowedOrigins: [CAPTURE_ORIGIN],
        pluginConnectionFlows: [matrixFlow()],
        pluginConnectionVerify: async () => ({
          identity: { subject: 'matrix-fixture-subject', displayName: 'Matrix Fixture Account' },
          grantedScopes: ['read:account'],
          credentials: { accessToken: FIXTURE_ACCESS_TOKEN },
          expiresIn: 3600,
        }),
        pluginConnectionVaultFactory: vaultEnv.factory,
        repairRoots,
        repairDiagnostics: async () => ({ checks: [] }),
        repairIsPidAlive: () => false,
        ...extraOptions,
      });
      const migrations = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
      assert.equal(migrations.at(-1), '0065_v64_ownership_columns', 'head migration must be 0065');
      await run(runtime, { dir, repairRoots, vaultEnv });
    } finally {
      try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
      try { runtime?.db.close(); } finally { rmSync(dir, { recursive: true, force: true }); }
    }
  });
}

// ---------------------------------------------------------------------------
// Snapshot helpers (JSON string of the exact rows)
// ---------------------------------------------------------------------------
function snap(db, tables) {
  const out = {};
  for (const table of tables) out[table] = db.prepare(`SELECT * FROM "${table}"`).all();
  return JSON.stringify(out);
}
function allRows(db) {
  const out = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
    try { out[name] = db.prepare(`SELECT * FROM "${String(name).replace(/"/g, '""')}"`).all(); }
    catch { /* virtual table shape */ }
  }
  return out;
}
const digest = (value) => createHash('sha256').update(value).digest('hex');
const fileDigest = (path) => digest(readFileSync(path));

// ---------------------------------------------------------------------------
// 1. Signed-out probes, forged identity headers and CSRF fences
// ---------------------------------------------------------------------------
test('V6.4 security matrix: signed-out probes, forged identity headers and Origin/Sec-Fetch-Site fences fail closed', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime, ctx) => {
      const accounts = await prepareAccounts(runtime);
      const { owner } = accounts;
      beginGroup('signedout', 'Signed-out requests on every target surface');

      const signedOutRoutes = [
        ['GET', '/api/v1/capture/previews'],
        ['POST', '/api/v1/capture/finder/preview'],
        ['GET', '/api/v1/repairs/audit'],
        ['POST', '/api/v1/repairs/preview'],
        ['GET', '/api/v1/emergency/stops'],
        ['POST', '/api/v1/emergency/stops'],
        ['GET', '/api/v1/outbox'],
        ['POST', '/api/v1/outbox'],
        ['GET', '/api/v1/shares?resourceType=workspace&resourceId=w_missing'],
        ['POST', '/api/v1/shares'],
        ['GET', '/api/v1/auth/sessions'],
        ['POST', '/api/v1/auth/sessions/abcdefgh/revoke'],
        ['GET', '/api/v1/approvals'],
        ['POST', '/api/v1/approvals'],
        ['GET', '/api/v1/specs'],
        ['POST', '/api/v1/specs'],
        ['GET', '/api/v1/devices'],
        ['POST', '/api/v1/devices/pairing'],
        ['GET', '/api/v1/plugins/connections'],
        ['POST', `/api/v1/plugins/connections/${FIXTURE_PROVIDER}/begin`],
        ['GET', '/api/v1/auth/migration/status'],
        ['POST', '/api/v1/auth/migration/rollback'],
        ['GET', '/api/v1/state/summary'],
      ];
      const before = snap(runtime.db, ['approvals', 'specifications', 'devices', 'shall_resource_shares',
        'shall_offline_outbox', 'emergency_stops', 'prompt_runs']);
      for (const [method, path] of signedOutRoutes) {
        const r = await hit(runtime.app, method, path, method === 'POST' ? { body: {} } : {});
        check(`signedout:${method}:${path}`, r, 401, 'auth/not-signed-in');
        assert.equal(r.headers.get('cache-control'), 'no-store', `${method} ${path}: errors are no-store`);
      }
      assert.equal(snap(runtime.db, ['approvals', 'specifications', 'devices', 'shall_resource_shares',
        'shall_offline_outbox', 'emergency_stops', 'prompt_runs']), before, 'signed-out probes mutate nothing');
      // The migration preview is the ONE pre-link read explicitly allowed without a session.
      const preview = await hit(runtime.app, 'POST', '/api/v1/auth/migration/preview', {
        body: {}, headers: { origin: 'http://localhost' },
      });
      check('signedout:migration-preview-is-read-only-and-verify-google', preview, 200);
      assert.equal(preview.data.step, 'verify-google');
      assert.equal(preview.data.eligible, false);

      beginGroup('forged-headers', 'Forged identity/role headers rejected globally');
      const forgedHeaders = [
        'x-shall-owner-id', 'x-shall-user-id', 'x-shall-role', 'x-shall-tenant-id',
        'x-user-id', 'x-user-role', 'x-forwarded-email', 'x-ms-client-principal',
        'remote-user', 'x-authenticated-user', 'x-webauth-user',
      ];
      const rows = ['shall_accounts', 'shall_resource_shares', 'approvals', 'devices', 'shall_offline_outbox'];
      const forgedBefore = snap(runtime.db, rows);
      for (const header of forgedHeaders) {
        const r = await get(runtime.app, '/api/v1/auth/me', {
          cookie: owner.cookie, headers: { [header]: 'acc_w165_forged' },
        });
        check(`forged-header:${header}`, r, 400, 'principal/self-asserted-identity');
      }
      const publicForged = await get(runtime.app, '/api/v1/health', { headers: { 'x-shall-role': 'org_owner' } });
      check('forged-header:public-health-also-rejected', publicForged, 400, 'principal/self-asserted-identity');
      const shareForged = await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.secondAccountId, resourceType: 'workspace',
        resourceId: runtime.bootstrap.workspaceId, actions: ['read'],
      }, { cookie: owner.cookie, headers: { 'x-shall-owner-id': accounts.secondAccountId } });
      check('forged-header:share-create-rejected', shareForged, 400, 'principal/self-asserted-identity');
      assert.equal(snap(runtime.db, rows), forgedBefore, 'forged headers mutate nothing');

      beginGroup('csrf', 'Origin / Sec-Fetch-Site / Host fences');
      const pairBefore = snap(runtime.db, ['pairing_tokens', 'devices']);
      const crossOrigin = await post(runtime.app, '/api/v1/devices/pairing', {}, {
        cookie: owner.cookie, headers: { origin: 'https://evil.example' },
      });
      check('csrf:foreign-origin', crossOrigin, 403);
      assert.match(crossOrigin.text, /origin not allowed/);
      const nullOrigin = await post(runtime.app, '/api/v1/devices/pairing', {}, {
        cookie: owner.cookie, headers: { origin: 'null' },
      });
      check('csrf:null-origin', nullOrigin, 403);
      const portOrigin = await post(runtime.app, '/api/v1/devices/pairing', {}, {
        cookie: owner.cookie, headers: { origin: 'http://localhost:9999' },
      });
      check('csrf:other-port-origin', portOrigin, 403);
      const crossSite = await post(runtime.app, '/api/v1/devices/pairing', {}, {
        cookie: owner.cookie, headers: { 'sec-fetch-site': 'cross-site' },
      });
      check('csrf:cross-site-fetch', crossSite, 403);
      assert.match(crossSite.text, /cross-site request refused/);
      const foreignHost = await get(runtime.app, '/api/v1/health', { host: 'evil.example' });
      check('csrf:foreign-host', foreignHost, 403);
      assert.equal(snap(runtime.db, ['pairing_tokens', 'devices']), pairBefore, 'rejected CSRF probes mutate nothing');
      // Same-origin + same-origin fetch metadata is accepted (the fence is not over-broad).
      const sameOrigin = await post(runtime.app, '/api/v1/devices/pairing', {}, {
        cookie: owner.cookie, headers: { origin: 'http://localhost', 'sec-fetch-site': 'same-origin' },
      });
      ok('csrf:same-origin-accepted', sameOrigin, 201);
      assert.ok(sameOrigin.data.pairingId);
      // Cross-account pairing token: the code (bearer) decides the owning user id; the
      // signing-in account never becomes the owner (documented device contract).
      beginGroup('device-pairing-boundary', 'Pairing code is a bearer credential (documented)');
      const secondPairing = await post(runtime.app, '/api/v1/devices/pairing', {}, { cookie: owner.cookie });
      ok('pairing-boundary:owner-mints-code', secondPairing, 201);
      const stolenEnroll = await post(runtime.app, '/api/v1/devices/enroll', {
        code: secondPairing.data.code, name: 'matrix-boundary-device', os: 'macos', arch: 'arm64',
        agentVersion: '0.1.0', publicKeyPem: FIXTURE_PUBLIC_KEY,
      }, { cookie: accounts.other.cookie });
      ok('pairing-boundary:any-signed-in-code-holder-can-enroll', stolenEnroll, 201);
      const boundaryDevice = runtime.db.prepare('SELECT id, user_id FROM devices WHERE id = ?').get(stolenEnroll.data.deviceId);
      assert.equal(boundaryDevice.user_id, accounts.ownerUserId, 'the pairing token fixes user_id to its owner');
      const boundaryList = await get(runtime.app, '/api/v1/devices', { cookie: accounts.other.cookie });
      assert.equal(boundaryList.data.devices.some((d) => d.id === stolenEnroll.data.deviceId), false,
        'the enrolling account cannot list the device it created for the token owner');
      evidence.boundaries.push({
        id: 'B1', topic: 'device-pairing-code',
        text: 'POST /api/v1/devices/enroll accepts any signed-in session; the one-time pairing code decides devices.user_id. '
          + 'A second account holding the owner pairing code creates a device owned by the owner and cannot list or manage it. '
          + 'Documented in v64-isolation-families.md §4.8 — not a defect; the code itself is the bearer authorization.',
      });
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Cross-account / cross-tenant IDOR: approvals, specs, devices, sessions
// ---------------------------------------------------------------------------
test('V6.4 security matrix: cross-account and cross-tenant IDOR on approvals, specs, devices and sessions mutates nothing', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);

      beginGroup('idor-approvals', 'Approvals: cross-account/cross-tenant list, decide and create');
      const approvalRes = await post(runtime.app, '/api/v1/approvals', {
        kind: 'w165-matrix', scope: 'project', scopeId: ownerProject, payload: { action: 'owner-only' },
      }, { cookie: owner.cookie });
      ok('approvals:owner-create', approvalRes, 201);
      const approval = approvalRes.data;
      const approvalBefore = snap(db, ['approvals']);
      const otherApprovals = await get(runtime.app, '/api/v1/approvals', { cookie: other.cookie });
      ok('approvals:second-list', otherApprovals, 200);
      assert.equal(otherApprovals.data.approvals.some((a) => a.id === approval.id), false, 'list excludes foreign approval');
      const thirdApprovals = await get(runtime.app, '/api/v1/approvals', { cookie: otherTenant.cookie });
      ok('approvals:third-tenant-list', thirdApprovals, 200);
      assert.equal(thirdApprovals.data.approvals.some((a) => a.id === approval.id), false);
      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        for (const body of [{ decision: 'approved' }, { decision: 'rejected' }]) {
          const r = await post(runtime.app, `/api/v1/approvals/${approval.id}/decide`, body, { cookie: session.cookie });
          check(`approvals:${label}-decide`, r, [403, 404], /^authz\//);
        }
        const createOnForeign = await post(runtime.app, '/api/v1/approvals', {
          kind: 'w165-matrix', scope: 'project', scopeId: ownerProject, payload: { action: 'injected' },
          requestedBy: accounts.ownerUserId, actor: 'owner',
        }, { cookie: session.cookie });
        check(`approvals:${label}-create-on-foreign-project`, createOnForeign, [403, 404], /^authz\//);
        const orgScope = await post(runtime.app, '/api/v1/approvals', {
          kind: 'w165-matrix', scope: 'organization', scopeId: runtime.bootstrap.orgId
            ?? db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id,
          payload: {},
        }, { cookie: session.cookie });
        check(`approvals:${label}-create-org-scope`, orgScope, [403, 404], /^authz\//);
      }
      assert.equal(snap(db, ['approvals']), approvalBefore, 'refused approval probes wrote no rows');

      // Body actor/requestedBy fields are never trusted (server derives from the session).
      const spoofedRes = await post(runtime.app, '/api/v1/approvals', {
        kind: 'w165-spoof', scope: 'project', scopeId: ownerProject,
        requestedBy: accounts.secondUserId, actor: accounts.secondUserId, payload: {},
      }, { cookie: owner.cookie });
      ok('approvals:requestedBy-body-override-ignored-create', spoofedRes, 201);
      const spoofRow = db.prepare('SELECT requested_by FROM approvals WHERE id = ?').get(spoofedRes.data.id);
      assert.equal(spoofRow.requested_by, accounts.ownerUserId, 'requested_by must be the session user, not the body');

      beginGroup('idor-specs', 'Specs: cross-account/cross-tenant read, export, patch, transition');
      const specRes = await post(runtime.app, '/api/v1/specs', {
        projectId: ownerProject, title: 'W165 matrix spec', idea: 'An owner-only specification fixture.',
      }, { cookie: owner.cookie });
      ok('specs:owner-create', specRes, 201);
      const specId = specRes.data.id;
      const specBefore = snap(db, ['specifications']);
      assert.equal(specBefore.includes('W165 matrix spec'), true);
      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        check(`specs:${label}-read`, await get(runtime.app, `/api/v1/specs/${specId}`, { cookie: session.cookie }), [403, 404], /^authz\//);
        check(`specs:${label}-export`, await get(runtime.app, `/api/v1/specs/${specId}/export`, { cookie: session.cookie }), [403, 404], /^authz\//);
        check(`specs:${label}-patch`, await hit(runtime.app, 'PATCH', `/api/v1/specs/${specId}`, {
          cookie: session.cookie, body: { title: 'pwned', projectId: ownerProject },
        }), [403, 404], /^authz\//);
        check(`specs:${label}-transition-approve`, await post(runtime.app, `/api/v1/specs/${specId}/transition`, {
          to: 'APPROVE', actor: 'owner',
        }, { cookie: session.cookie }), [403, 404], /^authz\//);
        check(`specs:${label}-mission`, await post(runtime.app, `/api/v1/specs/${specId}/mission`, {}, { cookie: session.cookie }), [403, 404], /^authz\//);
        check(`specs:${label}-create-in-foreign-project`, await post(runtime.app, '/api/v1/specs', {
          projectId: ownerProject, title: 'cross-project spec', actor: 'owner',
        }, { cookie: session.cookie }), [403, 404], /^authz\//);
        check(`specs:${label}-list-foreign-project`, await get(runtime.app, `/api/v1/specs?projectId=${ownerProject}`, { cookie: session.cookie }), [403, 404], /^authz\//);
      }
      assert.equal(snap(db, ['specifications']), specBefore, 'refused spec probes wrote no rows');

      beginGroup('idor-devices', 'Devices: cross-account/cross-tenant list, heartbeat and revoke');
      const pairing = await post(runtime.app, '/api/v1/devices/pairing', { label: 'matrix-device' }, { cookie: owner.cookie });
      ok('devices:owner-pairing', pairing, 201);
      const enrolled = await post(runtime.app, '/api/v1/devices/enroll', {
        code: pairing.data.code, name: 'matrix-owner-device', os: 'macos', arch: 'arm64',
        agentVersion: '0.1.0', publicKeyPem: FIXTURE_PUBLIC_KEY,
      }, { cookie: owner.cookie });
      ok('devices:owner-enroll', enrolled, 201);
      const deviceId = enrolled.data.deviceId;
      const ownerDevices = await get(runtime.app, '/api/v1/devices', { cookie: owner.cookie });
      ok('devices:owner-list', ownerDevices, 200);
      assert.ok(ownerDevices.data.devices.some((d) => d.id === deviceId));
      const deviceBefore = snap(db, ['devices']);
      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        const list = await get(runtime.app, '/api/v1/devices', { cookie: session.cookie });
        ok(`devices:${label}-list`, list, 200);
        assert.equal(list.data.devices.some((d) => d.id === deviceId), false, 'list is own-user only');
        check(`devices:${label}-heartbeat`, await post(runtime.app, `/api/v1/devices/${deviceId}/heartbeat`, {
          state: 'busy',
        }, { cookie: session.cookie }), [403, 404], /^authz\//);
        check(`devices:${label}-revoke`, await post(runtime.app, `/api/v1/devices/${deviceId}/revoke`, {},
          { cookie: session.cookie }), [403, 404], /^authz\//);
      }
      assert.equal(snap(db, ['devices']), deviceBefore, 'refused device probes left the device row untouched');

      beginGroup('idor-sessions', 'Sessions: cross-account list/revoke, own revoke and idle expiry');
      // Two extra owner sessions so there is a non-current session to revoke.
      const extraOwner = await signIn(runtime.app);
      const extraOwner2 = await signIn(runtime.app);
      const ownerSessions = db.prepare(`SELECT id, token_hash, revoked_at, idle_expires_at
        FROM shall_account_sessions WHERE account_id = ?`).all(accounts.ownerAccountId);
      assert.ok(ownerSessions.length >= 3, 'owner has several sessions');
      const targetSession = ownerSessions.find((row) => digest(extraOwner.token) === row.token_hash);
      assert.ok(targetSession, 'the extra owner session is in the DB');
      const otherSessions = await get(runtime.app, '/api/v1/auth/sessions', { cookie: other.cookie });
      ok('sessions:second-own-list', otherSessions, 200);
      const otherIds = otherSessions.data.sessions.map((s) => s.id);
      assert.equal(otherIds.includes(targetSession.id.slice(-8)), false, 'second account list never contains an owner session tail');
      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        check(`sessions:${label}-revoke-owner-session`, await post(runtime.app,
          `/api/v1/auth/sessions/${encodeURIComponent(targetSession.id)}/revoke`, {}, { cookie: session.cookie }),
        404, 'session/not-found');
      }
      assert.equal(db.prepare('SELECT revoked_at FROM shall_account_sessions WHERE id = ?').get(targetSession.id).revoked_at, null,
        'foreign revoke attempts left the owner session unrevoked');
      const stillAlive = await get(runtime.app, '/api/v1/auth/me', { cookie: extraOwner.cookie });
      ok('sessions:owner-session-still-valid-after-foreign-revoke', stillAlive, 200);

      const ownRevoke = await post(runtime.app, `/api/v1/auth/sessions/${encodeURIComponent(targetSession.id)}/revoke`, {},
        { cookie: owner.cookie });
      ok('sessions:owner-revokes-own-session', ownRevoke, 200);
      assert.ok(db.prepare('SELECT revoked_at FROM shall_account_sessions WHERE id = ?').get(targetSession.id).revoked_at);
      check('sessions:revoked-session-rejected', await get(runtime.app, '/api/v1/auth/me', { cookie: extraOwner.cookie }), 401);

      // Idle expiry: expire the second extra session in the DB and call it.
      db.prepare('UPDATE shall_account_sessions SET idle_expires_at = ? WHERE token_hash = ?')
        .run('2000-01-01T00:00:00.000Z', digest(extraOwner2.token));
      check('sessions:idle-expired-rejected', await get(runtime.app, '/api/v1/auth/me', { cookie: extraOwner2.cookie }), 401);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Capture: cross-account previews, body overrides, traversal, symlink, origins
// ---------------------------------------------------------------------------
test('V6.4 security matrix: capture previews reject cross-account IDOR, root/origin overrides, traversal, symlink escape and foreign origins', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime, ctx) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const db = runtime.db;
      const { dir, repairRoots } = ctx;
      const ownerRepo = join(dir, 'capture-owner-repo');
      const ownerRepo2 = join(dir, 'capture-owner-repo-two');
      const secondRepo = join(dir, 'capture-second-repo');
      const outside = join(dir, 'capture-outside');
      for (const d of [ownerRepo, ownerRepo2, secondRepo, outside]) mkdirSync(d, { recursive: true });
      writeFileSync(join(ownerRepo, 'notes.txt'), 'owner capture fixture\n');
      writeFileSync(join(ownerRepo2, 'repo-file.txt'), 'owner second root fixture\n');
      writeFileSync(join(secondRepo, 'secret.txt'), 'second account fixture\n');
      writeFileSync(join(outside, 'outside.txt'), 'outside every approved root\n');
      symlinkSync(join(outside, 'outside.txt'), join(ownerRepo, 'escape-link.txt'));
      const ownerRepoPath = realpathSync(ownerRepo);
      const ownerRepo2Path = realpathSync(ownerRepo2);
      const secondRepoPath = realpathSync(secondRepo);
      const outsidePath = realpathSync(outside);

      const ownerProject = seedOwnerProject(runtime, 'p_w165_capture_owner', ownerRepoPath);
      db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, local_path)
        VALUES (?,?,?,?,?,?)`)
        .run('r_w165_capture_owner', ownerProject, 'github', 'w165-capture-owner',
          'https://example.invalid/w165-capture-owner', ownerRepo2Path);
      db.prepare('UPDATE projects SET kind = ?, repo_path = ? WHERE id = ?')
        .run('existing', secondRepoPath, accounts.second.projectId);

      beginGroup('capture-authz', 'Capture: opt-in, cross-account/cross-tenant preview ownership');
      const deniedOptIn = await put(runtime.app, '/api/v1/capture/opt-in', { finder: true, screenshots: true }, { cookie: other.cookie });
      check('capture:non-owner-opt-in', deniedOptIn, 403, 'authz/forbidden');
      const ownerOptIn = await put(runtime.app, '/api/v1/capture/opt-in', { finder: true, screenshots: true }, { cookie: owner.cookie });
      ok('capture:owner-enables-both', ownerOptIn, 200);
      assert.deepEqual(ownerOptIn.data.optIn, { finder: true, screenshots: true });
      const extraOptInField = await put(runtime.app, '/api/v1/capture/opt-in', {
        finder: true, screenshots: true, ownerAccountId: accounts.secondAccountId,
      }, { cookie: owner.cookie });
      check('capture:opt-in-unknown-field-rejected', extraOptInField, 400, 'capture/invalid-opt-in');

      const finderBody = (workspaceId, overrides = {}) => ({
        userInitiated: true, workspaceId, action: 'review_code', selection: [], ...overrides,
      });
      const screenshotBody = (workspaceId, overrides = {}) => ({
        userInitiated: true, workspaceId, action: 'ask_about', origin: CAPTURE_ORIGIN,
        image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048 }, ...overrides,
      });
      const created = await post(runtime.app, '/api/v1/capture/finder/preview', finderBody(
        runtime.bootstrap.workspaceId, { selection: [join(ownerRepoPath, 'notes.txt')] }), { cookie: owner.cookie });
      ok('capture:owner-finder-preview', created, 200);
      const preview = created.data;
      assert.equal(preview.state, 'previewed');
      assert.match(preview.previewDigest, /^[0-9a-f]{64}$/);
      const previewId = preview.previewId;
      const auditBefore = snap(db, ['audit_events']);
      const previewsBefore = await get(runtime.app, '/api/v1/capture/previews', { cookie: owner.cookie });
      ok('capture:owner-list-before-idor', previewsBefore, 200);

      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        check(`capture:${label}-get-preview`, await get(runtime.app, `/api/v1/capture/previews/${previewId}`, { cookie: session.cookie }), 404);
        check(`capture:${label}-consent`, await post(runtime.app, `/api/v1/capture/previews/${previewId}/consent`, {
          digest: preview.previewDigest, confirm: true,
        }, { cookie: session.cookie }), 404);
        check(`capture:${label}-cancel`, await post(runtime.app, `/api/v1/capture/previews/${previewId}/cancel`, {}, { cookie: session.cookie }), 404);
        check(`capture:${label}-permission-request`, await post(runtime.app,
          `/api/v1/capture/previews/${previewId}/permission/request`, {}, { cookie: session.cookie }), 404);
        check(`capture:${label}-dispatch`, await get(runtime.app,
          `/api/v1/capture/consents/${previewId}/dispatch`, { cookie: session.cookie }), 404);
        check(`capture:${label}-audit-by-preview`, await get(runtime.app,
          `/api/v1/capture/audit?previewId=${encodeURIComponent(previewId)}`, { cookie: session.cookie }), 404);
        check(`capture:${label}-list-owner-workspace`, await get(runtime.app,
          `/api/v1/capture/previews?workspaceId=${runtime.bootstrap.workspaceId}`, { cookie: session.cookie }), 404);
        const list = await get(runtime.app, '/api/v1/capture/previews', { cookie: session.cookie });
        ok(`capture:${label}-list-own`, list, 200);
        assert.equal(list.data.previews.some((p) => p.previewId === previewId), false);
        check(`capture:${label}-preview-in-owner-workspace`, await post(runtime.app, '/api/v1/capture/finder/preview',
          finderBody(runtime.bootstrap.workspaceId, { selection: [join(ownerRepoPath, 'notes.txt')] }), { cookie: session.cookie }),
        404, 'authz/not-found');
      }
      assert.equal(snap(db, ['audit_events']), auditBefore, 'cross-account capture attempts wrote no audit rows');
      const ownerStill = await get(runtime.app, `/api/v1/capture/previews/${previewId}`, { cookie: owner.cookie });
      ok('capture:owner-preview-still-intact', ownerStill, 200);
      assert.equal(ownerStill.data.state, 'previewed');
      assert.equal(ownerStill.data.consentId, null);
      const previewsAfter = await get(runtime.app, '/api/v1/capture/previews', { cookie: owner.cookie });
      assert.equal(previewsAfter.data.previews.length, previewsBefore.data.previews.length);

      beginGroup('capture-overrides', 'Capture: body roots/origins overrides, traversal, symlink, foreign origin');
      const filesBefore = {
        notes: fileDigest(join(ownerRepoPath, 'notes.txt')),
        second: fileDigest(join(secondRepoPath, 'secret.txt')),
        outside: fileDigest(join(outsidePath, 'outside.txt')),
      };
      check('capture:body-roots-override', await post(runtime.app, '/api/v1/capture/finder/preview', finderBody(
        runtime.bootstrap.workspaceId, { selection: [join(ownerRepoPath, 'notes.txt')], roots: [outsidePath] }),
      { cookie: owner.cookie }), 400, 'capture/invalid-request');
      check('capture:selection-outside-roots', await post(runtime.app, '/api/v1/capture/finder/preview', finderBody(
        runtime.bootstrap.workspaceId, { selection: [join(outsidePath, 'outside.txt')] }),
      { cookie: owner.cookie }), 400, 'capture/path-outside-roots');
      const traversePath = `${ownerRepoPath}/../capture-outside/outside.txt`;
      const traversal = await post(runtime.app, '/api/v1/capture/finder/preview', finderBody(
        runtime.bootstrap.workspaceId, { selection: [traversePath] }), { cookie: owner.cookie });
      check('capture:dotdot-traversal', traversal, 400, /^capture\//);
      check('capture:symlink-escape', await post(runtime.app, '/api/v1/capture/finder/preview', finderBody(
        runtime.bootstrap.workspaceId, { selection: [join(ownerRepoPath, 'escape-link.txt')] }),
      { cookie: owner.cookie }), 400, 'capture/path-escape');
      check('capture:foreign-workspace-repo-not-a-root', await post(runtime.app, '/api/v1/capture/finder/preview', finderBody(
        runtime.bootstrap.workspaceId, { selection: [join(secondRepoPath, 'secret.txt')] }),
      { cookie: owner.cookie }), 400, 'capture/path-outside-roots');
      check('capture:userInitiated-literal-required', await post(runtime.app, '/api/v1/capture/finder/preview', {
        workspaceId: runtime.bootstrap.workspaceId, action: 'review_code',
        selection: [join(ownerRepoPath, 'notes.txt')],
      }, { cookie: owner.cookie }), 400, 'capture/user-action-required');
      check('capture:foreign-screenshot-origin', await post(runtime.app, '/api/v1/capture/screenshots/preview',
        screenshotBody(runtime.bootstrap.workspaceId, { origin: 'https://evil.example' }), { cookie: owner.cookie }),
      400, 'capture/origin-not-allowed');
      check('capture:body-origin-override-field', await post(runtime.app, '/api/v1/capture/screenshots/preview',
        screenshotBody(runtime.bootstrap.workspaceId, { allowedOrigins: [CAPTURE_ORIGIN] }), { cookie: owner.cookie }),
      400, 'capture/invalid-request');
      check('capture:screenshot-image-dataUrl-rejected', await post(runtime.app, '/api/v1/capture/screenshots/preview',
        screenshotBody(runtime.bootstrap.workspaceId, {
          image: { mimeType: 'image/png', width: 800, height: 600, byteLength: 2048, dataUrl: 'data:image/png;base64,AAAA' },
        }), { cookie: owner.cookie }), 400, 'capture/invalid-image');
      const allowedShot = await post(runtime.app, '/api/v1/capture/screenshots/preview',
        screenshotBody(runtime.bootstrap.workspaceId), { cookie: owner.cookie });
      ok('capture:allowlisted-screenshot-origin', allowedShot, 200);
      assert.equal(allowedShot.data.state, 'previewed');
      // Filesystem bytes are untouched by every refused probe.
      assert.equal(fileDigest(join(ownerRepoPath, 'notes.txt')), filesBefore.notes);
      assert.equal(fileDigest(join(secondRepoPath, 'secret.txt')), filesBefore.second);
      assert.equal(fileDigest(join(outsidePath, 'outside.txt')), filesBefore.outside);

      beginGroup('capture-bounds', 'Capture: oversized body');
      const huge = JSON.stringify({ ...finderBody(runtime.bootstrap.workspaceId), padding: 'x'.repeat(2 * 1024 * 1024 + 4096) });
      check('capture:body-too-large', await post(runtime.app, '/api/v1/capture/finder/preview', huge, {
        cookie: owner.cookie,
      }), 413, 'capture/body-too-large');
      assert.ok(repairRoots, 'temp repair roots injected');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Share delegation: cannot grant beyond own rights; cross-tenant refused
// ---------------------------------------------------------------------------
test('V6.4 security matrix: delegated share authority cannot escalate actions or grant outside its own rights', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const db = runtime.db;
      const ownerWorkspaceId = runtime.bootstrap.workspaceId;
      const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(ownerWorkspaceId).org_id;
      seedOwnerProject(runtime, 'p_w165_share_owner');
      db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
        .run('w_w165_owner_unshared', ownerOrgId, 'W165 Owner Unshared Workspace');
      db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
        .run('p_w165_owner_unshared', 'w_w165_owner_unshared', 'W165 Owner Unshared Project', 'greenfield', 'active');
      const target = createShareTargetAccount(runtime, accounts.second);

      beginGroup('share-delegate', 'Share create: actor/createdBy is session-derived; body actor is ignored');
      const grant = await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: ownerWorkspaceId,
        actions: ['read', 'share'],
        actorAccountId: accounts.secondAccountId, createdBy: accounts.secondAccountId,
      }, { cookie: owner.cookie });
      ok('shares:owner-grants-delegate-read-share', grant, 201);
      assert.equal(grant.data.share.createdBy, accounts.ownerAccountId,
        'createdBy is the verified session account, never the body actorAccountId');
      const grantId = grant.data.share.id;
      const snapBefore = snap(db, ['shall_resource_shares', 'shall_resource_share_audit']);

      const delegateList = await get(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${ownerWorkspaceId}`, { cookie: other.cookie });
      ok('shares:delegate-lists-granted-resource', delegateList, 200);
      assert.ok(delegateList.data.shares.some((s) => s.id === grantId));
      const mine = await get(runtime.app, '/api/v1/shares/mine', { cookie: other.cookie });
      ok('shares:delegate-mine', mine, 200);
      assert.ok(mine.data.shares.some((s) => s.id === grantId));
      const thirdMine = await get(runtime.app, '/api/v1/shares/mine', { cookie: otherTenant.cookie });
      ok('shares:third-tenant-mine', thirdMine, 200);
      assert.equal(thirdMine.data.shares.some((s) => s.id === grantId), false);

      beginGroup('share-escalation', 'Delegate cannot mint actions it does not hold or act on unshared resources');
      for (const actions of [['write'], ['execute'], ['delete'], ['read', 'write'], ['approve'], ['cost']]) {
        const escalated = await post(runtime.app, '/api/v1/shares', {
          accountId: target.accountId, resourceType: 'workspace', resourceId: ownerWorkspaceId, actions,
        }, { cookie: other.cookie });
        check(`shares:delegate-escalation:${actions.join(',')}`, escalated, 403, 'shares/forbidden');
      }
      assert.equal(snap(db, ['shall_resource_shares', 'shall_resource_share_audit']), snapBefore,
        'refused escalation attempts wrote no shares or audit rows');

      const validDelegate = await post(runtime.app, '/api/v1/shares', {
        accountId: target.accountId, resourceType: 'workspace', resourceId: ownerWorkspaceId, actions: ['read'],
      }, { cookie: other.cookie });
      ok('shares:delegate-may-grant-an-action-it-holds', validDelegate, 201);
      assert.equal(validDelegate.data.share.createdBy, accounts.secondAccountId);
      assert.equal(validDelegate.data.share.accountId, target.accountId);
      assert.deepEqual(validDelegate.data.share.actions, ['read']);

      const afterValid = snap(db, ['shall_resource_shares']);
      const delegateAudit = await get(runtime.app, `/api/v1/shares/audit?shareId=${grantId}`, { cookie: other.cookie });
      ok('shares:delegate-may-read-audit-of-granted-share', delegateAudit, 200);
      const unsharedList = await get(runtime.app,
        '/api/v1/shares?resourceType=project&resourceId=p_w165_owner_unshared', { cookie: other.cookie });
      check('shares:delegate-list-unshared-resource', unsharedList, [403, 404], /^shares\//);
      const unsharedCreate = await post(runtime.app, '/api/v1/shares', {
        accountId: target.accountId, resourceType: 'project', resourceId: 'p_w165_owner_unshared', actions: ['read'],
      }, { cookie: other.cookie });
      check('shares:delegate-create-unshared-resource', unsharedCreate, [403, 404], /^shares\//);
      assert.equal(snap(db, ['shall_resource_shares']), afterValid, 'unshared-resource attempts wrote no share rows');

      const crossTenantGrant = await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.thirdAccountId, resourceType: 'workspace', resourceId: ownerWorkspaceId, actions: ['read'],
      }, { cookie: other.cookie });
      check('shares:delegate-cross-tenant-target', crossTenantGrant, [403, 404], /^shares\//);
      const ownerCrossTenant = await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.thirdAccountId, resourceType: 'workspace', resourceId: ownerWorkspaceId, actions: ['read'],
      }, { cookie: owner.cookie });
      check('shares:owner-cross-tenant-target', ownerCrossTenant, 403, 'shares/cross-tenant');
      const thirdOnOwner = await get(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${ownerWorkspaceId}`, { cookie: otherTenant.cookie });
      check('shares:third-tenant-cannot-list-owner-resource', thirdOnOwner, [403, 404], /^shares\//);
      const thirdCreate = await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: ownerWorkspaceId, actions: ['read'],
      }, { cookie: otherTenant.cookie });
      check('shares:third-tenant-cannot-create-on-owner-resource', thirdCreate, [403, 404], /^shares\//);

      beginGroup('share-revoke', 'Revocation is immediate and authoritative');
      const revoke = await post(runtime.app, `/api/v1/shares/${grantId}/revoke`, { reason: 'matrix revoke' },
        { cookie: owner.cookie });
      ok('shares:owner-revoke-delegate-grant', revoke, 200);
      assert.ok(revoke.data.share.revokedAt);
      const afterRevokeList = await get(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${ownerWorkspaceId}`, { cookie: other.cookie });
      check('shares:delegate-loses-share-authority-immediately', afterRevokeList, [403, 404], /^shares\//);
      const afterRevokeWorkspace = await get(runtime.app, `/api/v1/workspaces/${ownerWorkspaceId}`, { cookie: other.cookie });
      check('shares:delegate-loses-workspace-read-immediately', afterRevokeWorkspace, [403, 404], /^authz\//);
      const afterRevokeCreate = await post(runtime.app, '/api/v1/shares', {
        accountId: target.accountId, resourceType: 'workspace', resourceId: ownerWorkspaceId, actions: ['read'],
      }, { cookie: other.cookie });
      check('shares:delegate-cannot-create-after-revoke', afterRevokeCreate, [403, 404], /^shares\//);
      assert.ok(db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(grantId).revoked_at);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Offline outbox: per-account commandId isolation, secrets, oversized bodies
// ---------------------------------------------------------------------------
test('V6.4 security matrix: outbox isolates commandIds per account, rejects secret payloads and body overrides, and replays only idempotently', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime, 'p_w165_outbox_owner');
      const otherProject = accounts.second.projectId;
      const outboxBody = (commandId, projectId, promptText, extra = {}) => ({
        commandId, kind: 'prompt.create', scopeType: 'project', scopeId: projectId,
        payload: { promptText, mode: 'ask', ...(extra.payload || {}) },
        ...(extra.maxAttempts !== undefined ? { maxAttempts: extra.maxAttempts } : {}),
      });

      beginGroup('outbox-isolation', 'Outbox: cross-account list/events/resolve/attachments and flush isolation');
      const ownerEntry = await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-owner-cmd-1', ownerProject, 'matrix owner-only outbox prompt'), { cookie: owner.cookie });
      ok('outbox:owner-enqueue', ownerEntry, 201);
      assert.equal(ownerEntry.data.entry.state, 'pending');
      const ownerRowBefore = db.prepare('SELECT * FROM shall_offline_outbox WHERE command_id = ?').get('mx-owner-cmd-1');
      assert.ok(ownerRowBefore);
      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        const list = await get(runtime.app, '/api/v1/outbox?order=desc', { cookie: session.cookie });
        ok(`outbox:${label}-list-own`, list, 200);
        assert.equal(list.data.entries.some((e) => e.commandId === 'mx-owner-cmd-1'), false, 'cannot see another account entry');
        const events = await get(runtime.app, '/api/v1/outbox/events', { cookie: session.cookie });
        ok(`outbox:${label}-events-own`, events, 200);
        assert.equal(events.text.includes('mx-owner-cmd-1'), false, 'events never leak another account commandId');
        check(`outbox:${label}-resolve-owner-command`, await post(runtime.app,
          '/api/v1/outbox/mx-owner-cmd-1/resolve', { action: 'discard' }, { cookie: session.cookie }),
        404, 'outbox/not-found');
        check(`outbox:${label}-attachment-progress-owner-command`, await post(runtime.app,
          '/api/v1/outbox/mx-owner-cmd-1/attachments/att_x/progress',
          { uploadedBytes: 1 }, { cookie: session.cookie }), 404, 'outbox/not-found');
        check(`outbox:${label}-scope-owner-project`, await post(runtime.app, '/api/v1/outbox',
          outboxBody(`mx-${label}-intrude`, ownerProject, 'intrusion prompt'), { cookie: session.cookie }),
        [403, 404], /^authz\//);
      }
      const ownerRowAfter = db.prepare('SELECT state, payload_json FROM shall_offline_outbox WHERE command_id = ?').get('mx-owner-cmd-1');
      assert.equal(ownerRowAfter.state, 'pending', 'foreign probes left the owner outbox state untouched');
      assert.equal(ownerRowAfter.payload_json, ownerRowBefore.payload_json, 'foreign probes left the owner payload untouched');

      beginGroup('outbox-body', 'Outbox: commandId/scope spoof, unknown fields, secret payloads, oversized payloads');
      const rowCountBefore = db.prepare('SELECT COUNT(*) AS n FROM shall_offline_outbox').get().n;
      check('outbox:unknown-actor-field', await post(runtime.app, '/api/v1/outbox', {
        ...outboxBody('mx-spoof-actor', ownerProject, 'actor spoof'), actor: 'owner',
      }, { cookie: owner.cookie }), 400, 'outbox/invalid-input');
      check('outbox:unknown-owner-field', await post(runtime.app, '/api/v1/outbox', {
        ...outboxBody('mx-spoof-owner', ownerProject, 'owner spoof'), ownerId: accounts.ownerUserId,
      }, { cookie: owner.cookie }), 400, 'outbox/invalid-input');
      check('outbox:payload-commandId-mismatch', await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-spoof-command', ownerProject, 'command spoof', { payload: { commandId: 'mx-other-command' } }),
      { cookie: owner.cookie }), 400, 'outbox/invalid-input');
      check('outbox:payload-projectId-mismatch', await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-spoof-project', ownerProject, 'project spoof', { payload: { projectId: otherProject } }),
      { cookie: owner.cookie }), 400, 'outbox/scope-mismatch');
      const sentinels = [];
      for (const key of ['accessToken', 'refreshToken', 'password', 'apiKey', 'clientSecret', 'authorization']) {
        const sentinel = `w165-not-a-real-credential-${key}-value`;
        sentinels.push(sentinel);
        const r = await post(runtime.app, '/api/v1/outbox',
          outboxBody(`mx-secret-${key}`, ownerProject, 'secret probe', { payload: { [key]: sentinel } }),
        { cookie: owner.cookie });
        check(`outbox:secret-key:${key}`, r, 400, 'outbox/secret-rejected');
        assert.equal(r.text.includes(sentinel), false, `secret value for ${key} must never be echoed`);
        assert.ok(String(r.data.details?.path ?? '').endsWith(`$.${key}`), `details.path should name $.\${key}`);
      }
      const urlSecret = await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-secret-url', ownerProject,
          'fetch https://example.invalid/cb?access_token=w165sensitivevalue123'),
      { cookie: owner.cookie });
      check('outbox:secret-value-in-url', urlSecret, 400, 'outbox/secret-rejected');
      assert.equal(urlSecret.text.includes('w165sensitivevalue123'), false);
      const tooBigPayload = await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-oversize-payload', ownerProject, 'x'.repeat(70 * 1024)), { cookie: owner.cookie });
      check('outbox:payload-too-large', tooBigPayload, 413, 'outbox/payload-too-large');
      const hugeRaw = JSON.stringify({ ...outboxBody('mx-oversize-body', ownerProject, 'small'),
        padding: 'x'.repeat(520 * 1024) });
      check('outbox:body-too-large', await post(runtime.app, '/api/v1/outbox', hugeRaw, { cookie: owner.cookie }),
        413, 'outbox/body-too-large');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_offline_outbox').get().n, rowCountBefore,
        'rejected outbox bodies wrote no rows');

      beginGroup('outbox-replay', 'Outbox: idempotent replay and commandId conflict; same commandId is local to an account store');
      const replay = await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-owner-cmd-1', ownerProject, 'matrix owner-only outbox prompt'), { cookie: owner.cookie });
      ok('outbox:same-body-replay-is-200-duplicate', replay, 200);
      assert.equal(replay.data.duplicate, true);
      const conflict = await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-owner-cmd-1', ownerProject, 'the SAME commandId but different text'), { cookie: owner.cookie });
      check('outbox:same-commandId-different-action-conflict', conflict, 409, 'outbox/command-id-conflict');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM shall_offline_outbox WHERE command_id = 'mx-owner-cmd-1'").get().n, 1);

      const otherSameCommand = await post(runtime.app, '/api/v1/outbox',
        outboxBody('mx-owner-cmd-1', otherProject, 'second account own store may reuse the id'), { cookie: other.cookie });
      ok('outbox:commandId-namespace-is-per-account', otherSameCommand, 201);
      const otherList = await get(runtime.app, '/api/v1/outbox', { cookie: other.cookie });
      assert.equal(otherList.data.entries.length, 1, 'the second account sees only its own entry with that commandId');
      assert.equal(otherList.data.entries[0].scopeId, otherProject);

      beginGroup('outbox-flush', 'Outbox: a flush executes only the caller account queue');
      const ownerPromptsBefore = db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(ownerProject).n;
      const otherFlush = await post(runtime.app, '/api/v1/outbox/flush', {}, { cookie: other.cookie });
      ok('outbox:second-flush', otherFlush, 200);
      assert.equal(otherFlush.data.processed, 1);
      assert.equal(otherFlush.data.results[0].outcome, 'acked');
      assert.equal(otherFlush.data.results[0].entry.commandId, 'mx-owner-cmd-1');
      assert.equal(otherFlush.data.results[0].entry.scopeId, otherProject);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(ownerProject).n, ownerPromptsBefore,
        'the second account flush did not create a prompt in the owner project');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(otherProject).n, 1);
      const ownerStillPending = db.prepare("SELECT state FROM shall_offline_outbox WHERE command_id = 'mx-owner-cmd-1'").get();
      assert.equal(ownerStillPending.state, 'pending', 'owner outbox entry untouched by other account flush');

      const ownerFlush = await post(runtime.app, '/api/v1/outbox/flush', {}, { cookie: owner.cookie });
      ok('outbox:owner-flush', ownerFlush, 200);
      assert.equal(ownerFlush.data.processed, 1);
      assert.equal(ownerFlush.data.results[0].outcome, 'acked');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(ownerProject).n, ownerPromptsBefore + 1);
      const again = await post(runtime.app, '/api/v1/outbox/flush', {}, { cookie: owner.cookie });
      ok('outbox:second-flush-is-noop', again, 200);
      assert.equal(again.data.processed, 0);

      const events = await get(runtime.app, '/api/v1/outbox/events', { cookie: owner.cookie });
      ok('outbox:owner-events', events, 200);
      assert.equal(events.text.includes('matrix owner-only outbox prompt'), false, 'outbox events never carry prompt text or secrets');
      for (const sentinel of sentinels) assert.equal(events.text.includes(sentinel), false);
      const tenantFilter = await get(runtime.app,
        `/api/v1/outbox?scopeType=project&scopeId=${ownerProject}`, { cookie: other.cookie });
      ok('outbox:second-filter-owner-scope', tenantFilter, 200);
      assert.equal(tenantFilter.data.entries.length, 0, 'scope filter cannot reveal an inaccessible project entry');
      evidence.boundaries.push({
        id: 'B2', topic: 'outbox-commandId-namespace',
        text: 'commandId is unique inside one account outbox store only. A second account reusing the same commandId '
          + 'creates its own entry and never affects the owner entry; the per-account sqlite store is the isolation boundary '
          + '(documented in v64-outbox-wire.md §1.2).',
      });
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Owner migration: proof/ticket are not credentials; all gates required
// ---------------------------------------------------------------------------
function createSecondLegacyOwner(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const org = runtime.db.prepare('SELECT id FROM organizations WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1').get(owner.tenant_id);
  const userId = 'u_w165_other_owner';
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status, created_at)
    VALUES (?,?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W165 Other Legacy Owner', 'org_owner', 'active', new Date().toISOString());
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(org.id, userId, 'org_owner');
  return userId;
}

async function ownerLinkAttempt(app, { cookie, testUser } = {}) {
  const start = await hit(app, 'POST', '/api/v1/auth/google/start', {
    body: { returnTo: '/v3', intent: 'owner_link' }, ...(cookie ? { cookie } : {}),
  });
  assert.equal(start.status, 200, `owner_link start failed: ${start.text}`);
  assert.equal(start.data.intent, 'owner_link');
  const binding = setCookieInfo(start.res, 'shall_auth_binding');
  assert.ok(binding, 'owner_link start must set the attempt binding cookie');
  const url = new URL(start.data.authorizationUrl);
  if (testUser !== undefined) url.searchParams.set('test_user', String(testUser));
  const authRes = await fetch(url, { redirect: 'manual' });
  assert.equal(authRes.status, 302, `test IdP authorize status ${authRes.status}`);
  const callbackUrl = new URL(authRes.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  return { start, binding, callbackRes };
}

async function verifyOwnerIdentity(app, opts = {}) {
  const attempt = await ownerLinkAttempt(app, opts);
  assert.equal(attempt.callbackRes.status, 302, `owner_link callback failed: ${await attempt.callbackRes.clone().text()}`);
  assert.equal(attempt.callbackRes.headers.get('location'), '/v3?accountMigration=verified');
  const ticket = setCookieInfo(attempt.callbackRes, 'shall_migration_ticket');
  assert.ok(ticket, 'owner_link callback must set the migration ticket cookie');
  assert.equal(setCookieInfo(attempt.callbackRes, 'shall_web_session'), null,
    'migration verification must never mint a session');
  return { ...attempt, ticket, ticketCookie: `shall_migration_ticket=${ticket.value}` };
}

function migrationPost(app, path, body, { cookie, origin = 'http://localhost', headers = {} } = {}) {
  return hit(app, 'POST', path, {
    body,
    headers: {
      ...(origin ? { origin, host: 'localhost' } : {}),
      ...headers,
    },
    ...(cookie ? { cookie } : {}),
  });
}

test('V6.4 security matrix: owner migration proof/ticket cannot authenticate; link needs every gate and cross-account attempts fail closed', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime) => {
      const db = runtime.db;
      const otherUserId = createSecondLegacyOwner(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: otherUserId, key: 'w165-other-link' });
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const ownerAccountId = `acc_${runtime.bootstrap.owner.id}`;
      const ownerUserId = runtime.bootstrap.owner.id;
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE account_id = ?').get(ownerAccountId).n, 0,
        'owner has no session before the migration flow');

      beginGroup('migration-preview', 'Migration preview is read-only and requires a verified identity for eligibility');
      const beforePreview = JSON.stringify(allRows(db));
      const noOrigin = await hit(runtime.app, 'POST', '/api/v1/auth/migration/preview', {
        body: { idempotencyKey: 'w165-mx-preview' }, headers: { origin: 'https://evil.example' },
      });
      check('migration:preview-foreign-origin', noOrigin, 403);
      assert.match(noOrigin.text, /origin not allowed/);
      const previewNoTicket = await migrationPost(runtime.app, '/api/v1/auth/migration/preview',
        { idempotencyKey: 'w165-mx-preview' });
      ok('migration:preview-without-ticket', previewNoTicket, 200);
      assert.equal(previewNoTicket.data.step, 'verify-google');
      assert.equal(previewNoTicket.data.eligible, false);
      assert.equal(JSON.stringify(allRows(db)), beforePreview, 'unverified preview must not write');

      const verified = await verifyOwnerIdentity(runtime.app);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE account_id = ?').get(ownerAccountId).n, 0);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_identities WHERE subject = ?').get(OWNER_USER.sub).n, 0,
        'no owner identity row exists before the explicit link');
      const afterTicket = JSON.stringify(allRows(db));
      const preview = await migrationPost(runtime.app, '/api/v1/auth/migration/preview',
        { idempotencyKey: 'w165-mx-preview' }, { cookie: verified.ticketCookie });
      ok('migration:preview-with-verified-ticket', preview, 200);
      assert.equal(preview.data.step, 'ready');
      assert.equal(preview.data.writes, false);
      assert.equal(preview.data.verifiedIdentity.subject, OWNER_USER.sub);
      assert.equal(JSON.stringify(allRows(db)), afterTicket, 'verified preview must not write');

      beginGroup('migration-proof', 'Owner proof: same-origin + verified ticket required; hash-only at rest; never a credential');
      const ownerProofRow = () => db.prepare('SELECT * FROM shall_account_owner_proofs WHERE owner_user_id = ? ORDER BY issued_at DESC LIMIT 1').get(ownerUserId);
      const proofRowsBefore = snap(db, ['shall_account_owner_proofs', 'shall_account_migration_audit']);
      const proofNoOrigin = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {},
        { cookie: verified.ticketCookie, origin: null });
      check('migration:proof-missing-origin', proofNoOrigin, 403, 'migration/origin-required');
      const proofWrongOrigin = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {},
        { cookie: verified.ticketCookie, origin: 'https://evil.example' });
      check('migration:proof-foreign-origin', proofWrongOrigin, 403);
      const proofNoTicket = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {});
      check('migration:proof-without-ticket', proofNoTicket, 409, 'identity/verification-required');
      assert.equal(snap(db, ['shall_account_owner_proofs', 'shall_account_migration_audit']), proofRowsBefore, 'refused proofs wrote no row');
      const proofRes = await migrationPost(runtime.app, '/api/v1/auth/migration/owner-proof', {},
        { cookie: verified.ticketCookie });
      ok('migration:proof-issued', proofRes, 201);
      const proofToken = proofRes.data.proof.token;
      assert.ok(typeof proofToken === 'string' && proofToken.length >= 32);
      const proofRow = ownerProofRow();
      assert.ok(proofRow, 'owner proof row exists');
      assert.equal(proofRow.token_hash, hashAccountToken(proofToken), 'only the SHA-256 hash is stored');
      assert.equal(JSON.stringify(allRows(db)).includes(proofToken), false, 'raw proof token is never stored');

      check('migration:proof-token-is-not-a-session-cookie', await get(runtime.app, '/api/v1/auth/me',
        { cookie: `shall_web_session=${proofToken}` }), 401);
      check('migration:proof-token-is-not-a-bearer', await get(runtime.app, '/api/v1/state/summary',
        { headers: { authorization: `Bearer ${proofToken}` } }), 401);
      check('migration:ticket-cookie-is-not-a-session', await get(runtime.app, '/api/v1/auth/me',
        { cookie: verified.ticketCookie }), 401);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE account_id = ?').get(ownerAccountId).n, 0);
      assert.equal(ownerProofRow().consumed_at, null);

      beginGroup('migration-link-gates', 'Link requires confirm + same-origin + proof + live verified ticket');
      const proofAtRest = snap(db, ['shall_account_migration_claims', 'shall_account_identities']);
      const linkBody = { confirm: true, idempotencyKey: 'w165-mx-link-1', ownerProofToken: proofToken };
      const noConfirm = await migrationPost(runtime.app, '/api/v1/auth/migration/link',
        { ...linkBody, confirm: undefined }, { cookie: verified.ticketCookie });
      check('migration:link-without-confirm', noConfirm, 400, 'migration/confirm-required');
      const stringConfirm = await migrationPost(runtime.app, '/api/v1/auth/migration/link',
        { ...linkBody, confirm: 'yes' }, { cookie: verified.ticketCookie });
      check('migration:link-string-confirm', stringConfirm, 400, 'migration/confirm-required');
      const noOriginLink = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody,
        { cookie: verified.ticketCookie, origin: null });
      check('migration:link-missing-origin', noOriginLink, 403, 'migration/origin-required');
      const foreignOriginLink = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody,
        { cookie: verified.ticketCookie, origin: 'https://evil.example' });
      check('migration:link-foreign-origin', foreignOriginLink, 403);
      const sameSiteLink = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody,
        { cookie: verified.ticketCookie, headers: { 'sec-fetch-site': 'same-site' } });
      check('migration:link-same-site-fetch-metadata', sameSiteLink, 403);
      const noProof = await migrationPost(runtime.app, '/api/v1/auth/migration/link',
        { confirm: true, idempotencyKey: 'w165-mx-link-1' }, { cookie: verified.ticketCookie });
      check('migration:link-without-proof', noProof, 400, 'migration/proof-required');
      const noTicket = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody);
      check('migration:link-without-ticket', noTicket, 409, 'identity/verification-required');
      const crossAccountLink = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody,
        { cookie: other.cookie });
      check('migration:link-from-other-account-session-without-ticket', crossAccountLink, 409, 'identity/verification-required');
      assert.equal(snap(db, ['shall_account_migration_claims', 'shall_account_identities']), proofAtRest,
        'refused link gates wrote no claim or identity');
      assert.equal(ownerProofRow().consumed_at, null,
        'refused link gates did not consume the owner proof');

      beginGroup('migration-cross-account', 'A second verified identity already linked elsewhere cannot link the local owner');
      const otherTicket = await verifyOwnerIdentity(runtime.app, { testUser: 1 });
      const collisionPreview = await migrationPost(runtime.app, '/api/v1/auth/migration/preview',
        { idempotencyKey: 'w165-mx-collision' }, { cookie: otherTicket.ticketCookie });
      ok('migration:other-identity-preview', collisionPreview, 200);
      assert.equal(collisionPreview.data.verifiedIdentity.subject, SECOND_USER.sub);
      assert.equal(collisionPreview.data.eligible, false, 'a collision is not eligible');
      const collisionLink = await migrationPost(runtime.app, '/api/v1/auth/migration/link',
        { confirm: true, idempotencyKey: 'w165-mx-collision', ownerProofToken: proofToken },
        { cookie: otherTicket.ticketCookie });
      check('migration:collision-identity-cannot-link-owner', collisionLink, 409, 'identity/collision');
      assert.equal(snap(db, ['shall_account_migration_claims', 'shall_account_identities']), proofAtRest,
        'collision attempt wrote no claim or identity');
      assert.equal(ownerProofRow().consumed_at, null,
        'collision attempt did not consume the owner proof');

      // Session-bound migration endpoints refuse the non-owner outright.
      check('migration:status-non-owner', await get(runtime.app, '/api/v1/auth/migration/status',
        { cookie: other.cookie }), 403, 'migration/owner-required');
      check('migration:rollback-non-owner', await migrationPost(runtime.app, '/api/v1/auth/migration/rollback',
        { claimId: 'claim_missing', reason: 'not mine', confirm: true }, { cookie: other.cookie }),
      403, 'migration/owner-required');

      beginGroup('migration-link', 'The explicit link succeeds, never mints a session, and replays idempotently');
      const linkRes = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody,
        { cookie: verified.ticketCookie });
      ok('migration:valid-link', linkRes, 200);
      assert.equal(linkRes.data.linked, true);
      assert.equal(linkRes.data.idempotent, false);
      assert.equal(linkRes.data.signedIn, false);
      assert.equal(setCookieInfo(linkRes.res, 'shall_web_session'), null, 'link never sets a session cookie');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions WHERE account_id = ?').get(ownerAccountId).n, 0,
        'link created no session row for the owner');
      assert.ok(ownerProofRow().consumed_at);
      const afterLink = JSON.stringify(allRows(db));
      const replay = await migrationPost(runtime.app, '/api/v1/auth/migration/link', linkBody,
        { cookie: verified.ticketCookie });
      ok('migration:idempotent-link-replay', replay, 200);
      assert.equal(replay.data.idempotent, true);
      assert.equal(replay.data.linked, true);
      assert.equal(replay.data.claimId, linkRes.data.claimId);
      assert.equal(setCookieInfo(replay.res, 'shall_web_session'), null, 'replay never sets a session cookie');
      assert.equal(JSON.stringify(allRows(db)), afterLink, 'idempotent replay wrote nothing');

      const owner = await signIn(runtime.app);
      const statusRes = await get(runtime.app, '/api/v1/auth/migration/status', { cookie: owner.cookie });
      ok('migration:owner-status-after-link', statusRes, 200);
      assert.equal(statusRes.data.isInstanceOwner, true);
      assert.equal(statusRes.data.linked, true);
      assert.equal(statusRes.data.claims.length, 1);
      assert.equal(statusRes.text.includes(proofToken), false, 'status never echoes the proof');
      assert.equal(statusRes.text.includes(verified.ticket.value), false, 'status never echoes the ticket');
      assert.equal(statusRes.text.includes(CLIENT_SECRET), false);
      const otherStatus = await get(runtime.app, '/api/v1/auth/migration/status', { cookie: other.cookie });
      check('migration:non-owner-status-still-403-after-owner-link', otherStatus, 403, 'migration/owner-required');
      // Adding a proof bearer header to an already-authenticated owner request grants nothing (ignored).
      ok('migration:proof-bearer-header-adds-nothing-with-a-real-session', await get(runtime.app, '/api/v1/state/summary',
        { cookie: owner.cookie, headers: { authorization: `Bearer ${proofToken}` } }), 200);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 7. Provider OAuth callback: state/binding mismatch, replay, cross-account
// ---------------------------------------------------------------------------
test('V6.4 security matrix: provider OAuth callback rejects state/binding mismatch, replay and cross-account attempts; connections stay scoped', async () => {
  const provider = await startIdp();
  try {
    let verifyCalls = 0;
    await withMatrixRuntime(provider, async (runtime, ctx) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const { vaultEnv } = ctx;
      beginGroup('provider-callback', 'OAuth callback: state, binding cookie, cross-account attempt and replay');

      const begin = await post(runtime.app, `/api/v1/plugins/connections/${FIXTURE_PROVIDER}/begin`, {
        returnTarget: { windowId: 'matrix-window', route: '/v3' },
        workspaceId: runtime.bootstrap.workspaceId,
      }, { cookie: owner.cookie });
      ok('provider:owner-begin', begin, 200);
      const state = new URL(begin.data.authorizationUrl).searchParams.get('state');
      assert.match(state, /^[A-Za-z0-9_-]{43}$/);
      const binding = setCookieInfo(begin.res, 'shall_plugin_connection_binding');
      assert.ok(binding, 'begin sets the attempt binding cookie');
      assert.equal(begin.text.includes(binding.value), false, 'begin JSON never echoes the raw binding cookie');
      const callbackPath = `/api/v1/plugins/connections/${FIXTURE_PROVIDER}/callback?code=matrix-code&state=${encodeURIComponent(state)}`;
      const bindingOnly = `shall_plugin_connection_binding=${binding.value}`;

      // Wrong tenant/account state presentation: B (same tenant) gets 403 before verification.
      const crossAccount = await get(runtime.app, callbackPath, { cookie: other.cookie });
      check('provider:cross-account-state-use', crossAccount, 403, 'authz/forbidden');
      assert.equal(verifyCalls, 0, 'cross-account attempt never reached the token verifier');
      assert.equal(vaultEnv.store.size, 0, 'cross-account attempt stored no credential');
      const crossTenant = await get(runtime.app, callbackPath, { cookie: otherTenant.cookie });
      check('provider:cross-tenant-state-use', crossTenant, 403, 'authz/forbidden');
      assert.equal(verifyCalls, 0);

      // Signed-out with no/wrong binding cookie: the state is NOT a bearer credential.
      const noCookie = await get(runtime.app, callbackPath);
      check('provider:state-without-cookie', noCookie, 401, 'auth/not-signed-in');
      const wrongCookie = await get(runtime.app, callbackPath, {
        headers: { cookie: `shall_plugin_connection_binding=${randomBytes(32).toString('base64url')}` },
      });
      check('provider:state-with-wrong-binding-cookie', wrongCookie, 401, 'auth/not-signed-in');
      assert.equal(verifyCalls, 0, 'binding mismatch never reached the verifier');

      // Wrong state with the owner session is refused and does not consume the pending attempt.
      const wrongState = await get(runtime.app,
        `/api/v1/plugins/connections/${FIXTURE_PROVIDER}/callback?code=matrix-code&state=matrix-not-the-state`,
        { cookie: owner.cookie });
      check('provider:wrong-state', wrongState, 400, 'state_mismatch');
      const wrongProvider = await get(runtime.app,
        `/api/v1/plugins/connections/other-provider/callback?code=matrix-code&state=${encodeURIComponent(state)}`,
        { cookie: owner.cookie });
      check('provider:wrong-provider', wrongProvider, 409, 'provider_mismatch');
      assert.equal(verifyCalls, 0);

      // Still pending: the browser-style callback (binding cookie only, no Strict session) succeeds once.
      const completed = await get(runtime.app, callbackPath, { headers: { cookie: bindingOnly } });
      ok('provider:binding-cookie-only-completes', completed, 200);
      assert.equal(completed.data.status, 'Connected');
      assert.equal(verifyCalls, 1);
      assert.equal(vaultEnv.store.size, 1);
      assert.equal(completed.text.includes(FIXTURE_ACCESS_TOKEN), false, 'callback response never echoes the access token');
      assert.equal(completed.text.includes(binding.value), false, 'callback response never echoes the binding cookie');
      assert.equal(completed.text.includes(state), false, 'callback response never echoes the OAuth state');

      const list = await get(runtime.app, '/api/v1/plugins/connections', { cookie: owner.cookie });
      ok('provider:owner-list', list, 200);
      assert.equal(list.data.connections.length, 1);
      const connectionId = list.data.connections[0].id;
      assert.equal(list.data.scope.userKey, accounts.ownerUserId);
      assert.equal(list.text.includes(FIXTURE_ACCESS_TOKEN), false, 'connection list never exposes credentials');
      assert.equal(list.text.includes(state), false);

      // Replay of the consumed callback is rejected and never re-runs the exchange.
      const replay = await get(runtime.app, callbackPath, { headers: { cookie: bindingOnly } });
      check('provider:callback-replay', replay, 409, 'attempt_replayed');
      assert.equal(verifyCalls, 1, 'replay never invokes the verifier again');
      assert.equal(vaultEnv.store.size, 1);

      beginGroup('provider-idor', 'Connections: cross-account list/disconnect/default; body scope override');
      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        const foreignList = await get(runtime.app, '/api/v1/plugins/connections', { cookie: session.cookie });
        ok(`provider:${label}-list`, foreignList, 200);
        assert.equal(foreignList.data.connections.some((c) => c.id === connectionId), false);
        assert.equal(foreignList.text.includes(connectionId), false, 'foreign list never includes the owner connection id');
        check(`provider:${label}-disconnect-owner-connection`, await post(runtime.app,
          `/api/v1/plugins/connections/${connectionId}/disconnect`, {}, { cookie: session.cookie }), 404, 'not_found');
        check(`provider:${label}-default-owner-connection`, await post(runtime.app,
          `/api/v1/plugins/connections/${connectionId}/default`, {}, { cookie: session.cookie }), 404, 'not_found');
        check(`provider:${label}-begin-in-owner-workspace`, await post(runtime.app,
          `/api/v1/plugins/connections/${FIXTURE_PROVIDER}/begin`,
          { returnTarget: { windowId: 'matrix' }, workspaceId: runtime.bootstrap.workspaceId }, { cookie: session.cookie }),
        [403, 404], /^authz\//);
      }
      const ownerAfter = await get(runtime.app, '/api/v1/plugins/connections', { cookie: owner.cookie });
      assert.equal(ownerAfter.data.connections.length, 1, 'owner connection survives foreign probes');
      assert.equal(vaultEnv.store.size, 1);

      // Body userKey/owner fields are never scope inputs: B beginning in its own workspace stays B.
      const bBegin = await post(runtime.app, `/api/v1/plugins/connections/${FIXTURE_PROVIDER}/begin`, {
        returnTarget: { windowId: 'matrix-b' }, workspaceId: accounts.second.workspaceId,
        userKey: accounts.ownerUserId, ownerId: accounts.ownerUserId,
      }, { cookie: other.cookie });
      ok('provider:second-begin-with-body-userKey-override', bBegin, 200);
      const bList = await get(runtime.app, `/api/v1/plugins/connections`, { cookie: other.cookie });
      assert.equal(bList.data.scope.userKey, accounts.secondUserId, 'scope.userKey is the verified session user');
    }, {
      pluginConnectionVerify: async () => {
        verifyCalls += 1;
        return {
          identity: { subject: 'matrix-fixture-subject', displayName: 'Matrix Fixture Account' },
          grantedScopes: ['read:account'],
          credentials: { accessToken: FIXTURE_ACCESS_TOKEN },
          expiresIn: 3600,
        };
      },
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 8. Repair: non-owner 403, unsafe target/symlink, TOCTOU and backup conflict
// ---------------------------------------------------------------------------
test('V6.4 security matrix: repair controls are owner-only; unsafe targets, symlink, stale plan and backup conflict fail closed', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime, ctx) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const { dir, repairRoots: roots } = ctx;
      const DAY = 24 * 60 * 60 * 1000;
      const NOW_MS = Date.now();
      const DEAD_PID = 4242;
      const DEAD_LOCK_PID = 4243;
      const oversizedLog = join(roots.logDir, 'local-runtime.log');
      const oldCache = join(roots.cacheDir, 'old-cache.bin');
      const outsideTarget = join(dir, 'repair-outside-target.bin');
      const writePid = () => writeFileSync(join(roots.runDir, 'local-runtime.json'), `${JSON.stringify({
        schema: 1, pid: DEAD_PID, state: 'running', host: '127.0.0.1',
        repoRoot: '/opt/shall-fixture', entry: '/opt/shall-fixture/apps/local-runtime/src/server.js',
        requestedPort: 3999, port: 3999, url: 'http://127.0.0.1:3999/', cockpitAutostart: false,
        startedAt: '2026-12-21T00:00:00.000Z',
      }, null, 2)}\n`);
      writePid();
      writeFileSync(join(roots.runDir, 'local-runtime.lock'), JSON.stringify({ pid: DEAD_LOCK_PID, createdAt: new Date(NOW_MS).toISOString() }));
      // Sparse 5 MiB log (over the planner's log size threshold) — never read into memory.
      const fd = openSync(oversizedLog, 'wx', 0o600);
      try { ftruncateSync(fd, 5 * 1024 * 1024 + 2048); writeSync(fd, 'matrix-log-body', 0); } finally { closeSync(fd); }
      writeFileSync(oldCache, 'old cache bytes');
      const old = new Date(NOW_MS - 30 * DAY);
      utimesSync(oldCache, old, old);
      writeFileSync(join(roots.tempDir, 'old-scratch.tmp'), 'old temp bytes');
      utimesSync(join(roots.tempDir, 'old-scratch.tmp'), old, old);
      writeFileSync(outsideTarget, 'outside repair target bytes');
      utimesSync(outsideTarget, old, old);
      writeFileSync(join(roots.dataDir, 'owner-notes.txt'), 'owner data must not change');
      writeFileSync(join(roots.dataDir, 'owner-credentials.json'), '{"token":"w165-owner-secret-sentinel"}');
      writeFileSync(join(roots.backupDir, 'owner-backup.bak'), 'preexisting owner backup');

      const ownerPreview = () => post(runtime.app, '/api/v1/repairs/preview', {}, { cookie: owner.cookie });
      const apply = (body, cookie) => post(runtime.app, '/api/v1/repairs/apply', body, cookie ? { cookie } : {});
      const files = () => JSON.stringify({
        log: fileDigest(oversizedLog), cache: fileDigest(oldCache), temp: fileDigest(join(roots.tempDir, 'old-scratch.tmp')),
        pid: fileDigest(join(roots.runDir, 'local-runtime.json')), lock: fileDigest(join(roots.runDir, 'local-runtime.lock')),
        data: fileDigest(join(roots.dataDir, 'owner-notes.txt')),
        creds: fileDigest(join(roots.dataDir, 'owner-credentials.json')),
        outside: fileDigest(outsideTarget), ownerBackup: fileDigest(join(roots.backupDir, 'owner-backup.bak')),
      });

      beginGroup('repair-authz', 'Repair: only the instance owner reaches preview/apply/audit');
      const first = await ownerPreview();
      ok('repair:owner-preview', first, 200);
      assert.equal(first.data.plan.status, 'preview');
      const fingerprint0 = first.data.fingerprint;
      assert.match(fingerprint0, /^[0-9a-f]{64}$/);
      assert.ok(first.data.plan.actions.some((a) => a.kind === 'prune-cache'));
      const repairAuditPath = join(dir, 'data', 'repair-audit.sqlite');
      const auditExistsAfterPreview = existsSync(repairAuditPath);
      assert.equal(auditExistsAfterPreview, false, 'repair preview never creates the audit database');
      const filesBeforeDenied = files();

      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        check(`repair:${label}-preview`, await post(runtime.app, '/api/v1/repairs/preview', {}, { cookie: session.cookie }),
          403, 'authz/route-not-wired');
        check(`repair:${label}-apply`, await apply({ planFingerprint: fingerprint0, confirm: true }, session.cookie),
          403, 'authz/route-not-wired');
        check(`repair:${label}-audit`, await get(runtime.app, '/api/v1/repairs/audit', { cookie: session.cookie }),
          403, 'authz/route-not-wired');
      }
      assert.equal(files(), filesBeforeDenied, 'non-owner repair probes changed no target bytes');
      assert.equal(existsSync(repairAuditPath), false, 'non-owner repair probes created no audit database');

      beginGroup('repair-toctou', 'Repair: a changed plan fingerprint is refused (stale) with no mutation');
      utimesSync(oldCache, new Date(), new Date());
      const filesBeforeStale = files();
      const stale = await apply({ planFingerprint: fingerprint0, confirm: true, confirmedBy: 'matrix' }, owner.cookie);
      check('repair:stale-plan-refused', stale, 409, 'repair/plan-stale');
      assert.equal(files(), filesBeforeStale, 'stale apply left every target untouched');
      utimesSync(oldCache, old, old); // restore the expired cache entry for the next probes
      // Validation gates: confirm is literal true and only the owner can try.
      const missingConfirm = await apply({ planFingerprint: fingerprint0 }, owner.cookie);
      check('repair:confirmation-required', missingConfirm, 400, 'repair/confirmation-required');
      const wrongFingerprint = await apply({ planFingerprint: 'f'.repeat(64), confirm: true }, owner.cookie);
      check('repair:forged-fingerprint-refused', wrongFingerprint, 409, 'repair/plan-stale');

      beginGroup('repair-unsafe', 'Repair: unexpected target, symlink escape, oversized request body');
      writeFileSync(join(roots.logDir, 'unexpected.bin'), 'not an allow-listed log');
      const unsafePreview = await ownerPreview();
      ok('repair:unexpected-log-target-preview', unsafePreview, 200);
      assert.equal(unsafePreview.data.plan.status, 'refused');
      assert.ok(unsafePreview.data.plan.refusalReasons.includes('not-allowlisted-log'));
      unlinkSync(join(roots.logDir, 'unexpected.bin'));

      const filesBeforeSymlink = files();
      symlinkSync(outsideTarget, join(roots.cacheDir, 'escape-link.bin'));
      const symlinkPreview = await ownerPreview();
      ok('repair:symlink-cache-preview', symlinkPreview, 200);
      assert.equal(symlinkPreview.data.plan.status, 'refused');
      assert.ok(symlinkPreview.data.plan.refusalReasons.includes('symlink-escape'));
      const refusedApply = await apply({ planFingerprint: symlinkPreview.data.fingerprint, confirm: true }, owner.cookie);
      check('repair:symlink-refused-apply', refusedApply, 409);
      assert.equal(fileDigest(outsideTarget), JSON.parse(filesBeforeSymlink).outside, 'symlink target untouched');
      assert.equal(lstatSync(join(roots.cacheDir, 'escape-link.bin')).isSymbolicLink(), true);
      unlinkSync(join(roots.cacheDir, 'escape-link.bin'));

      check('repair:body-too-large', await post(runtime.app, '/api/v1/repairs/preview',
        '{"padding":"' + 'x'.repeat(70 * 1024) + '"}', { cookie: owner.cookie }), 413, 'repair/body-too-large');
      check('repair:non-object-body', await post(runtime.app, '/api/v1/repairs/preview', '[]', { cookie: owner.cookie }),
        400, 'repair/invalid-body');

      beginGroup('repair-backup-conflict', 'Repair: an existing backup path blocks the whole apply');
      const fresh = await ownerPreview();
      ok('repair:fresh-preview', fresh, 200);
      assert.equal(fresh.data.plan.status, 'preview');
      const prune = fresh.data.plan.actions.find((a) => a.kind === 'prune-cache');
      assert.ok(prune?.backup?.relativePath, 'planner gives the deterministic backup path');
      const backupPath = join(roots.backupDir, prune.backup.relativePath);
      assert.equal(backupPath.startsWith(roots.backupDir + '/'), true, 'backup path stays inside the temp backup root');
      mkdirSync(dirname(backupPath), { recursive: true });
      writeFileSync(backupPath, 'pre-existing backup that must not be overwritten');
      const filesBeforeConflict = files();
      const conflict = await apply({ planFingerprint: fresh.data.fingerprint, confirm: true, confirmedBy: 'matrix' }, owner.cookie);
      // Observed: backup-conflict is refused WITHOUT mutation but mapped to HTTP 500
      // (repairExecutor.js refuse(code, code === 'repair/precondition-changed' ? 409 : 500)).
      // Documented contract in v64-repair-api.md lists 409 — recorded as defect D1 below.
      recordProbe('repair:backup-conflict-code', conflict, conflict.data?.code === 'repair/backup-conflict',
        '400/409/500 with body code repair/backup-conflict');
      assert.equal(conflict.data?.code, 'repair/backup-conflict');
      assert.ok([409, 500].includes(conflict.status), `backup-conflict must fail closed (got ${conflict.status})`);
      assert.equal(files(), filesBeforeConflict, 'backup-conflict refusal left every target and backup untouched');
      assert.equal(fileDigest(backupPath), digest('pre-existing backup that must not be overwritten'));
      assert.equal(existsSync(oldCache), true, 'the cache entry still exists after the refused apply');
      if (conflict.status !== 409) {
        evidence.defects.push({
          id: 'D1', severity: 'low', category: 'status-mapping-contract-mismatch',
          title: 'repair/backup-conflict is returned as HTTP 500 instead of the documented HTTP 409',
          contract: 'docs/implementation/workstreams/v64-repair-api.md §1 status table: 409 repair/backup-conflict.',
          observed: `POST /api/v1/repairs/apply with an existing deterministic backup file -> HTTP ${conflict.status}, body.code=repair/backup-conflict (fail-closed; zero mutation).`,
          reproduction: '1) owner preview with an expired cache entry -> fingerprint + plan.actions[prune-cache].backup.relativePath; '
            + '2) create that file under backupDir; 3) POST /apply {planFingerprint, confirm:true}.',
          location: 'apps/local-runtime/src/repairExecutor.js — backup preflight catch: refuse(code, code === "repair/precondition-changed" ? 409 : 500) around the backup step.',
          impact: 'A conflict is an expected client-visible precondition outcome; 500 triggers generic failure handling/retry UX and contradicts the documented 409. No filesystem state changes, no data loss, no auth bypass.',
          fixNotApplied: 'Reported only; product code is outside this workstream scope.',
        });
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 9. Emergency controls: cross-account/cross-tenant stops, idempotency keys
// ---------------------------------------------------------------------------
test('V6.4 security matrix: emergency stops are tenant/actor scoped; replay is idempotent and foreign actions mutate nothing', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const db = runtime.db;
      const emergencyTables = ['emergency_stops', 'emergency_stop_events', 'emergency_stop_targets', 'emergency_freeze_scopes'];

      beginGroup('emergency-idor', 'Emergency: cross-account/cross-tenant stop read, confirm, resume and create');
      const created = await post(runtime.app, '/api/v1/emergency/stops', {
        control: 'pause_workspace', scope: { type: 'workspace', id: runtime.bootstrap.workspaceId },
        reason: 'w165 matrix pause',
      }, { cookie: owner.cookie });
      ok('emergency:owner-pause-workspace', created, 201);
      const stopId = created.data.stopId;
      assert.ok(stopId);
      assert.equal(created.data.requestedBy.accountId, accounts.ownerAccountId);
      const afterStop = snap(db, emergencyTables);

      for (const [label, session] of [['second', other], ['third', otherTenant]]) {
        check(`emergency:${label}-get-stop`, await get(runtime.app, `/api/v1/emergency/stops/${stopId}`,
          { cookie: session.cookie }), 404, 'emergency/not-found');
        check(`emergency:${label}-get-stop-effects`, await get(runtime.app, `/api/v1/emergency/stops/${stopId}/effects`,
          { cookie: session.cookie }), 404, 'emergency/not-found');
        check(`emergency:${label}-get-stop-audit`, await get(runtime.app, `/api/v1/emergency/stops/${stopId}/audit`,
          { cookie: session.cookie }), 404, 'emergency/not-found');
        for (const action of ['reconcile', 'confirm', 'acknowledge', 'resume']) {
          check(`emergency:${label}-${action}-owner-stop`, await post(runtime.app,
            `/api/v1/emergency/stops/${stopId}/${action}`, action === 'resume' ? { force: true } : {},
            { cookie: session.cookie }), [403, 404], /^emergency\//);
        }
        const list = await get(runtime.app, '/api/v1/emergency/stops?includeResumed=1', { cookie: session.cookie });
        ok(`emergency:${label}-list`, list, 200);
        assert.equal(list.data.stops.some((s) => s.stopId === stopId), false, 'foreign stop not listed');
        const effects = await get(runtime.app, '/api/v1/emergency/effects?includeResumed=1', { cookie: session.cookie });
        ok(`emergency:${label}-effects`, effects, 200);
        assert.equal(effects.data.stops.some((s) => s.stopId === stopId), false, 'foreign stop not in aggregate effects');
        check(`emergency:${label}-create-on-owner-workspace`, await post(runtime.app, '/api/v1/emergency/stops', {
          control: 'pause_workspace', scope: { type: 'workspace', id: runtime.bootstrap.workspaceId }, reason: 'injected',
        }, { cookie: session.cookie }), [403, 404], /^emergency\//);
      }
      assert.equal(snap(db, emergencyTables), afterStop, 'refused emergency IDOR probes wrote no rows');
      const ownerAfter = await get(runtime.app, `/api/v1/emergency/stops/${stopId}`, { cookie: owner.cookie });
      ok('emergency:owner-stop-still-visible', ownerAfter, 200);
      assert.equal(ownerAfter.data.status, created.data.status ?? ownerAfter.data.status);

      beginGroup('emergency-idempotency', 'Emergency: Idempotency-Key replay is per actor and conflict checked');
      const idemBody = {
        control: 'pause_all_authorized_jobs', reason: 'w165 matrix idempotency',
        idempotencyKey: 'w165-mx-idem-1',
      };
      const idem = await post(runtime.app, '/api/v1/emergency/stops', idemBody, { cookie: owner.cookie });
      ok('emergency:idempotent-first-create', idem, 201);
      assert.equal(idem.data.idempotent, undefined);
      const stopCountAfterFirst = db.prepare('SELECT COUNT(*) AS n FROM emergency_stops').get().n;
      const afterIdem = snap(db, emergencyTables);
      const replay = await post(runtime.app, '/api/v1/emergency/stops', idemBody, { cookie: owner.cookie });
      ok('emergency:idempotent-replay', replay, 200);
      assert.equal(replay.data.idempotent, true);
      assert.equal(replay.data.stopId, idem.data.stopId);
      assert.equal(snap(db, emergencyTables), afterIdem, 'same-key replay wrote no extra row or event');
      const conflict = await post(runtime.app, '/api/v1/emergency/stops', {
        control: 'pause_workspace', scope: { type: 'workspace', id: runtime.bootstrap.workspaceId },
        idempotencyKey: 'w165-mx-idem-1',
      }, { cookie: owner.cookie });
      check('emergency:idempotency-key-conflict', conflict, 409, 'emergency/idempotency-conflict');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM emergency_stops').get().n, stopCountAfterFirst);
      const headerMismatch = await post(runtime.app, '/api/v1/emergency/stops', {
        control: 'pause_all_authorized_jobs', idempotencyKey: 'w165-mx-other',
      }, { cookie: owner.cookie, headers: { 'idempotency-key': 'w165-mx-header' } });
      check('emergency:idempotency-header-body-mismatch', headerMismatch, 400, 'emergency/invalid-input');

      // The same idempotency key is scoped to the actor account: the second account gets its own row.
      const otherIdem = await post(runtime.app, '/api/v1/emergency/stops', {
        ...idemBody, requestedBy: accounts.ownerUserId, actorAccountId: accounts.ownerAccountId,
      }, { cookie: other.cookie });
      ok('emergency:idempotency-key-is-per-actor', otherIdem, 201);
      assert.notEqual(otherIdem.data.stopId, idem.data.stopId);
      assert.equal(otherIdem.data.requestedBy.accountId, accounts.secondAccountId,
        'requestedBy stays the verified session account even when the body tries to override it');
      const ownerReplayAgain = await post(runtime.app, '/api/v1/emergency/stops', idemBody, { cookie: owner.cookie });
      ok('emergency:owner-replay-still-same-stop', ownerReplayAgain, 200);
      assert.equal(ownerReplayAgain.data.stopId, idem.data.stopId);
      const thirdList = await get(runtime.app, '/api/v1/emergency/stops?includeResumed=1', { cookie: otherTenant.cookie });
      assert.equal(thirdList.data.stops.length, 0, 'third tenant sees no stops');

      beginGroup('emergency-bounds', 'Emergency: oversized body');
      const huge = JSON.stringify({ control: 'pause_all_authorized_jobs', padding: 'x'.repeat(140 * 1024) });
      const oversize = await post(runtime.app, '/api/v1/emergency/stops', huge, { cookie: owner.cookie });
      assert.equal(oversize.status, 413, `expected 413, got ${oversize.status} ${oversize.text.slice(0, 120)}`);
      recordProbe('emergency:body-too-large', oversize, true, '413');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 10. Secret scanning: error responses, DB/audit rows and on-disk state
// ---------------------------------------------------------------------------
test('V6.4 security matrix: error responses, audit rows and on-disk state never leak tokens, cookies, proof or client secrets', async () => {
  const provider = await startIdp();
  try {
    await withMatrixRuntime(provider, async (runtime, ctx) => {
      const accounts = await prepareAccounts(runtime);
      const { owner, other, otherTenant } = accounts;
      const db = runtime.db;
      const { dir } = ctx;
      const secrets = [owner.token, other.token, otherTenant.token, CLIENT_SECRET];
      const secretValue = 'w165-SECRET-SENTINEL-never-echo-9f3a2c';
      const forbiddenText = (text) => secrets.filter((secret) => text.includes(secret));

      beginGroup('secret-scan', 'Secret scan: session tokens, client secret, proof tokens, outbox secrets');
      // No raw session token or client secret is persisted in any table (queries/DB text).
      assert.deepEqual(forbiddenText(JSON.stringify(allRows(db))), [], 'raw session token/client secret never stored in a table');
      const errors = [];
      const scan = (r) => { errors.push(r); return r; };
      scan(await get(runtime.app, '/api/v1/auth/me'));
      scan(await get(runtime.app, '/api/v1/capture/previews'));
      scan(await get(runtime.app, '/api/v1/outbox', { cookie: 'shall_web_session=deadbeefdeadbeef' }));
      scan(await get(runtime.app, '/api/v1/auth/me', { cookie: 'shall_web_session=deadbeefdeadbeef' }));
      scan(await post(runtime.app, '/api/v1/shares', {
        accountId: accounts.secondAccountId, resourceType: 'workspace',
        resourceId: runtime.bootstrap.workspaceId, actions: ['not-an-action'],
      }, { cookie: owner.cookie }));
      scan(await post(runtime.app, '/api/v1/outbox', {
        commandId: 'mx-secret-scan', kind: 'prompt.create', scopeType: 'project',
        scopeId: accounts.second.projectId, payload: { promptText: 'x', accessToken: secretValue },
      }, { cookie: other.cookie }));
      scan(await post(runtime.app, '/api/v1/emergency/stops', { control: 'not-a-control' }, { cookie: owner.cookie }));
      scan(await get(runtime.app, '/api/v1/repairs/audit?limit=0', { cookie: owner.cookie }));
      scan(await post(runtime.app, '/api/v1/auth/migration/preview', { idempotencyKey: 'w165-scan' },
        { headers: { origin: 'https://evil.example' } }));
      scan(await post(runtime.app, '/api/v1/auth/migration/owner-proof', {}, {
        headers: { origin: 'http://localhost', host: 'localhost' },
      }));
      scan(await post(runtime.app, '/api/v1/capture/finder/preview', {
        userInitiated: true, workspaceId: runtime.bootstrap.workspaceId, action: 'review_code',
        selection: ['/tmp/w165-does-not-matter'], roots: ['/tmp'],
      }, { cookie: owner.cookie }));
      scan(await post(runtime.app, '/api/v1/auth/migration/preview', '{"padding":"' + 'x'.repeat(130 * 1024) + '"}', {
        headers: { origin: 'http://localhost', host: 'localhost' },
      }));
      for (const r of errors) {
        assert.ok(r.status >= 400, 'scan targets are error responses');
        assert.deepEqual(forbiddenText(r.text), [], `error response must not contain a session token/client secret: ${r.status} ${r.text.slice(0, 80)}`);
        assert.equal(r.text.includes(secretValue), false, 'error response must not echo a submitted secret value');
        assert.equal(/\n\s+at\s/.test(r.text), false, 'error response must not expose a stack trace');
        assert.equal(r.text.includes('/Users/'), false, 'error response must not expose an absolute host path');
        assert.equal(/error\.stack|stackTrace|"stack"/.test(r.text), false, 'error response must not include a stack field');
      }
      const oversizeMigration = errors.at(-1);
      check('migration:body-too-large', oversizeMigration, 413, 'migration/body-too-large');
      // The submitted outbox secret must never have reached any table/audit row.
      assert.equal(JSON.stringify(allRows(db)).includes(secretValue), false, 'submitted secret value never persisted');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM shall_offline_outbox').get().n, 0, 'secret payload left no outbox row');

      // Scan every file under the temp data dir (incl. sqlite, json state and logs if any).
      const hits = [];
      let scannedFiles = 0;
      const walk = (path) => {
        for (const entry of readdirSync(path, { withFileTypes: true })) {
          const full = join(path, entry.name);
          if (entry.isDirectory()) { walk(full); continue; }
          if (!entry.isFile()) continue;
          if (statSync(full).size > 32 * 1024 * 1024) continue;
          scannedFiles += 1;
          const text = readFileSync(full).toString('utf8');
          if (forbiddenText(text).length) hits.push(full);
        }
      };
      walk(dir);
      assert.deepEqual(hits, [], 'no raw session token/client secret in any on-disk file (audit ledgers, sqlite, state json)');
      evidence.scan = {
        responseSamples: errors.length,
        secretSentinels: secrets.length,
        onDiskFilesScanned: scannedFiles,
        rawSecretFindings: 0,
      };
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 11. Evidence ledger (written only when explicitly requested)
// ---------------------------------------------------------------------------
test('V6.4 security matrix: evidence ledger is complete and its totals are internally consistent', () => {
  evidence.finishedAt = new Date().toISOString();
  evidence.environment = { node: process.version, platform: process.platform, arch: process.arch };
  const passed = evidence.probes.filter((p) => p.pass).length;
  evidence.counts = {
    topLevelTests: 11,
    probeGroups: evidence.groups.length,
    probes: evidence.probes.length,
    passed,
    failed: evidence.probes.length - passed,
    defects: evidence.defects.length,
    acceptedBoundaries: evidence.boundaries.length,
  };
  evidence.limits = [
    'Loopback test IdP only; no live Google/OAuth vendor network, no production credentials, synthetic temp SQLite and temp files only.',
    'In-process Hono app.request(); no separate TLS-terminating proxy/CDN. Trusted-origin / SHALL_API_TOKEN deployment modes are not exercised here (existing route tests cover them).',
    'Surface-scoped matrix, not a complete audit of every route or every action on each resource; representative cross-account/cross-tenant/CSRF/override probes per listed surface.',
    'No rate-limit test: the runtime has no generic request-rate limiter; per-route body caps (tested) and auth-attempt/TTL bounds are the existing protections.',
    'Capture and plugin-connection state is in-memory in the production runtime; cross-account checks were exercised in one process over the real routes.',
    'Concurrency/TOCTOU under a hostile OS-level local actor is not claimed; only the scripted stale-plan/symlink scenarios are exercised.',
  ];
  assert.equal(evidence.counts.failed, 0, 'no probe in this ledger failed');
  assert.ok(evidence.probes.length >= 80, `expected a broad probe matrix, got ${evidence.probes.length}`);
  assert.ok(evidence.groups.length >= 20, `expected probe groups, got ${evidence.groups.length}`);
  // Top-level tests all report pass only if the others ran; probe counts protect against empty runs.
  for (const g of evidence.groups) assert.equal(g.failed, 0, `${g.id}: ledger failures`);
  if (process.env.SHALL_SECURITY_MATRIX_EVIDENCE) {
    // Resolve relative to the repository root the test command ran from.
    writeFileSync(process.env.SHALL_SECURITY_MATRIX_EVIDENCE, `${JSON.stringify(evidence, null, 2)}\n`);
  }
});

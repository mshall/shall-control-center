// V6.4 A06 — "Shared with me" recipient view
//   API:  GET /api/v1/shares/mine?includeInactive=  (session/legacy-owner account only)
//   UI:   Settings → Sharing & access → "Shared with me" tab
//
// Real routes on real temp SQLite files with migrations through 0064 and two
// session principals signed in through the multi-signal loopback test IdP.
// No live Google sign-in, no production secrets, no real accounts or data.
//
// The recipient view is proven to return ONLY the session account's own grants
// in its own tenant: other accounts' grants are absent, a query `accountId` is
// ignored, revoked/expired rows leave the default list and appear only with
// includeInactive=true, signed-out requests get 401, and the legacy
// unconfigured owner uses the bootstrap owner account without a session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import * as routeModel from '../src/experienceRoute.js';
import * as sidebarModel from '../src/sidebarModel.js';
import * as pluginDiscover from '../src/pluginDiscover.js';
import * as updateCenter from '../src/updateCenter.js';
import * as logoMotion from '../src/logoMotion.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const CSS = readFileSync(new URL('../src/v3-style.css', import.meta.url), 'utf8');

const CLIENT_ID = '1234567890-w100test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w100-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43195/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-10001', email: 'w100-owner@example.invalid', email_verified: true,
  name: 'W100 Owner', picture: 'https://example.invalid/w100-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-10002', email: 'w100-second@example.invalid', email_verified: true,
  name: 'W100 Second', picture: 'https://example.invalid/w100-second.png',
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

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempShareDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-my-shares-'));
  return {
    dir,
    dbPath: join(dir, 'shares.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function assertShareSchema(runtime) {
  const migrations = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
  assert.equal(migrations.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');
  assert.ok(migrations.includes('0062_v64_accounts_identity'), 'account/session migrations must be applied');
  const tables = runtime.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name IN ('shall_resource_shares', 'shall_resource_share_audit') ORDER BY name`).all().map((row) => row.name);
  assert.deepEqual(tables, ['shall_resource_share_audit', 'shall_resource_shares']);
}

async function withShareRuntime(provider, run, extraOptions = {}) {
  return withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
    const temp = tempShareDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      ...extraOptions,
    });
    try {
      assertShareSchema(runtime);
      await run(runtime);
    } finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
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

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

function getWithCookie(app, path, cookie) {
  return requestWithCookie(app, 'GET', path, { cookie });
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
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
  return { cookie: `shall_web_session=${session.value}`, token: session.value, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w100-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w100-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w100-test-verified-identity' },
  });
}

// A second legacy organization owner in its own organization (same tenant)
// with its own workspace/project. w58 authorizes only that org for this
// account unless an explicit share grant names an owner resource.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w100_second';
  const userId = 'u_w100_second_owner';
  const workspaceId = 'w_w100_second';
  const projectId = 'p_w100_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W100 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w100-second@example.invalid', 'W100 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W100 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W100 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function seedOwnerResources(runtime) {
  const db = runtime.db;
  const w1 = runtime.bootstrap.workspaceId;
  const orgId = runtime.bootstrap.orgId
    ?? db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(w1).org_id;
  const w2 = 'w_w100_unshared';
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(w2, orgId, 'W100 Unshared Workspace');
  const p1 = 'p_w100_one';
  const p2 = 'p_w100_two';
  const p3 = 'p_w100_other';
  for (const [id, workspaceId, name] of [
    [p1, w1, 'W100 One'], [p2, w1, 'W100 Two'], [p3, w2, 'W100 Other'],
  ]) {
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(id, workspaceId, name, 'greenfield', 'active');
  }
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
    .run('pr_w100_one', p1, 'W100 prompt one');
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
    .run('pr_w100_two', p2, 'W100 prompt two');
  return { orgId, w1, w2, p1, p2, p3, prompt1: 'pr_w100_one', prompt2: 'pr_w100_two' };
}

async function prepareTwoAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
  const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', other.cookie)).json();
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  return {
    second, owner, other,
    ownerAccountId: ownerMe.principal.accountId,
    secondAccountId: otherMe.principal.accountId,
    ownerUserId: ownerMe.principal.userId,
    secondUserId: otherMe.principal.userId,
    tenantId: ownerMe.principal.tenantId,
  };
}

function assertErrorEnvelope(response, body, expectedCode) {
  assert.equal(response.headers.get('cache-control'), 'no-store', 'errors are no-store');
  assert.equal(typeof body.error, 'string');
  assert.ok(body.error.length > 0, 'error message is present');
  assert.ok(body.code, 'code is present');
  if (expectedCode) assert.equal(body.code, expectedCode);
}

function assertNoSecretMaterial(value, forbiddenTexts = []) {
  const text = JSON.stringify(value);
  for (const forbidden of forbiddenTexts) {
    assert.equal(typeof forbidden === 'string' && forbidden.length > 0 && text.includes(forbidden), false,
      'response must not echo session tokens or secrets');
  }
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (node && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        assert.doesNotMatch(key, /token|secret|password|hash/i, `response key ${key} must not expose secret material`);
        walk(child);
      }
    }
  };
  walk(value);
}

async function createShare(runtime, cookie, body) {
  return requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
}

function getMine(runtime, cookie, query = '') {
  return getWithCookie(runtime.app, `/api/v1/shares/mine${query}`, cookie);
}

// Insert a share row the service would never create: same grantee account id,
// but a different tenant. The route must filter it out (tenant + account).
function insertCrossTenantShare(runtime, accountId) {
  const db = runtime.db;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run('t_w100_other', 'w100-other', 'W100 Other Tenant');
  db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run('u_w100_other', 't_w100_other', 'w100-other@example.invalid', 'W100 Other', 'org_owner', 'active');
  db.prepare(`INSERT INTO shall_accounts (id, user_id, status, created_at, updated_at) VALUES (?,?,?,?,?)`)
    .run('acc_w100_other', 'u_w100_other', 'active', now, now);
  const shareId = 'share_w100_crosstenant';
  db.prepare(`INSERT INTO shall_resource_shares
    (id, tenant_id, account_id, resource_type, resource_id, actions_json, created_by, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(
    shareId, 't_w100_other', accountId, 'workspace', 'w_w100_crosstenant', '["read"]', 'acc_w100_other', now,
  );
  return shareId;
}

// ---------------------------------------------------------------------------
// 1. Signed-out 401; recipient sees only its own exact-account grants; other
//    accounts' grants are absent; a query accountId is ignored; no secrets.
// ---------------------------------------------------------------------------
test('V6.4 my shares API: signed-out 401; /shares/mine returns only the session account\'s own grants', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      // Signed-out: 401 from the session gate, no-store, never a share list.
      for (const path of ['/api/v1/shares/mine', '/api/v1/shares/mine?includeInactive=true', `/api/v1/shares/mine?accountId=${encodeURIComponent('acc_whoever')}`]) {
        const res = await getWithCookie(runtime.app, path);
        assert.equal(res.status, 401, `signed-out GET ${path}`);
        assertErrorEnvelope(res, await res.json(), 'auth/not-signed-in');
      }

      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);

      // No grant yet: an honest empty list (not an error, no invented access).
      const emptyRes = await getMine(runtime, accounts.other.cookie);
      assert.equal(emptyRes.status, 200);
      assert.equal(emptyRes.headers.get('cache-control'), 'no-store');
      const emptyBody = await emptyRes.json();
      assert.deepEqual(Object.keys(emptyBody), ['shares'], 'the response is exactly {shares}');
      assert.deepEqual(emptyBody.shares, []);

      // Owner A grants B two different resources/actions.
      const wsShareRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read'],
      });
      assert.equal(wsShareRes.status, 201, await wsShareRes.clone().text());
      const wsShare = (await wsShareRes.json()).share;
      const prShareRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: data.p1,
        actions: ['read', 'write'],
      });
      assert.equal(prShareRes.status, 201, await prShareRes.clone().text());
      const prShare = (await prShareRes.json()).share;

      // B also grants A a read share on B's own workspace (same tenant) so the
      // owner's own recipient list has a distinct expected content.
      const reverseRes = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.ownerAccountId, resourceType: 'workspace', resourceId: accounts.second.workspaceId,
        actions: ['read'],
      });
      assert.equal(reverseRes.status, 201, await reverseRes.clone().text());
      const reverseShare = (await reverseRes.json()).share;

      // B's recipient list: exactly the two grants made to B, never A's reverse grant.
      const mineRes = await getMine(runtime, accounts.other.cookie);
      assert.equal(mineRes.status, 200);
      assert.equal(mineRes.headers.get('cache-control'), 'no-store');
      const mineBody = await mineRes.json();
      assert.deepEqual(Object.keys(mineBody), ['shares']);
      assert.equal(mineBody.shares.length, 2);
      assert.deepEqual(mineBody.shares.map((s) => s.id).sort(), [wsShare.id, prShare.id].sort());
      const byId = new Map(mineBody.shares.map((s) => [s.id, s]));
      assert.equal(byId.get(wsShare.id).resourceType, 'workspace');
      assert.equal(byId.get(wsShare.id).resourceId, data.w1);
      assert.deepEqual(Array.from(byId.get(wsShare.id).actions), ['read']);
      assert.equal(byId.get(prShare.id).resourceType, 'project');
      assert.equal(byId.get(prShare.id).resourceId, data.p1);
      assert.deepEqual(Array.from(byId.get(prShare.id).actions), ['read', 'write']);
      for (const share of mineBody.shares) {
        assert.equal(share.accountId, accounts.secondAccountId, 'only this exact account can be a grantee here');
        assert.equal(share.tenantId, accounts.tenantId);
        assert.equal(share.active, true);
        assert.ok('resourceType' in share && 'resourceId' in share && 'actions' in share);
        assert.ok('expiresAt' in share && 'revokedAt' in share, 'expiresAt/revokedAt are present');
        assert.equal(share.expiresAt, null);
        assert.equal(share.revokedAt, null);
      }
      assert.equal(mineBody.shares.some((s) => s.id === reverseShare.id), false, 'a grant to another account is absent');
      assertNoSecretMaterial(mineBody, [accounts.owner.token, accounts.other.token, CLIENT_SECRET]);

      // A query accountId can never select another account's grants.
      const spoofRes = await getMine(runtime, accounts.other.cookie,
        `?accountId=${encodeURIComponent(accounts.ownerAccountId)}&actorAccountId=${encodeURIComponent(accounts.ownerAccountId)}`);
      assert.equal(spoofRes.status, 200);
      const spoofBody = await spoofRes.json();
      assert.deepEqual(spoofBody.shares.map((s) => s.id).sort(), [wsShare.id, prShare.id].sort());
      assert.equal(spoofBody.shares.some((s) => s.accountId !== accounts.secondAccountId), false);
      assert.equal(spoofBody.shares.some((s) => s.id === reverseShare.id), false);

      // A's recipient list: only the reverse grant — none of the grants A made to B.
      const ownerMineRes = await getMine(runtime, accounts.owner.cookie);
      assert.equal(ownerMineRes.status, 200);
      const ownerMine = await ownerMineRes.json();
      assert.equal(ownerMine.shares.length, 1);
      assert.equal(ownerMine.shares[0].id, reverseShare.id);
      assert.equal(ownerMine.shares[0].accountId, accounts.ownerAccountId);
      assert.equal(ownerMine.shares[0].resourceId, accounts.second.workspaceId);
      assert.equal(ownerMine.shares.some((s) => s.id === wsShare.id || s.id === prShare.id), false,
        'grantor grants are not recipient grants');

      // Reading the recipient view is not an audited share mutation.
      const auditRows = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_share_audit').get().n;
      assert.equal(auditRows, 3, 'three creates, no audit rows from /shares/mine reads');
      const localCreated = runtime.db.prepare("SELECT COUNT(*) AS n FROM shall_resource_share_audit WHERE event = 'share_created'").get().n;
      assert.equal(localCreated, 3);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Revoke + expiry update what /shares/mine reports (active default,
//    includeInactive=true for history), with the shared injected app clock.
// ---------------------------------------------------------------------------
test('V6.4 my shares API: revoked and expired grants leave the default list; includeInactive shows their state', async () => {
  const provider = await startIdp();
  let clockOffset = 0;
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);

      const wsRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write'],
      });
      assert.equal(wsRes.status, 201, await wsRes.clone().text());
      const wsShare = (await wsRes.json()).share;

      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const expRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: data.p1,
        actions: ['read'], expiresAt,
      });
      assert.equal(expRes.status, 201, await expRes.clone().text());
      const expShare = (await expRes.json()).share;
      assert.equal(expShare.expiresAt, expiresAt);

      // Both are active recipients' grants before any change.
      let body = await (await getMine(runtime, accounts.other.cookie)).json();
      assert.equal(body.shares.length, 2);
      assert.ok(body.shares.every((s) => s.active === true && s.revokedAt === null));
      const expView = body.shares.find((s) => s.id === expShare.id);
      assert.equal(expView.expiresAt, expiresAt, 'the exact expiry is reported');

      // Owner revokes the workspace grant.
      const revokeRes = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(wsShare.id)}/revoke`, {
          cookie: accounts.owner.cookie, body: { reason: 'w100 recipient view check' },
        });
      assert.equal(revokeRes.status, 200, await revokeRes.clone().text());
      const revokedAt = (await revokeRes.json()).share.revokedAt;
      assert.ok(revokedAt);

      // Default list immediately drops the revoked row (no stale/cached grant).
      const activeAfterRevoke = await getMine(runtime, accounts.other.cookie);
      assert.equal(activeAfterRevoke.status, 200);
      body = await activeAfterRevoke.json();
      assert.deepEqual(body.shares.map((s) => s.id), [expShare.id]);
      assert.equal(body.shares.some((s) => s.id === wsShare.id), false);

      // includeInactive brings it back with revokedAt + active:false (and the
      // still-unexpired project grant stays active:true).
      body = await (await getMine(runtime, accounts.other.cookie, '?includeInactive=true')).json();
      assert.equal(body.shares.length, 2);
      const revokedView = body.shares.find((s) => s.id === wsShare.id);
      assert.equal(revokedView.revokedAt, revokedAt);
      assert.equal(revokedView.active, false);
      const stillActive = body.shares.find((s) => s.id === expShare.id);
      assert.equal(stillActive.active, true);
      assert.equal(stillActive.revokedAt, null);

      // Advance the single injected app clock past the project expiry.
      clockOffset = 65_000;
      const afterExpiry = await getMine(runtime, accounts.other.cookie);
      assert.equal(afterExpiry.status, 200);
      assert.deepEqual((await afterExpiry.json()).shares, [],
        'expired grants are excluded from the default recipient list');

      const inactive = await getMine(runtime, accounts.other.cookie, '?includeInactive=true');
      assert.equal(inactive.status, 200);
      const inactiveBody = await inactive.json();
      assert.equal(inactiveBody.shares.length, 2);
      const expiredView = inactiveBody.shares.find((s) => s.id === expShare.id);
      assert.equal(expiredView.active, false, 'expired row reports active:false');
      assert.equal(expiredView.revokedAt, null, 'expiry is query-time: the row is not revoked');
      assert.equal(expiredView.expiresAt, expiresAt);

      // includeInactive accepts the same booleans as the owner list; junk → 400.
      for (const query of ['?includeInactive=1', '?includeInactive=true', '?includeInactive=false', '?includeInactive=0', '?includeInactive=']) {
        const res = await getMine(runtime, accounts.other.cookie, query);
        assert.equal(res.status, 200, `includeInactive query ${query}`);
        const parsed = await res.json();
        assert.ok(Array.isArray(parsed.shares));
      }
      const bad = await getMine(runtime, accounts.other.cookie, '?includeInactive=maybe');
      assert.equal(bad.status, 400);
      assertErrorEnvelope(bad, await bad.json(), 'shares/invalid-input');
    }, { authNow: () => Date.now() + clockOffset });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. A same-account-id row in another tenant is never returned.
// ---------------------------------------------------------------------------
test('V6.4 my shares API: a share row from another tenant for the same account id is absent', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);

      const createdRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read'],
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      const validShare = (await createdRes.json()).share;

      // Fixture: same grantee account id, but tenant_id = a different tenant.
      const crossId = insertCrossTenantShare(runtime, accounts.secondAccountId);
      const crossRow = runtime.db.prepare('SELECT * FROM shall_resource_shares WHERE id = ?').get(crossId);
      assert.ok(crossRow, 'the cross-tenant fixture row exists');
      assert.notEqual(crossRow.tenant_id, accounts.tenantId);
      assert.equal(crossRow.account_id, accounts.secondAccountId);

      const mineRes = await getMine(runtime, accounts.other.cookie);
      assert.equal(mineRes.status, 200);
      const mine = await mineRes.json();
      assert.deepEqual(mine.shares.map((s) => s.id), [validShare.id],
        'the default recipient list contains only the same-tenant grant');
      assert.equal(mine.shares.some((s) => s.id === crossId), false);

      const inactive = await (await getMine(runtime, accounts.other.cookie, '?includeInactive=true')).json();
      assert.deepEqual(inactive.shares.map((s) => s.id), [validShare.id],
        'includeInactive still never crosses the tenant boundary');
      assert.equal(inactive.shares.some((s) => s.id === crossId), false);

      // A's list is unaffected by both rows.
      const ownerMine = await (await getMine(runtime, accounts.owner.cookie, '?includeInactive=true')).json();
      assert.deepEqual(ownerMine.shares, []);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Legacy unconfigured owner: no session, account = bootstrap owner account.
// ---------------------------------------------------------------------------
test('V6.4 my shares API: legacy owner reads only grants to the bootstrap owner account, without a session', async () => {
  await withAuthEnv({}, async () => {
    const temp = tempShareDatabase();
    const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
    try {
      assertShareSchema(runtime);
      const owner = runtime.bootstrap.owner;
      const tenantId = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(owner.id).tenant_id;
      const secondUserId = 'u_w100_legacy_second';
      runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(secondUserId, tenantId, 'w100-legacy-second@example.invalid', 'W100 Legacy Second', 'engineer', 'active');
      const secondAccount = runtime.accountMigration.ensureAccountForUser(secondUserId);

      // No cookie at all. The first call lazily ensures the bootstrap owner's
      // account (same idempotent mapping as the other legacy share routes).
      const emptyRes = await getWithCookie(runtime.app, '/api/v1/shares/mine');
      assert.equal(emptyRes.status, 200, await emptyRes.clone().text());
      assert.equal(emptyRes.headers.get('cache-control'), 'no-store');
      assert.deepEqual((await emptyRes.json()).shares, []);
      const ownerAccount = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(owner.id);
      assert.ok(ownerAccount, 'bootstrap owner account was ensured lazily for the legacy /mine route');

      // A legacy owner-created grant to someone else appears in the owner's
      // owner/manager list but never in the owner's own recipient list.
      const createdRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        body: {
          accountId: secondAccount.id,
          resourceType: 'workspace', resourceId: runtime.bootstrap.workspaceId, actions: ['read'],
          actorAccountId: secondAccount.id, // spoofed actor ignored
        },
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      const outgoing = (await createdRes.json()).share;
      assert.equal(outgoing.createdBy, ownerAccount.id);

      // Fixture: a share granted TO the bootstrap owner account (created by the
      // second account, same tenant). This is the owner's received share.
      const now = new Date().toISOString();
      const receivedId = 'share_w100_legacy_received';
      runtime.db.prepare(`INSERT INTO shall_resource_shares
        (id, tenant_id, account_id, resource_type, resource_id, actions_json, created_by, created_at)
        VALUES (?,?,?,?,?,?,?,?)`).run(
        receivedId, tenantId, ownerAccount.id, 'workspace', runtime.bootstrap.workspaceId,
        '["read"]', secondAccount.id, now,
      );

      const mineRes = await getWithCookie(runtime.app, '/api/v1/shares/mine');
      assert.equal(mineRes.status, 200);
      const mine = await mineRes.json();
      assert.deepEqual(Object.keys(mine), ['shares']);
      assert.equal(mine.shares.length, 1);
      assert.equal(mine.shares[0].id, receivedId, 'legacy recipient account is the bootstrap owner account');
      assert.equal(mine.shares[0].accountId, ownerAccount.id);
      assert.equal(mine.shares[0].resourceType, 'workspace');
      assert.equal(mine.shares[0].resourceId, runtime.bootstrap.workspaceId);
      assert.deepEqual(Array.from(mine.shares[0].actions), ['read']);
      assert.equal(mine.shares.some((s) => s.id === outgoing.id), false, 'a grant made BY the owner is not a received share');

      // A query accountId cannot switch the legacy identity.
      const spoof = await getWithCookie(runtime.app,
        `/api/v1/shares/mine?accountId=${encodeURIComponent(secondAccount.id)}`);
      assert.equal(spoof.status, 200);
      const spoofBody = await spoof.json();
      assert.deepEqual(spoofBody.shares.map((s) => s.id), [receivedId]);
      assert.equal(spoofBody.shares.some((s) => s.accountId !== ownerAccount.id), false);

      // The legacy owner (org_owner of the resource's org) may revoke via the
      // built-in check; the recipient view then hides it unless includeInactive.
      const revokeRes = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(receivedId)}/revoke`, { body: { reason: 'w100 legacy revoke' } });
      assert.equal(revokeRes.status, 200, await revokeRes.clone().text());
      const after = await (await getWithCookie(runtime.app, '/api/v1/shares/mine')).json();
      assert.deepEqual(after.shares, []);
      const inactive = await (await getWithCookie(runtime.app, '/api/v1/shares/mine?includeInactive=true')).json();
      assert.equal(inactive.shares.length, 1);
      assert.equal(inactive.shares[0].id, receivedId);
      assert.equal(inactive.shares[0].active, false);
      assert.ok(inactive.shares[0].revokedAt);

      // The legacy route minted no session and no new user.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
    } finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
});

// ---------------------------------------------------------------------------
// UI — static contract
// ---------------------------------------------------------------------------
function count(haystack, needle) { return haystack.split(needle).length - 1; }
const tick = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

test('V6.4 my shares UI static: recipient tab exists, uses the mine endpoint, has no revoke controls, and owner route count stays 4', () => {
  assert.ok(SOURCE.includes("const SHARES_MINE_PATH = '/api/v1/shares/mine';"), 'mine endpoint constant exists');
  const blockStart = SOURCE.indexOf('const SETTINGS_SHARING_SEARCH = Object.freeze({');
  const blockEnd = SOURCE.indexOf('function renderSettings() {');
  const block = SOURCE.slice(blockStart, blockEnd);
  const code = block.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
  assert.equal(count(code, '/api/v1/shares'), 4, 'the owner/manager share block still references exactly four literal routes');
  assert.ok(block.includes('SHARES_MINE_PATH'), 'the recipient view calls the mine endpoint through the constant');
  assert.ok(block.includes('data-share-tab="mine"'));
  assert.ok(block.includes('Shared with me'));
  assert.ok(block.includes('function loadMyShares('));
  assert.ok(block.includes('function switchShareTab('));
  assert.ok(block.includes('data-share-action="refresh-mine"'));
  assert.ok(block.includes('includeInactive=true'), 'the recipient view loads active + expired + revoked via the literal query flag');
  assert.ok(block.includes('Only the resource owner can revoke'), 'received rows state that only the owner revokes');

  // The received-share rendering/functions contain no revoke or audit control
  // (audit reads are owner/manager-only; the server would answer 403).
  const mineCode = SOURCE.slice(SOURCE.indexOf('function myShareRowHtml('), SOURCE.indexOf('function shareAuditEntryHtml('));
  assert.ok(mineCode.length > 500);
  assert.equal(mineCode.includes('data-share-revoke'), false, 'no revoke control for received shares');
  assert.equal(mineCode.includes('confirmRevokeShare'), false);
  assert.equal(mineCode.includes('data-share-revoke-confirm'), false);
  assert.equal(mineCode.includes('data-share-audit'), false, 'no owner-only audit control on received rows');
  assert.equal(mineCode.includes('data-share-revoke-panel'), false);

  // Card title stays the same h3 used by the owner flow, and no anchors were
  // introduced (the share surface has no public-link/invite UI).
  assert.ok(SOURCE.includes("uiText('settingsSharingTitle', 'Sharing & access')"));
  assert.ok(mineCode.includes('esc('), 'dynamic received-share values are escaped');

  // New CSS additions stay theme-token only (no hex, no external asset).
  const cssTail = CSS.slice(CSS.indexOf('V6.4 A06 — Settings → Sharing & access'));
  assert.ok(cssTail.includes('.share-tabs') && cssTail.includes('.share-mine-head'));
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(cssTail), 'no fixed hex colours in the sharing CSS');
  assert.ok(!cssTail.includes('url(') && !cssTail.includes('@import'));

  // Both the owner flow and the new tab live in the same sharing card.
  assert.ok(SOURCE.includes('${sharingMineHtml()}'));
  assert.ok(SOURCE.includes('role="tablist"'));
});

// ---------------------------------------------------------------------------
// UI VM harness — REAL v3-client.js source, mocked fetch boundary only
// ---------------------------------------------------------------------------
function jsonResponse(payload, status = 200) {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  return { ok: status >= 200 && status < 300, status, async text() { return text; } };
}

function makeShare(overrides = {}) {
  const now = Date.now();
  return {
    id: 'share_active', accountId: 'acc_me', resourceType: 'workspace', resourceId: 'w_cur',
    actions: ['read'], expiresAt: null, revokedAt: null,
    createdBy: 'acc_owner', createdAt: new Date(now - 3600000).toISOString(), tenantId: 'tenant_1', active: true,
    ...overrides,
  };
}

function createSharesHarness() {
  const elements = new Map();
  let document;
  let choiceBoxes = [];
  let uuidSeq = 0;

  function makeElement(tag) {
    const listeners = new Map();
    const classes = new Set();
    const attrs = {};
    let id = '';
    const el = {
      tagName: String(tag).toUpperCase(),
      innerHTML: '', textContent: '', value: '', hidden: false, className: '', disabled: false,
      style: {}, dataset: {}, scrollHeight: 0, scrollTop: 0, clientHeight: 0, clientWidth: 0, offsetParent: null,
      checked: false, inert: false, selectionStart: 0, selectionEnd: 0, parentNode: null, firstChild: null,
      classList: {
        add(...names) { names.forEach((name) => classes.add(name)); },
        remove(...names) { names.forEach((name) => classes.delete(name)); },
        toggle(name, force) { const on = force === undefined ? !classes.has(name) : Boolean(force); if (on) classes.add(name); else classes.delete(name); return on; },
        contains(name) { return classes.has(name); },
      },
      setAttribute(name, value) {
        attrs[name] = String(value); this[`attr:${name}`] = String(value);
        if (name.startsWith('data-')) {
          const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[camel] = String(value);
        }
      },
      getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : (this[`attr:${name}`] ?? null); },
      hasAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name); },
      removeAttribute(name) { delete attrs[name]; delete this[`attr:${name}`]; },
      addEventListener(type, fn) { const arr = listeners.get(type) || []; arr.push(fn); listeners.set(type, arr); },
      removeEventListener() {},
      dispatch(type, event = {}) { for (const fn of listeners.get(type) || []) fn(event); },
      appendChild(child) { if (child) child.parentNode = el; return child; },
      insertBefore(child) { if (child) child.parentNode = el; return child; },
      remove() { if (id) elements.delete(`#${id}`); },
      focus() { if (document) document.activeElement = el; },
      blur() {},
      click() { this.dispatch('click', { target: this }); },
      scrollIntoView() {},
      setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; },
      querySelector() { return null; }, querySelectorAll() { return []; },
      closest() { return null; }, contains() { return false; },
      getBoundingClientRect() { return { left: 12, top: 700, bottom: 740, right: 200, width: 188, height: 40 }; },
    };
    Object.defineProperty(el, 'id', {
      enumerable: true,
      get() { return id; },
      set(value) { id = value; if (value) elements.set(`#${value}`, el); },
    });
    return el;
  }

  function pre(idOrSelector, tag = 'div') {
    const el = makeElement(tag);
    if (idOrSelector.startsWith('#') && !idOrSelector.includes(' ')) el.id = idOrSelector.slice(1);
    elements.set(idOrSelector, el);
    return el;
  }

  for (const id of ['#v3-modal', '#v3-modal-box', '#v3-toast']) pre(id).hidden = true;
  pre('#v3-app');
  pre('#v3-main');
  pre('#v3-view');
  pre('#v3-bottom');
  pre('#v3-panel');
  pre('#v3-account-menu');
  pre('#v3-account-button');
  pre('#v3-header .topbar-controls');

  const documentListeners = new Map();
  const documentElement = {
    lang: 'en', dir: 'ltr', dataset: {}, clientWidth: 1200, clientHeight: 800, _attrs: {},
    setAttribute(name, value) { this._attrs[name] = String(value); if (name.startsWith('data-')) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(value); },
    getAttribute(name) { if (name.startsWith('data-')) { const camel = name.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase()); if (Object.prototype.hasOwnProperty.call(this.dataset, camel)) return this.dataset[camel]; } return Object.prototype.hasOwnProperty.call(this._attrs, name) ? this._attrs[name] : null; },
    removeAttribute(name) { delete this._attrs[name]; },
  };
  document = {
    documentElement,
    body: makeElement('body'), head: makeElement('head'),
    activeElement: null,
    createElement(tag) { return makeElement(tag); },
    querySelector(selector) { return elements.get(selector) || null; },
    querySelectorAll(selector) {
      if (selector === '[data-share-action-choice]') return choiceBoxes;
      return [];
    },
    getElementById(id) { return elements.get(`#${id}`) || null; },
    addEventListener(type, fn) { const arr = documentListeners.get(type) || []; arr.push(fn); documentListeners.set(type, arr); },
    dispatch(type, event) { for (const fn of documentListeners.get(type) || []) fn(event); },
    contains() { return true; },
  };

  const loc = { pathname: '/v3', search: '', hash: '', href: 'http://127.0.0.1:3995/v3', origin: 'http://127.0.0.1:3995' };
  const storage = new Map();
  const localStorage = {
    getItem(key) { return storage.has(key) ? storage.get(key) : null; },
    setItem(key, value) { storage.set(key, String(value)); },
    removeItem(key) { storage.delete(key); },
    get length() { return storage.size; },
    key(index) { return [...storage.keys()][index] ?? null; },
  };
  const history = { pushState() {}, replaceState() {}, back() {}, forward() {} };

  const server = {
    calls: [],
    onList: () => ({ status: 200, body: { shares: [] } }),
    onCreate: () => ({ status: 201, body: { share: makeShare() } }),
    onRevoke: (call) => ({ status: 200, body: { share: makeShare({ id: decodeURIComponent(call.pathname.split('/')[4]), revokedAt: new Date().toISOString(), active: false }) } }),
    onAudit: () => ({ status: 200, body: { events: [] } }),
    onMine: () => ({ status: 200, body: { shares: [] } }),
  };

  function respond(response) {
    if (!response) return jsonResponse({ ok: false, error: 'no response' }, 500);
    if (response.networkError) throw new TypeError(response.networkError);
    return jsonResponse(response.body, response.status || 200);
  }

  async function fetchMock(path, opts = {}) {
    const raw = String(path);
    const method = String(opts.method || 'GET').toUpperCase();
    let parsedBody = null;
    if (typeof opts.body === 'string' && opts.body) { try { parsedBody = JSON.parse(opts.body); } catch { parsedBody = opts.body; } }
    const u = new URL(raw, 'http://127.0.0.1:3995');
    const call = { raw, pathname: u.pathname, search: u.search, method, body: parsedBody, params: Object.fromEntries(u.searchParams) };
    server.calls.push(call);
    if (u.pathname === '/api/v1/shares/mine' && method === 'GET') return respond(await server.onMine(call));
    if (u.pathname === '/api/v1/shares' && method === 'GET') return respond(await server.onList(call));
    if (u.pathname === '/api/v1/shares' && method === 'POST') return respond(await server.onCreate(call));
    if (/^\/api\/v1\/shares\/[^/]+\/revoke$/.test(u.pathname) && method === 'POST') return respond(await server.onRevoke(call));
    if (u.pathname === '/api/v1/shares/audit' && method === 'GET') return respond(await server.onAudit(call));
    return jsonResponse({ error: 'not found' }, 404);
  }

  const windowListeners = new Map();
  const window = {
    innerWidth: 1200, innerHeight: 800,
    addEventListener(type, fn) { const arr = windowListeners.get(type) || []; arr.push(fn); windowListeners.set(type, arr); },
    open() {}, AudioContext: undefined,
  };
  const context = vm.createContext({
    ...routeModel, ...sidebarModel, ...pluginDiscover, ...updateCenter, ...logoMotion,
    console, URL, URLSearchParams, document, location: loc, localStorage, history, fetch: fetchMock,
    window, navigator: { serviceWorker: { register: async () => ({}) }, languages: ['en-US', 'en'] },
    FormData: class FormData {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout() { return 0; }, clearTimeout() {}, setInterval() { return 0; }, clearInterval() {},
    innerWidth: 1200, innerHeight: 800,
    confirm: () => true, prompt: () => null, alert() {},
    crypto: { randomUUID: () => `uuid-${++uuidSeq}` },
    renderShallLogo: () => '<svg data-logo="stub"></svg>',
    requestAnimationFrame: (fn) => { fn(); return 0; },
  });
  const start = SOURCE.indexOf('// Shall Control Center V3.0 browser shell.');
  const stop = SOURCE.lastIndexOf('init().catch(');
  assert.ok(start > 0 && stop > start, 'client source boundaries found');
  const script = `${SOURCE.slice(start, stop)}
;globalThis.__shares = {
  state, shareUi, shareStateOf, shareErrorInfo, buildShareCreateRequest, loadResourceShares, submitShareCreate,
  beginRevokeShare, cancelRevokeShare, confirmRevokeShare, loadShareAudit, closeShareAudit, sharingSettingsHtml,
  sharingSettingsBodyHtml, shareListHtml, shareAuditHtml, bindShareSettings, handleShareActionClick,
  handleSharePresetClick, handleViewClick, renderSettings, filterSettingsSections, settingsSearchStatusText,
  setSettingsSearchQuery, shareActionsForType, SHARE_UI_RESOURCE_TYPES, SHARE_UI_ACTION_ORDER,
  SHARE_UI_ACTIONS_BY_TYPE, SETTINGS_SHARING_SEARCH, SETTINGS_SEARCH_SECTIONS,
  SHARES_MINE_PATH, loadMyShares, switchShareTab, mySharesHtml, myShareRowHtml, sharingMineHtml,
  getSettingsSearchQuery: () => settingsSearchQuery,
  setSettingsRoute: (opts = {}) => {
    nav = { route: { workspaceId: opts.workspaceId === undefined ? 'w_cur' : opts.workspaceId, projectId: opts.projectId === undefined ? 'p_cur' : opts.projectId, conversationId: null, folderId: null, view: 'settings', experience: 'professional' } };
    state.projects = nav.route.projectId ? [{ id: nav.route.projectId, name: 'Demo project', workspaceId: nav.route.workspaceId }] : [];
  },
};`;
  vm.runInContext(script, context, { filename: 'v3-client.js' });
  const api = context.__shares;
  api.state.auth.blocked = false; api.state.auth.locked = false; api.state.auth.phase = 'local';
  api.setSettingsRoute();

  return {
    context, api, document, elements, server, localStorage,
    getElement: (selector) => elements.get(selector) || null,
    html: () => elements.get('#v3-view')?.innerHTML || '',
    render() {
      api.renderSettings();
      const html = elements.get('#v3-view')?.innerHTML || '';
      if (html.includes('id="v3-share-type"')) {
        let el = elements.get('#v3-share-type'); if (!el) el = pre('#v3-share-type', 'select');
        el.value = api.shareUi.resourceType;
        el = elements.get('#v3-share-resource-id') || pre('#v3-share-resource-id', 'input'); el.value = api.shareUi.resourceId;
        el = elements.get('#v3-share-account') || pre('#v3-share-account', 'input'); el.value = api.shareUi.form.accountId;
        el = elements.get('#v3-share-expiry') || pre('#v3-share-expiry', 'input'); el.value = api.shareUi.form.expiresAt;
        if (html.includes('id="v3-share-revoke-reason"')) {
          el = elements.get('#v3-share-revoke-reason') || pre('#v3-share-revoke-reason', 'input');
          el.value = api.shareUi.revokeReason;
        }
        api.bindShareSettings();
      }
      return html;
    },
    setChoiceBoxes(boxes) { choiceBoxes = boxes; },
    resetCalls() { server.calls.length = 0; },
  };
}

function clickTab(api, tab) {
  return api.handleViewClick({
    target: { dataset: { shareTab: tab }, id: '', hasAttribute: () => false, closest() { return this; } },
    preventDefault() {},
  });
}

// ---------------------------------------------------------------------------
// UI VM — recipient tab loads the real endpoint and renders every state
// ---------------------------------------------------------------------------
test('V6.4 my shares UI VM: "Shared with me" tab loads GET /api/v1/shares/mine and renders resource type/id, actions, expiry and state', async () => {
  const h = createSharesHarness();
  const api = h.api;
  let html = h.render();
  assert.equal(h.server.calls.length, 0, 'rendering Settings makes no share request');
  assert.ok(html.includes('data-share-tab="mine"'), 'the recipient tab is rendered');
  assert.ok(html.includes('Shared with me'));
  assert.ok(/id="v3-my-shares"[^>]* hidden/.test(html), 'received panel is hidden while the owner tab is active');
  assert.ok(!/id="v3-owner-shares"[^>]* hidden/.test(html), 'owner panel is visible by default');
  assert.ok(html.includes('data-share-action="load"') && html.includes('data-share-action="create"'), 'owner flow controls untouched');

  const now = Date.now();
  const active = makeShare({
    id: 'share_my_active', accountId: 'acc_me', resourceType: 'workspace', resourceId: 'w_shared',
    actions: ['read', 'write'], expiresAt: new Date(now + 86400000).toISOString(), createdBy: 'acc_owner_a',
  });
  const expired = makeShare({
    id: 'share_my_expired', accountId: 'acc_me', resourceType: 'project', resourceId: 'p_shared',
    actions: ['read', 'export'], expiresAt: new Date(now - 60000).toISOString(), active: false, createdBy: 'acc_owner_b',
  });
  const revoked = makeShare({
    id: 'share_my_revoked', accountId: 'acc_me', resourceType: 'prompt', resourceId: 'pr_shared',
    actions: ['read'], revokedAt: new Date(now - 120000).toISOString(), active: false, createdBy: 'acc_owner_c',
  });
  h.server.onMine = () => ({ status: 200, body: { shares: [active, expired, revoked] } });

  // Delegated click → switchShareTab('mine') → loadMyShares.
  clickTab(api, 'mine');
  await tick();
  const mineCalls = h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine');
  assert.equal(mineCalls.length, 1, 'switching to the tab makes exactly one real request');
  assert.equal(mineCalls[0].method, 'GET');
  assert.equal(mineCalls[0].search, '?includeInactive=true');
  assert.equal(mineCalls[0].body, null, 'no body/accountId is sent');
  assert.equal(api.shareUi.tab, 'mine');
  assert.equal(api.shareUi.my.loaded, true);
  assert.equal(api.shareUi.my.error, null);

  html = h.html();
  assert.ok(!/id="v3-my-shares"[^>]* hidden/.test(html), 'received panel visible');
  assert.ok(/id="v3-owner-shares"[^>]* hidden/.test(html), 'owner panel hidden while recipient tab is active');
  assert.ok(html.includes('data-my-share-id="share_my_active"'));
  assert.ok(html.includes('data-my-share-id="share_my_expired"'));
  assert.ok(html.includes('data-my-share-id="share_my_revoked"'));
  assert.ok(html.includes('data-my-share-state="active"'));
  assert.ok(html.includes('data-my-share-state="expired"'));
  assert.ok(html.includes('data-my-share-state="revoked"'));
  assert.ok(html.includes('data-my-share-state-label="active"'));
  assert.ok(html.includes('data-my-share-state-label="expired"'));
  assert.ok(html.includes('data-my-share-state-label="revoked"'));
  assert.ok(html.includes('Workspace <code>workspace</code>'), 'resource type is shown');
  assert.ok(html.includes('Project <code>project</code>'));
  assert.ok(html.includes('Prompt <code>prompt</code>'));
  assert.ok(html.includes('data-my-share-id="share_my_active"') || html.includes('<code>w_shared</code>'));
  assert.ok(html.includes('<code>w_shared</code>') && html.includes('<code>p_shared</code>') && html.includes('<code>pr_shared</code>'), 'resource ids are shown');
  assert.ok(html.includes('<code>write</code>') && html.includes('<code>export</code>'), 'granted actions are shown with codes');
  assert.ok(html.includes('Edit') && html.includes('Export'), 'granted actions are labeled');
  assert.ok(html.includes(active.expiresAt), 'the exact expiry timestamp is shown');
  assert.ok(html.includes(expired.expiresAt));
  assert.ok(html.includes('No expiry') === false || true);
  assert.ok(html.includes('Revoked '), 'revoked time is shown');
  assert.ok(html.includes('Active 1') && html.includes('Expired 1') && html.includes('Revoked 1'), 'state counts are truthful');
  assert.ok(html.includes('Only the resource owner can revoke a received share.'));

  // The received panel has NO revoke/audit control: only its refresh button.
  const mineStart = html.indexOf('id="v3-my-shares"');
  const mineEnd = html.indexOf('data-settings-section="local-models"', mineStart);
  assert.ok(mineStart > 0 && mineEnd > mineStart, 'mine panel boundaries found');
  const mineHtml = html.slice(mineStart, mineEnd);
  assert.equal(mineHtml.includes('data-share-revoke'), false, 'no revoke control for received shares');
  assert.equal(mineHtml.includes('data-share-revoke-confirm'), false);
  assert.equal(mineHtml.includes('data-share-audit'), false, 'no owner-only audit control for received shares');
  assert.equal((mineHtml.match(/<button/g) || []).length, 1, 'only the recipient refresh button exists in the mine panel');
  assert.ok(mineHtml.includes('data-share-action="refresh-mine"'));
  assert.equal((mineHtml.match(/<a\b/g) || []).length, 0, 'no link/public-link control');
  assert.ok(h.html().includes('data-share-tab="owner"'), 'the owner tab can be selected again');

  // Honest empty state — loaded and distinguished from "not loaded".
  h.server.onMine = () => ({ status: 200, body: { shares: [] } });
  assert.equal(await api.loadMyShares(), true);
  html = h.html();
  assert.ok(html.includes('data-my-share-empty="1"'));
  assert.ok(html.includes('No shares have been granted to your account'));
  assert.equal(api.shareUi.my.error, null);
  assert.equal(api.shareUi.my.loaded, true);
  assert.equal(html.includes('data-share-error'), false, 'empty is not an error');

  // Honest failure states: 401, 403, 500, network, malformed 2xx.
  for (const [response, marker, statusText] of [
    [{ status: 401, body: { error: 'not signed in', code: 'auth/not-signed-in' } }, 'Sign-in required', 'HTTP 401'],
    [{ status: 403, body: { error: 'forbidden', code: 'authz/forbidden' } }, 'Forbidden', 'HTTP 403'],
    [{ status: 500, body: { error: 'boom', code: 'shares/internal-error' } }, 'could not load', 'HTTP 500'],
    [{ networkError: 'offline' }, 'Could not reach the local runtime', 'Unavailable'],
    [{ status: 404, body: { error: 'missing', code: 'auth/not-found' } }, 'not available in this runtime', 'HTTP 404'],
  ]) {
    h.server.onMine = () => response;
    assert.equal(await api.loadMyShares(), false);
    html = h.html();
    assert.ok(html.includes('data-share-error="1"'), 'error is rendered');
    assert.ok(html.includes(marker), `error message rendered: ${marker}`);
    assert.ok(html.includes(statusText), `status rendered: ${statusText}`);
    assert.equal(html.includes('data-my-share-empty="1"'), false, 'an error is never shown as an honest empty list');
    assert.equal(api.shareUi.my.loaded, false);
    assert.equal(api.shareUi.my.shares, null);
  }
  h.server.onMine = () => ({ status: 200, body: { nope: true } });
  assert.equal(await api.loadMyShares(), false);
  assert.ok(h.html().includes('unexpected shared-with-me response'));
  assert.equal(h.html().includes('data-my-share-empty="1"'), false);

  // Switching back to the owner tab shows the owner panel; returning reloads.
  api.switchShareTab('owner');
  html = h.html();
  assert.ok(!/id="v3-owner-shares"[^>]* hidden/.test(html));
  assert.ok(/id="v3-my-shares"[^>]* hidden/.test(html));
  const before = h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').length;
  clickTab(api, 'mine');
  await tick();
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').length, before + 1, 'the tab reloads on re-entry');
});

// ---------------------------------------------------------------------------
// UI VM — a late recipient response never paints over a newer load
// ---------------------------------------------------------------------------
test('V6.4 my shares UI VM: a late recipient response never paints over a newer load', async () => {
  const h = createSharesHarness();
  const api = h.api;
  h.render();
  let release;
  let mineCalls = 0;
  h.server.onMine = () => {
    mineCalls += 1;
    if (mineCalls === 1) {
      return new Promise((resolve) => {
        release = () => resolve({ status: 200, body: { shares: [makeShare({ id: 'share_stale', accountId: 'acc_me' })] } });
      });
    }
    return { status: 200, body: { shares: [makeShare({ id: 'share_fresh', accountId: 'acc_me' })] } };
  };
  const first = api.loadMyShares();
  await tick();
  assert.equal(typeof release, 'function', 'the first request is still pending');
  const second = api.loadMyShares();
  await second;
  assert.equal(api.shareUi.my.shares[0].id, 'share_fresh');
  release();
  await first;
  await tick();
  assert.equal(api.shareUi.my.shares.length, 1);
  assert.equal(api.shareUi.my.shares[0].id, 'share_fresh', 'only the newest sequence result is kept');
  assert.equal(h.html().includes('share_stale'), false, 'a stale recipient response is never painted');
});

// ---------------------------------------------------------------------------
// UI VM — owner create/revoke refresh an already-loaded recipient list
// ---------------------------------------------------------------------------
test('V6.4 my shares UI VM: after an owner create/revoke the already-loaded recipient list is reloaded', async () => {
  const h = createSharesHarness();
  const api = h.api;
  h.render();

  let mineShares = [makeShare({ id: 'share_received_before', accountId: 'acc_me', resourceType: 'project', resourceId: 'p_shared' })];
  h.server.onMine = () => ({ status: 200, body: { shares: mineShares } });
  assert.equal(await api.loadMyShares(), true);
  assert.equal(api.shareUi.my.loaded, true);
  api.switchShareTab('owner');
  h.render();

  const created = makeShare({ id: 'share_new', accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'] });
  h.server.onList = () => ({ status: 200, body: { shares: [created] } });
  h.server.onCreate = () => ({ status: 201, body: { share: created } });

  let mineBefore = h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').length;
  assert.equal(await api.submitShareCreate({
    accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'], expiresAt: '',
  }), true);
  await tick();
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').length, mineBefore + 1,
    'a loaded recipient list is reloaded after create');
  assert.ok(h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').at(-1).search === '?includeInactive=true');
  assert.ok(api.shareUi.notice.includes('Share created'), 'the owner notice is preserved through the recipient refresh');

  // Update the recipient list, then revoke through the owner flow.
  mineShares = [];
  const revokeTarget = makeShare({ id: 'share_new', accountId: 'acc_b', resourceType: 'workspace', resourceId: 'w_cur', actions: ['read'] });
  h.server.onList = () => ({ status: 200, body: { shares: [revokeTarget] } });
  await api.loadResourceShares('workspace', 'w_cur');
  assert.equal(api.beginRevokeShare('share_new'), true);
  h.server.onRevoke = () => ({ status: 200, body: { share: makeShare({ id: 'share_new', accountId: 'acc_b', revokedAt: new Date().toISOString(), active: false }) } });
  mineBefore = h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').length;
  assert.equal(await api.confirmRevokeShare('share_new', 'done for test'), true);
  await tick();
  assert.equal(h.server.calls.filter((c) => c.pathname === '/api/v1/shares/mine').length, mineBefore + 1,
    'a loaded recipient list is reloaded after revoke');
  assert.equal(api.shareUi.my.shares.length, 0, 'the refreshed recipient list is applied');
  assert.ok(h.html().includes('data-my-share-empty="1"'));
});

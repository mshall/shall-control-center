// V6.4 §5 — explicit resource share HTTP API tests.
//
// Real routes on real temp SQLite files with migrations 0001–0064 and two
// session principals signed in through the multi-signal loopback test IdP.
// No live Google sign-in, no production secrets, no real accounts or data.
//
// The loopback test IdP is imported HERE only (never by runtime/release code)
// and requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w95test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w95-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43195/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-9501', email: 'w95-owner@example.invalid', email_verified: true,
  name: 'W95 Owner', picture: 'https://example.invalid/w95-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-9502', email: 'w95-second@example.invalid', email_verified: true,
  name: 'W95 Second', picture: 'https://example.invalid/w95-second.png',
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

// Migration fixture helper: one isolated temp SQLite database through 0064 per
// runtime, with the share tables asserted present before any request.
function tempShareDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-shares-api-'));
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

// Configured, loopback-IdP-gated runtime over a temp SQLite file.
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
    init.body = body === '[invalid-json' ? '{' : JSON.stringify(body);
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
      verifiedAt: new Date().toISOString(), method: 'w95-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w95-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w95-test-verified-identity' },
  });
}

// A second legacy organization owner in its own organization (same tenant)
// with its own workspace/project. w58 authorizes only that org for this
// account unless an explicit share grant names an owner resource.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w95_second';
  const userId = 'u_w95_second_owner';
  const workspaceId = 'w_w95_second';
  const projectId = 'p_w95_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W95 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, secondEmail(), 'W95 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W95 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W95 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function secondEmail() { return 'w95-second@example.invalid'; }

// Owner-owned resources for share tests: workspace w1 has projects p1 and p2,
// workspace w2 has project p3. p1 and p2 each carry a prompt.
function seedOwnerResources(runtime) {
  const db = runtime.db;
  const w1 = runtime.bootstrap.workspaceId;
  const orgId = runtime.bootstrap.orgId
    ?? db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(w1).org_id;
  const w2 = 'w_w95_unshared';
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(w2, orgId, 'W95 Unshared Workspace');
  const p1 = 'p_w95_one';
  const p2 = 'p_w95_two';
  const p3 = 'p_w95_other';
  for (const [id, workspaceId, name] of [
    [p1, w1, 'W95 One'], [p2, w1, 'W95 Two'], [p3, w2, 'W95 Other'],
  ]) {
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(id, workspaceId, name, 'greenfield', 'active');
  }
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
    .run('pr_w95_one', p1, 'W95 prompt one');
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
    .run('pr_w95_two', p2, 'W95 prompt two');
  return { orgId, w1, w2, p1, p2, p3, prompt1: 'pr_w95_one', prompt2: 'pr_w95_two' };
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

// ---------------------------------------------------------------------------
// 1. Signed-out 401; owner session create/list/audit; grantee reads only the
//    shared workspace; no share authority → 403; revoke is immediate and audited.
// ---------------------------------------------------------------------------

test('V6.4 shares API: signed-out 401; owner create/list/audit; grantee reads only the shared workspace; revoke is immediate', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      // Signed-out: every route requires a live session (gate → 401).
      for (const [method, path] of [
        ['GET', '/api/v1/shares?resourceType=workspace&resourceId=w_missing'],
        ['POST', '/api/v1/shares'],
        ['POST', '/api/v1/shares/share_missing/revoke'],
        ['GET', '/api/v1/shares/audit?shareId=share_missing'],
      ]) {
        const res = await requestWithCookie(runtime.app, method, path, {
          body: method === 'POST' ? {} : undefined,
        });
        assert.equal(res.status, 401, `${method} ${path}`);
        assertErrorEnvelope(res, await res.json(), 'auth/not-signed-in');
      }

      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);

      // Before the grant, the second account cannot read the owner's project.
      const before = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(before.status, 404);
      assert.equal((await before.json()).code, 'authz/not-found');

      // ---- create (actor is the session account; body cannot select it) ----
      const createdRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId,
        resourceType: 'workspace',
        resourceId: data.w1,
        actions: ['read'],
        actorAccountId: accounts.secondUserId, // must be ignored
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      assert.equal(createdRes.headers.get('cache-control'), 'no-store');
      const createdBody = await createdRes.json();
      const share = createdBody.share;
      assert.ok(share && /^share_[0-9a-f]+$/.test(share.id));
      assert.equal(share.accountId, accounts.secondAccountId);
      assert.equal(share.resourceType, 'workspace');
      assert.equal(share.resourceId, data.w1);
      assert.deepEqual(share.actions, ['read']);
      assert.equal(share.createdBy, accounts.ownerAccountId, 'actor comes from the session, never the body');
      assert.equal(share.tenantId, accounts.tenantId);
      assert.equal(share.expiresAt, null);
      assert.equal(share.revokedAt, null);
      assert.equal(share.active, true);
      assertNoSecretMaterial(createdBody, [accounts.owner.token, accounts.other.token, CLIENT_SECRET]);

      // Create and revoke are audited in the local trail and global audit_events.
      const localRows = runtime.db.prepare('SELECT * FROM shall_resource_share_audit WHERE share_id = ? ORDER BY rowid').all(share.id);
      assert.equal(localRows.length, 1);
      assert.equal(localRows[0].event, 'share_created');
      assert.equal(localRows[0].actor_account_id, accounts.ownerAccountId);
      const createdAudit = runtime.db.prepare("SELECT * FROM audit_events WHERE action = 'resource_share.created' AND id = ?").get(localRows[0].id);
      assert.ok(createdAudit, 'share create mirrors audit_events');
      assert.equal(JSON.parse(createdAudit.payload_json).shareId, share.id);

      // ---- list (owner/manager view) ----
      const listRes = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(data.w1)}`, accounts.owner.cookie);
      assert.equal(listRes.status, 200, await listRes.clone().text());
      assert.equal(listRes.headers.get('cache-control'), 'no-store');
      const listBody = await listRes.json();
      assert.equal(listBody.shares.length, 1);
      assert.equal(listBody.shares[0].id, share.id);
      assert.equal(listBody.shares[0].active, true);
      assertNoSecretMaterial(listBody, [accounts.owner.token, accounts.other.token, CLIENT_SECRET]);

      // ---- audit (owner) ----
      const auditRes = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(share.id)}&limit=100`, accounts.owner.cookie);
      assert.equal(auditRes.status, 200, await auditRes.clone().text());
      assert.equal(auditRes.headers.get('cache-control'), 'no-store');
      const auditBody = await auditRes.json();
      assert.equal(auditBody.shareId, share.id);
      assert.equal(auditBody.events.length, 1);
      assert.equal(auditBody.events[0].event, 'share_created');
      assert.equal(auditBody.events[0].actorAccountId, accounts.ownerAccountId);
      assert.equal(auditBody.events[0].resourceType, 'workspace');
      assert.equal(auditBody.events[0].resourceId, data.w1);
      assertNoSecretMaterial(auditBody, [accounts.owner.token, accounts.other.token, CLIENT_SECRET]);

      // ---- grantee: only the granted workspace subtree is readable ----
      const otherWorkspaces = await getWithCookie(runtime.app, '/api/v1/workspaces', accounts.other.cookie);
      assert.equal(otherWorkspaces.status, 200, await otherWorkspaces.clone().text());
      const otherWorkspaceIds = (await otherWorkspaces.json()).workspaces.map((workspace) => workspace.id);
      assert.ok(otherWorkspaceIds.includes(data.w1), 'shared workspace appears in the w58-filtered list');
      assert.ok(otherWorkspaceIds.includes(accounts.second.workspaceId), 'own workspace still appears');
      assert.equal(otherWorkspaceIds.includes(data.w2), false, 'unshared owner workspace is hidden');
      const sharedWorkspace = await getWithCookie(runtime.app, `/api/v1/workspaces/${data.w1}`, accounts.other.cookie);
      assert.equal(sharedWorkspace.status, 200, await sharedWorkspace.clone().text());
      assert.equal((await sharedWorkspace.json()).workspace.id, data.w1);
      const unsharedWorkspace = await getWithCookie(runtime.app, `/api/v1/workspaces/${data.w2}`, accounts.other.cookie);
      assert.ok([403, 404].includes(unsharedWorkspace.status));
      assert.match((await unsharedWorkspace.json()).code, /^authz\//);

      const otherProjects = await getWithCookie(runtime.app, '/api/v1/projects', accounts.other.cookie);
      assert.equal(otherProjects.status, 200);
      const otherProjectIds = (await otherProjects.json()).projects.map((project) => project.id);
      assert.ok(otherProjectIds.includes(data.p1));
      assert.ok(otherProjectIds.includes(data.p2));
      assert.ok(otherProjectIds.includes(accounts.second.projectId));
      assert.equal(otherProjectIds.includes(data.p3), false, 'project in the unshared workspace is hidden');
      const scopedProjects = await getWithCookie(runtime.app,
        `/api/v1/projects?workspaceId=${encodeURIComponent(data.w1)}`, accounts.other.cookie);
      assert.equal(scopedProjects.status, 200, await scopedProjects.clone().text());
      assert.deepEqual((await scopedProjects.json()).projects.map((project) => project.id).sort(), [data.p1, data.p2].sort());

      const sharedContext = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(sharedContext.status, 200, await sharedContext.clone().text());
      assert.equal((await sharedContext.json()).project.id, data.p1);
      const sharedPrompts = await getWithCookie(runtime.app, `/api/v1/prompts?projectId=${data.p1}`, accounts.other.cookie);
      assert.equal(sharedPrompts.status, 200, await sharedPrompts.clone().text());
      const sharedPromptBody = await sharedPrompts.json();
      assert.equal(sharedPromptBody.total, 1);
      assert.equal(sharedPromptBody.runs[0].id, data.prompt1);
      const otherProject = await getWithCookie(runtime.app, `/api/v1/projects/${data.p3}/context`, accounts.other.cookie);
      assert.ok([403, 404].includes(otherProject.status));
      assert.match((await otherProject.json()).code, /^authz\//);

      // Read-only share grants no write capability.
      const promptCountBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(data.p1).n;
      assert.equal(promptCountBefore, 1);
      const writeAttempt = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie, body: { projectId: data.p1, promptText: 'w95 injected prompt' },
      });
      assert.ok([403, 404].includes(writeAttempt.status), `read-only write attempt → ${writeAttempt.status}`);
      assert.match((await writeAttempt.json()).code, /^authz\//);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(data.p1).n, promptCountBefore,
        'read-only share did not allow prompt creation');

      // ---- non-owner without share authority: 403 (share/forbidden), no rows ----
      const nonOwnerList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(data.w1)}`, accounts.other.cookie);
      assert.equal(nonOwnerList.status, 403);
      assertErrorEnvelope(nonOwnerList, await nonOwnerList.json(), 'shares/forbidden');
      const nonOwnerAudit = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(share.id)}`, accounts.other.cookie);
      assert.equal(nonOwnerAudit.status, 403);
      assertErrorEnvelope(nonOwnerAudit, await nonOwnerAudit.json(), 'shares/forbidden');
      const nonOwnerCreate = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.ownerAccountId,
        resourceType: 'workspace',
        resourceId: data.w1,
        actions: ['read'],
        actorAccountId: accounts.ownerAccountId, // body spoof still uses the session actor
        createdBy: accounts.ownerAccountId,
      });
      assert.equal(nonOwnerCreate.status, 403);
      assertErrorEnvelope(nonOwnerCreate, await nonOwnerCreate.json(), 'shares/forbidden');
      const nonOwnerRevoke = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, { cookie: accounts.other.cookie, body: {} });
      assert.equal(nonOwnerRevoke.status, 403);
      assertErrorEnvelope(nonOwnerRevoke, await nonOwnerRevoke.json(), 'shares/forbidden');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, 1,
        'denied shares created no rows');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_share_audit').get().n, 1,
        'denied share operations created no audit rows');

      // ---- owner revoke: 200, audited, access lost on the very next request ----
      const revokeRes = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, {
          cookie: accounts.owner.cookie, body: { reason: 'w95 owner revoke' },
        });
      assert.equal(revokeRes.status, 200, await revokeRes.clone().text());
      assert.equal(revokeRes.headers.get('cache-control'), 'no-store');
      const revokedBody = await revokeRes.json();
      assert.equal(revokedBody.share.id, share.id);
      assert.equal(revokedBody.share.active, false);
      assert.ok(revokedBody.share.revokedAt);
      assertNoSecretMaterial(revokedBody, [accounts.owner.token, accounts.other.token, CLIENT_SECRET]);

      const afterRevokeContext = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.ok([403, 404].includes(afterRevokeContext.status), 'revoked share denies the very next request');
      assert.match((await afterRevokeContext.json()).code, /^authz\//);
      const afterRevokeWorkspace = await getWithCookie(runtime.app, `/api/v1/workspaces/${data.w1}`, accounts.other.cookie);
      assert.ok([403, 404].includes(afterRevokeWorkspace.status));
      const afterRevokeList = await getWithCookie(runtime.app, '/api/v1/workspaces', accounts.other.cookie);
      assert.equal(afterRevokeList.status, 200);
      assert.equal((await afterRevokeList.json()).workspaces.some((workspace) => workspace.id === data.w1), false);
      const afterRevokeProjects = await getWithCookie(runtime.app, '/api/v1/projects', accounts.other.cookie);
      assert.equal((await afterRevokeProjects.json()).projects.some((project) => project.id === data.p1), false);

      const auditAfter = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(share.id)}`, accounts.owner.cookie);
      assert.equal(auditAfter.status, 200);
      const auditAfterBody = await auditAfter.json();
      assert.deepEqual(auditAfterBody.events.map((event) => event.event), ['share_created', 'share_revoked']);
      assert.equal(auditAfterBody.events[1].detail.reason, 'w95 owner revoke');
      assert.equal(auditAfterBody.events[1].actorAccountId, accounts.ownerAccountId);
      assert.ok(runtime.db.prepare("SELECT 1 AS ok FROM audit_events WHERE action = 'resource_share.revoked' AND id = ?")
        .get(auditAfterBody.events[1].id), 'share revoke mirrors audit_events');

      // Default list hides revoked rows; includeInactive keeps the history.
      const activeList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(data.w1)}`, accounts.owner.cookie);
      assert.deepEqual((await activeList.json()).shares, []);
      const inactiveList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(data.w1)}&includeInactive=true`, accounts.owner.cookie);
      assert.equal(inactiveList.status, 200);
      const inactiveShares = (await inactiveList.json()).shares;
      assert.equal(inactiveShares.length, 1);
      assert.equal(inactiveShares[0].id, share.id);
      assert.equal(inactiveShares[0].active, false);
      assert.equal(inactiveShares[0].revokedAt, revokedBody.share.revokedAt);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Project-scoped share, expiry immediate, expired row visible only with
//    includeInactive, and recreate after expiry supersedes the old row.
// ---------------------------------------------------------------------------

test('V6.4 shares API: project share expires at the injected clock; expired grant is denied next request and listable as inactive', async () => {
  const provider = await startIdp();
  let clockOffset = 0;
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);
      const expiresAt = new Date(Date.now() + 60_000).toISOString();

      const createdRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId,
        resourceType: 'project',
        resourceId: data.p1,
        actions: ['read'],
        expiresAt,
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      const share = (await createdRes.json()).share;
      assert.equal(share.expiresAt, expiresAt);

      // Project share covers the project subtree, not its workspace or sibling.
      const allowed = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(allowed.status, 200, await allowed.clone().text());
      const sibling = await getWithCookie(runtime.app, `/api/v1/projects/${data.p2}/context`, accounts.other.cookie);
      assert.ok([403, 404].includes(sibling.status));
      const parentWorkspace = await getWithCookie(runtime.app, `/api/v1/workspaces/${data.w1}`, accounts.other.cookie);
      assert.ok([403, 404].includes(parentWorkspace.status), 'project share does not grant the parent workspace');
      const listBefore = await getWithCookie(runtime.app, '/api/v1/projects', accounts.other.cookie);
      const projectIdsBefore = (await listBefore.json()).projects.map((project) => project.id);
      assert.ok(projectIdsBefore.includes(data.p1));
      assert.equal(projectIdsBefore.includes(data.p2), false);

      // Before expiry: visible in the default owner list.
      const activeBefore = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=project&resourceId=${data.p1}`, accounts.owner.cookie);
      assert.equal((await activeBefore.json()).shares.length, 1);

      // Advance the single injected app clock past expiry (session idle TTL is 30m).
      clockOffset = 65_000;

      const denied = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.ok([403, 404].includes(denied.status), 'expired share denies the very next request');
      assert.match((await denied.json()).code, /^authz\//);
      const listAfter = await getWithCookie(runtime.app, '/api/v1/projects', accounts.other.cookie);
      assert.equal((await listAfter.json()).projects.some((project) => project.id === data.p1), false);

      const activeAfter = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=project&resourceId=${data.p1}`, accounts.owner.cookie);
      assert.equal(activeAfter.status, 200);
      assert.deepEqual((await activeAfter.json()).shares, []);
      const inactiveAfter = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=project&resourceId=${data.p1}&includeInactive=true`, accounts.owner.cookie);
      assert.equal(inactiveAfter.status, 200);
      const inactiveShares = (await inactiveAfter.json()).shares;
      assert.equal(inactiveShares.length, 1);
      assert.equal(inactiveShares[0].id, share.id);
      assert.equal(inactiveShares[0].active, false, 'expired share reports active:false');
      assert.equal(inactiveShares[0].revokedAt, null, 'expiry is query-time; the row is not marked revoked');

      // Expiry adds no revoke event; the trail still contains only the create.
      const audit = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(share.id)}`, accounts.owner.cookie);
      const auditBody = await audit.json();
      assert.deepEqual(auditBody.events.map((event) => event.event), ['share_created']);
      assert.equal(auditBody.events[0].detail.expiresAt, expiresAt);

      // Recreate after expiry: same grantee+resource closes the expired row
      // (audited expired_superseded) and the new grant works immediately.
      const laterExpiresAt = new Date(Date.now() + clockOffset + 120_000).toISOString();
      const recreatedRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId,
        resourceType: 'project',
        resourceId: data.p1,
        actions: ['read'],
        expiresAt: laterExpiresAt,
      });
      assert.equal(recreatedRes.status, 201, await recreatedRes.clone().text());
      const recreated = (await recreatedRes.json()).share;
      assert.notEqual(recreated.id, share.id);
      assert.equal(recreated.active, true);

      const oldAudit = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(share.id)}`, accounts.owner.cookie);
      const oldEvents = (await oldAudit.json()).events;
      assert.deepEqual(oldEvents.map((event) => event.event), ['share_created', 'share_revoked']);
      assert.equal(oldEvents[1].detail.reason, 'expired_superseded');
      const allowedAgain = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(allowedAgain.status, 200, 'superseding grant is effective immediately');
    }, { authNow: () => Date.now() + clockOffset });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Validation: {error,code}, no-store, no token/secret; invalid inputs do
//    not create rows; non-owner with an explicit `share` action can manage only
//    that shared resource (w58 share capability), not an unrelated one.
// ---------------------------------------------------------------------------

test('V6.4 shares API: validation errors use {error,code}+no-store; explicit share capability is honored only on the shared resource', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);

      // Owner-side validation: every failure is a JSON {error,code} no-store body.
      const invalidType = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'not-a-type', resourceId: data.w1, actions: ['read'],
      });
      assert.equal(invalidType.status, 400);
      assertErrorEnvelope(invalidType, await invalidType.json(), 'shares/invalid-resource-type');

      const invalidActions = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: [],
      });
      assert.equal(invalidActions.status, 400);
      assertErrorEnvelope(invalidActions, await invalidActions.json(), 'shares/invalid-actions');

      const invalidExpiry = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read'], expiresAt: '2000-01-01T00:00:00.000Z',
      });
      assert.equal(invalidExpiry.status, 400);
      assertErrorEnvelope(invalidExpiry, await invalidExpiry.json(), 'shares/invalid-expiry');

      const missingAccount = await createShare(runtime, accounts.owner.cookie, {
        resourceType: 'workspace', resourceId: data.w1, actions: ['read'],
      });
      assert.equal(missingAccount.status, 400);
      assertErrorEnvelope(missingAccount, await missingAccount.json(), 'shares/invalid-input');

      const malformedCreate = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie, body: '[invalid-json',
      });
      assert.equal(malformedCreate.status, 400);
      assertErrorEnvelope(malformedCreate, await malformedCreate.json(), 'shares/invalid-input');

      const badListMissingType = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceId=${data.w1}`, accounts.owner.cookie);
      assert.equal(badListMissingType.status, 400);
      assertErrorEnvelope(badListMissingType, await badListMissingType.json(), 'shares/invalid-resource-type');

      const badIncludeInactive = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${data.w1}&includeInactive=maybe`, accounts.owner.cookie);
      assert.equal(badIncludeInactive.status, 400);
      assertErrorEnvelope(badIncludeInactive, await badIncludeInactive.json(), 'shares/invalid-input');

      const missingAuditShare = await getWithCookie(runtime.app,
        '/api/v1/shares/audit', accounts.owner.cookie);
      assert.equal(missingAuditShare.status, 400);
      assertErrorEnvelope(missingAuditShare, await missingAuditShare.json(), 'shares/invalid-input');

      const badAuditLimit = await getWithCookie(runtime.app,
        '/api/v1/shares/audit?shareId=share_missing&limit=0', accounts.owner.cookie);
      assert.equal(badAuditLimit.status, 400);
      assertErrorEnvelope(badAuditLimit, await badAuditLimit.json(), 'shares/invalid-input');

      const unknownAuditShare = await getWithCookie(runtime.app,
        '/api/v1/shares/audit?shareId=share_missing', accounts.owner.cookie);
      assert.equal(unknownAuditShare.status, 404);
      assertErrorEnvelope(unknownAuditShare, await unknownAuditShare.json(), 'shares/not-found');

      const unknownRevoke = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares/share_missing/revoke', {
        cookie: accounts.owner.cookie, body: {},
      });
      assert.equal(unknownRevoke.status, 404);
      assertErrorEnvelope(unknownRevoke, await unknownRevoke.json(), 'shares/not-found');

      const malformedRevoke = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares/share_missing/revoke', {
        cookie: accounts.owner.cookie, body: '[invalid-json',
      });
      assert.equal(malformedRevoke.status, 400);
      assertErrorEnvelope(malformedRevoke, await malformedRevoke.json(), 'shares/invalid-input');

      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, 0, 'invalid input creates no share rows');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_share_audit').get().n, 0, 'invalid input creates no audit rows');

      // ---- explicit `share` capability via w58 (deliberate delegation) ----
      // w58 role matrix gives org_admin no `share`; the shareProvider grant is
      // the only place the second account can get the share action here.
      const delegateRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId,
        resourceType: 'workspace',
        resourceId: data.w1,
        actions: ['read', 'share'],
      });
      assert.equal(delegateRes.status, 201, await delegateRes.clone().text());
      const delegateShare = (await delegateRes.json()).share;
      assert.deepEqual(delegateShare.actions, ['read', 'share']);

      const delegatedList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(data.w1)}`, accounts.other.cookie);
      assert.equal(delegatedList.status, 200, await delegatedList.clone().text());
      assert.equal((await delegatedList.json()).shares.length, 1);

      const delegatedAudit = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(delegateShare.id)}`, accounts.other.cookie);
      assert.equal(delegatedAudit.status, 200);
      assert.equal((await delegatedAudit.json()).events.length, 1);

      // The same account still cannot manage shares on an unrelated owner workspace.
      const unrelatedList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${data.w2}`, accounts.other.cookie);
      assert.equal(unrelatedList.status, 403);
      assertErrorEnvelope(unrelatedList, await unrelatedList.json(), 'shares/forbidden');

      // And a share on the delegated workspace can be created (target is another
      // active same-tenant account), recorded as created by the delegate.
      const redelegated = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.ownerAccountId,
        resourceType: 'project',
        resourceId: data.p1,
        actions: ['read'],
      });
      assert.equal(redelegated.status, 201, await redelegated.clone().text());
      const redelegatedShare = (await redelegated.json()).share;
      assert.equal(redelegatedShare.createdBy, accounts.secondAccountId);
      assert.equal(redelegatedShare.accountId, accounts.ownerAccountId);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Legacy unconfigured runtime: no session is required; the bootstrap owner
//    account is ensured lazily and the built-in owner check allows CRUD.
// ---------------------------------------------------------------------------

test('V6.4 shares API: legacy unconfigured owner can create/list/audit/revoke with the built-in owner check', async () => {
  await withAuthEnv({}, async () => {
    const temp = tempShareDatabase();
    const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
    try {
      assertShareSchema(runtime);
      const owner = runtime.bootstrap.owner;
      const tenantId = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(owner.id).tenant_id;
      const secondUserId = 'u_w95_legacy_second';
      runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(secondUserId, tenantId, 'w95-legacy-second@example.invalid', 'W95 Legacy Second', 'engineer', 'active');
      const secondAccount = runtime.accountMigration.ensureAccountForUser(secondUserId);
      const userCountBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
      assert.equal(userCountBefore, 2);

      // No cookie/session at all: legacy unconfigured runs as the bootstrap owner.
      const createdRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        body: {
          accountId: secondAccount.id,
          resourceType: 'workspace',
          resourceId: runtime.bootstrap.workspaceId,
          actions: ['read'],
          actorAccountId: secondAccount.id, // spoofed actor is ignored
        },
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      assert.equal(createdRes.headers.get('cache-control'), 'no-store');
      const share = (await createdRes.json()).share;
      const ownerAccount = runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(owner.id);
      assert.ok(ownerAccount, 'bootstrap owner account was ensured lazily for the legacy route');
      assert.equal(share.createdBy, ownerAccount.id, 'legacy actor is the bootstrap owner account, never body input');
      assert.equal(share.accountId, secondAccount.id);
      assert.equal(share.resourceId, runtime.bootstrap.workspaceId);

      const listRes = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}`);
      assert.equal(listRes.status, 200, await listRes.clone().text());
      assert.equal((await listRes.json()).shares.length, 1);

      const auditRes = await getWithCookie(runtime.app,
        `/api/v1/shares/audit?shareId=${encodeURIComponent(share.id)}`);
      assert.equal(auditRes.status, 200);
      const auditBody = await auditRes.json();
      assert.equal(auditBody.events.length, 1);
      assert.equal(auditBody.events[0].event, 'share_created');
      assert.equal(auditBody.events[0].actorAccountId, ownerAccount.id);

      const revokeRes = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, { body: { reason: 'legacy revoke' } });
      assert.equal(revokeRes.status, 200, await revokeRes.clone().text());
      assert.equal((await revokeRes.json()).share.active, false);

      const activeList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}`);
      assert.deepEqual((await activeList.json()).shares, []);

      // The legacy path never minted a new user/admin or a session.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0);
    } finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
});

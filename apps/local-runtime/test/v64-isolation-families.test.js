// V6.4 A05 — remaining owner-only data families, two-account loopback-IdP tests.
//
// Real auth-gated createApp + real temp SQLite migrations (through 0064) with
// four session principals signed in through the multi-signal loopback test IdP:
//   A = instance owner account (linked to bootstrap.owner)
//   B = second org_owner in its own organization (same tenant)
//   C = org_admin in A's organization (role boundary, never a superuser)
//   D = org_owner in a different tenant (cross-tenant id guess must 404)
//
// Families covered here: conversations list/search, artifacts + attachment
// files, game projects (+ asset/build children), approvals, backlog/flow
// views, knowledge/context-graph search, costs/exports, devices, audit/events.
// Families intentionally left on the owner-only fallthrough are asserted in
// the final test and documented in
// docs/implementation/workstreams/v64-isolation-families.md.
//
// The loopback IdP is imported HERE only (never by runtime/release code) and
// requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { signRequest } from '@shall/shall-remote';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w104test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w104-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43104/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-10401', email: 'w104-owner@example.invalid', email_verified: true,
  name: 'W104 Owner', picture: 'https://example.invalid/w104-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-10402', email: 'w104-second@example.invalid', email_verified: true,
  name: 'W104 Second', picture: 'https://example.invalid/w104-second.png',
});
const ADMIN_USER = Object.freeze({
  sub: 'google-sub-admin-10403', email: 'w104-admin@example.invalid', email_verified: true,
  name: 'W104 Admin', picture: 'https://example.invalid/w104-admin.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-third-10404', email: 'w104-third@example.invalid', email_verified: true,
  name: 'W104 Third', picture: 'https://example.invalid/w104-third.png',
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

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER, ADMIN_USER, THIRD_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempIsolationDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-isolation-families-'));
  return {
    dir,
    dbPath: join(dir, 'isolation-families.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

async function withIsolationRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempIsolationDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try { await run(runtime); }
    finally {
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
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w104-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w104-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w104-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w104_second';
  const userId = 'u_w104_second_owner';
  const workspaceId = 'w_w104_second';
  const projectId = 'p_w104_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W104 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W104 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W104 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W104 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// org_admin membership in the OWNER's organization: w58 grants read/write/
// approve/export there, but never cost, share or another user's device.
function createAdminAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  const userId = 'u_w104_admin';
  // Created as a legacy org_owner only long enough to pass the existing
  // AccountMigration owner-proof link; prepareAccounts() then demotes the
  // legacy + normalized membership to org_admin before any sign-in.
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, ADMIN_USER.email, 'W104 Admin', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  return { orgId, userId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w104_third_tenant';
  const orgId = 'o_w104_third';
  const userId = 'u_w104_third_owner';
  const workspaceId = 'w_w104_third';
  const projectId = 'p_w104_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w104-third', 'W104 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W104 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W104 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W104 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W104 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  const admin = createAdminAccount(runtime);
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  await linkIdentity(runtime, { subject: ADMIN_USER.sub, ownerUserId: admin.userId });
  // Demote the linked admin from temporary org_owner to org_admin everywhere
  // w58 reads roles from (legacy row, org_members, normalized membership role).
  const adminMembership = runtime.db.prepare(`SELECT m.id FROM shall_account_memberships m
    JOIN shall_accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.organization_id = ?`)
    .get(admin.userId, admin.orgId);
  assert.ok(adminMembership, 'admin membership was normalized by the link');
  runtime.db.prepare('UPDATE users SET role = ? WHERE id = ?').run('org_admin', admin.userId);
  runtime.db.prepare('UPDATE org_members SET org_role = ? WHERE org_id = ? AND user_id = ?')
    .run('org_admin', admin.orgId, admin.userId);
  runtime.db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(adminMembership.id);
  runtime.db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
    .run(adminMembership.id, 'org_admin', new Date().toISOString());
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId });

  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const adminSession = await signIn(runtime.app, { params: { test_user: '2' } });
  const thirdSession = await signIn(runtime.app, { params: { test_user: '3' } });

  const me = async (session) => (await getWithCookie(runtime.app, '/api/v1/auth/me', session.cookie)).json();
  const [ownerMe, otherMe, adminMe, thirdMe] = await Promise.all(
    [owner, other, adminSession, thirdSession].map(me));

  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  assert.notEqual(ownerMe.principal.accountId, adminMe.principal.accountId);
  assert.notEqual(ownerMe.principal.tenantId, thirdMe.principal.tenantId);

  return {
    second, admin, third,
    owner, other, adminSession, thirdSession,
    ownerAccountId: ownerMe.principal.accountId,
    secondAccountId: otherMe.principal.accountId,
    adminAccountId: adminMe.principal.accountId,
    thirdAccountId: thirdMe.principal.accountId,
  };
}

function seedOwnerProject(runtime) {
  const projectId = 'p_w104_owner';
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, runtime.bootstrap.workspaceId, 'W104 Owner Project', 'greenfield', 'active');
  return projectId;
}

async function assertAuthzDenied(res, label) {
  const body = await res.json().catch(() => ({}));
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${JSON.stringify(body)}`);
  assert.match(String(body.code ?? ''), /^authz\//, `${label}: expected an authz code, got ${JSON.stringify(body)}`);
  return body;
}

async function uploadAttachment(runtime, cookie, projectId, text, name = 'note.txt') {
  const form = new FormData();
  form.append('file', new Blob([text], { type: 'text/plain' }), name);
  form.append('projectId', projectId);
  return runtime.app.request('http://localhost/api/v1/attachments', {
    method: 'POST', headers: { cookie }, body: form,
  });
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

// ---------------------------------------------------------------------------
// 1. Conversations list + q search are w58-filtered (archived/deleted hidden).
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: conversations list/search only returns accessible, non-archived conversations', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;
      const insertConversation = db.prepare(`INSERT INTO conversations (id, project_id, title, archived, deleted_at)
        VALUES (?,?,?,?,?)`);
      insertConversation.run('c_w104_owner_active', ownerProject, 'Owner active chat', 0, null);
      insertConversation.run('c_w104_owner_archived', ownerProject, 'Owner archived needletoken', 1, null);
      insertConversation.run('c_w104_owner_deleted', ownerProject, 'Owner deleted chat', 0, '2026-01-01T00:00:00.000Z');
      insertConversation.run('c_w104_second_active', secondProject, 'Second active chat', 0, null);
      insertConversation.run('c_w104_second_archived', secondProject, 'Second archived needletoken', 1, null);
      insertConversation.run('c_w104_second_deleted', secondProject, 'Second deleted chat', 0, '2026-01-01T00:00:00.000Z');
      db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, conversation_id) VALUES (?,?,?,?)')
        .run('pr_w104_second_conv', secondProject, 'prompt body with needletoken inside', 'c_w104_second_active');

      const own = await getWithCookie(runtime.app, `/api/v1/conversations?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(own.status, 200);
      const ownBody = await own.json();
      assert.deepEqual(ownBody.conversations.map((c) => c.id), ['c_w104_second_active'],
        'only the accessible, non-archived conversation is listed');

      const archived = await getWithCookie(runtime.app,
        `/api/v1/conversations?projectId=${secondProject}&includeArchived=1&includeDeleted=1`, accounts.other.cookie);
      assert.equal(archived.status, 200);
      assert.deepEqual((await archived.json()).conversations.map((c) => c.id), ['c_w104_second_active'],
        'archived/deleted conversations stay hidden even with the legacy include flags');

      const search = await getWithCookie(runtime.app,
        `/api/v1/conversations?projectId=${secondProject}&q=needletoken`, accounts.other.cookie);
      assert.equal(search.status, 200);
      assert.deepEqual((await search.json()).conversations.map((c) => c.id), ['c_w104_second_active'],
        'q search matches the accessible conversation through its prompt text; archived matches are excluded');

      // A cross-owner projectId is not an authorization input.
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/conversations?projectId=${ownerProject}&q=needletoken`, accounts.other.cookie),
      'B GET conversations?projectId=owner');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/conversations/c_w104_owner_active/messages?projectId=${ownerProject}`, accounts.other.cookie),
      'B GET owner conversation messages');

      // The owner session is w58-filtered too in auth mode: its archived chat
      // is not returned from the list. The legacy (session-free) path is not
      // exercised here by design.
      const ownerList = await getWithCookie(runtime.app,
        `/api/v1/conversations?projectId=${ownerProject}&includeArchived=1`, accounts.owner.cookie);
      assert.equal(ownerList.status, 200);
      assert.deepEqual((await ownerList.json()).conversations.map((c) => c.id), ['c_w104_owner_active']);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/conversations?projectId=${secondProject}`, accounts.owner.cookie),
      'owner GET B project conversations');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Artifacts and attachment files: w58 parent checks, list filter before
//    the service's LIMIT 500, explicit download = export action.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: artifacts and attachment files are parent-authorized and list-filtered before LIMIT', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const ownerRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/artifacts', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, title: 'W104 Owner artifact', content: 'owner secret document' },
      });
      assert.equal(ownerRes.status, 201, await ownerRes.clone().text());
      const ownerArtifact = await ownerRes.json();
      assert.equal(ownerArtifact.createdBy, runtime.bootstrap.owner.id, 'createdBy is the verified session user');

      const secondRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/artifacts', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, title: 'W104 Second artifact', content: 'second secret document' },
      });
      assert.equal(secondRes.status, 201, await secondRes.clone().text());
      const secondArtifact = await secondRes.json();

      const countArtifacts = () => db.prepare('SELECT COUNT(*) AS n FROM artifacts').get().n;
      const beforeCreate = countArtifacts();
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/artifacts', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, title: 'Injected artifact', content: 'x' },
      }), 'B POST artifact into A project');
      assert.equal(countArtifacts(), beforeCreate, 'denied artifact create inserted no row');

      const unscoped = await requestWithCookie(runtime.app, 'POST', '/api/v1/artifacts', {
        cookie: accounts.other.cookie, body: { title: 'No parent artifact', content: 'x' },
      });
      assert.equal(unscoped.status, 403);
      assert.equal((await unscoped.json()).code, 'authz/unscoped-resource');

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/artifacts?projectId=${ownerProject}`, accounts.other.cookie), 'B GET artifacts of A project');

      const secondList = await getWithCookie(runtime.app, '/api/v1/artifacts', accounts.other.cookie);
      assert.equal(secondList.status, 200);
      const secondIds = (await secondList.json()).artifacts.map((a) => a.id);
      assert.ok(secondIds.includes(secondArtifact.id), 'B sees its own artifact');
      assert.equal(secondIds.includes(ownerArtifact.id), false, 'B does not see A artifact in an unfiltered list');

      const ownerList = await getWithCookie(runtime.app, '/api/v1/artifacts', accounts.owner.cookie);
      assert.equal(ownerList.status, 200);
      const ownerIds = (await ownerList.json()).artifacts.map((a) => a.id);
      assert.ok(ownerIds.includes(ownerArtifact.id));
      assert.equal(ownerIds.includes(secondArtifact.id), false);

      // Every by-id artifact route is denied to B; owner read/download work.
      for (const [method, path, body] of [
        ['GET', `/api/v1/artifacts/${ownerArtifact.id}`, undefined],
        ['GET', `/api/v1/artifacts/${ownerArtifact.id}/versions`, undefined],
        ['POST', `/api/v1/artifacts/${ownerArtifact.id}/versions`, { content: 'stolen version' }],
        ['POST', `/api/v1/artifacts/${ownerArtifact.id}/restore`, { version: 1 }],
        ['DELETE', `/api/v1/artifacts/${ownerArtifact.id}`, undefined],
        ['GET', `/api/v1/artifacts/${ownerArtifact.id}/download`, undefined],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, method, path, {
          cookie: accounts.other.cookie, body,
        }), `B ${method} ${path}`);
      }
      assert.equal(db.prepare('SELECT id FROM artifacts WHERE id = ?').get(ownerArtifact.id).id, ownerArtifact.id,
        'denied artifact DELETE left A row intact');
      assert.equal((await getWithCookie(runtime.app, `/api/v1/artifacts/${ownerArtifact.id}`, accounts.owner.cookie)).status, 200);
      const ownerDownload = await getWithCookie(runtime.app, `/api/v1/artifacts/${ownerArtifact.id}/download`, accounts.owner.cookie);
      assert.equal(ownerDownload.status, 200, 'owner (org_owner has export) can download');
      assert.match(await ownerDownload.text(), /owner secret document/);

      // Filter-before-LIMIT: 501 newer A artifacts must not push B's older
      // artifact out of the service's 500-row window.
      const insertArtifact = db.prepare(`INSERT INTO artifacts (id, project_id, title, kind, created_at, updated_at)
        VALUES (?,?,?,?,?,?)`);
      db.exec('BEGIN');
      try {
        for (let i = 0; i < 501; i += 1) {
          insertArtifact.run(`art_w104_owner_bulk_${i}`, ownerProject, `Owner bulk ${i}`, 'document',
            '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      const afterBulk = await getWithCookie(runtime.app, '/api/v1/artifacts', accounts.other.cookie);
      assert.equal(afterBulk.status, 200);
      const afterBulkIds = (await afterBulk.json()).artifacts.map((a) => a.id);
      assert.ok(afterBulkIds.includes(secondArtifact.id), 'w58 filter is applied before the 500-row LIMIT');
      assert.equal(afterBulkIds.includes(ownerArtifact.id), false);

      // ---- attachment files (multipart projectId -> project write) -----------
      const beforeAttach = db.prepare('SELECT COUNT(*) AS n FROM attachments').get().n;
      await assertAuthzDenied(await uploadAttachment(runtime, accounts.other.cookie, ownerProject, 'stolen bytes'),
        'B POST attachment into A project');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM attachments').get().n, beforeAttach,
        'denied attachment upload inserted no row');

      const ownerUpload = await uploadAttachment(runtime, accounts.owner.cookie, ownerProject, 'owner attachment bytes');
      assert.equal(ownerUpload.status, 201, await ownerUpload.clone().text());
      const ownerAttachment = await ownerUpload.json();
      const secondUpload = await uploadAttachment(runtime, accounts.other.cookie, secondProject, 'second attachment bytes');
      assert.equal(secondUpload.status, 201, await secondUpload.clone().text());
      const secondAttachment = await secondUpload.json();

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/attachments/${ownerAttachment.id}/file?projectId=${ownerProject}`, accounts.other.cookie),
      'B GET A attachment file');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/attachments/${ownerAttachment.id}/file?projectId=${secondProject}`, accounts.other.cookie),
      'B GET A attachment with its own projectId as a spoof');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/attachments/${secondAttachment.id}/file?projectId=${secondProject}`, accounts.owner.cookie),
      'owner GET B attachment file');
      const ownerFile = await getWithCookie(runtime.app,
        `/api/v1/attachments/${ownerAttachment.id}/file?projectId=${ownerProject}`, accounts.owner.cookie);
      assert.equal(ownerFile.status, 200);
      assert.equal(await ownerFile.text(), 'owner attachment bytes');
      const secondFile = await getWithCookie(runtime.app,
        `/api/v1/attachments/${secondAttachment.id}/file?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(secondFile.status, 200);
      assert.equal(await secondFile.text(), 'second attachment bytes');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Game projects (+ asset/build children): project/game parent checks,
//    game list filtered before the service's global top-200 window.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: game projects and asset/build children authorize their project/game parent', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const ownerGameRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/games', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, name: 'W104 Owner Game', concept: 'Owner game concept', platforms: ['android'], engine: 'auto' },
      });
      assert.equal(ownerGameRes.status, 201, await ownerGameRes.clone().text());
      const ownerGame = await ownerGameRes.json();

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/games', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, name: 'Injected game', concept: 'x', platforms: ['android'] },
      }), 'B POST game into A project');

      const secondGameRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/games', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, name: 'W104 Second Game', concept: 'Second game concept', platforms: ['android'], engine: 'auto' },
      });
      assert.equal(secondGameRes.status, 201, await secondGameRes.clone().text());
      const secondGame = await secondGameRes.json();

      const secondList = await getWithCookie(runtime.app, '/api/v1/game-studio/games', accounts.other.cookie);
      assert.equal(secondList.status, 200);
      const secondIds = (await secondList.json()).games.map((g) => g.id);
      assert.ok(secondIds.includes(secondGame.id), 'B sees its own game');
      assert.equal(secondIds.includes(ownerGame.id), false);

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/game-studio/games?projectId=${ownerProject}`, accounts.other.cookie),
      'B GET games?projectId=A');

      for (const [method, path, body] of [
        ['GET', `/api/v1/game-studio/games/${ownerGame.id}`, undefined],
        ['GET', `/api/v1/game-studio/games/${ownerGame.id}/budget`, undefined],
        ['GET', `/api/v1/game-studio/games/${ownerGame.id}/cost-events`, undefined],
        ['POST', `/api/v1/game-studio/games/${ownerGame.id}/gdd`, undefined],
        ['POST', `/api/v1/game-studio/games/${ownerGame.id}/budget`, { monthlyLimitCents: 100 }],
        ['POST', `/api/v1/game-studio/games/${ownerGame.id}/cost-checks`, { amountCents: 50 }],
        ['POST', `/api/v1/game-studio/games/${ownerGame.id}/godot-export`, undefined],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, method, path, {
          cookie: accounts.other.cookie, body,
        }), `B ${method} ${path}`);
      }

      const ownerGameRead = await getWithCookie(runtime.app, `/api/v1/game-studio/games/${ownerGame.id}`, accounts.owner.cookie);
      assert.equal(ownerGameRead.status, 200);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/game-studio/games/${ownerGame.id}/budget`, accounts.owner.cookie)).status, 200);
      const setBudget = await requestWithCookie(runtime.app, 'POST', `/api/v1/game-studio/games/${ownerGame.id}/budget`, {
        cookie: accounts.owner.cookie, body: { monthlyLimitCents: 1234 },
      });
      assert.equal(setBudget.status, 200, await setBudget.clone().text());
      assert.equal((await setBudget.json()).monthlyLimitCents, 1234);

      // Asset/build children resolve their game_id and reuse the game check.
      const at = new Date().toISOString();
      db.prepare(`INSERT INTO game_creative_assets
        (id, game_id, kind, name, version, status, spec_json, svg_text, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run('ast_w104_owner', ownerGame.id, 'character', 'W104 Hero', 1, 'draft', '{}', '<svg></svg>', at, at);
      db.prepare(`INSERT INTO game_build_jobs (id, game_id, target, status, created_at, updated_at)
        VALUES (?,?,?,?,?,?)`)
        .run('gb_w104_owner', ownerGame.id, 'web_reference', 'queued', at, at);

      for (const [method, path, body] of [
        ['GET', '/api/v1/game-studio/assets/ast_w104_owner', undefined],
        ['POST', '/api/v1/game-studio/assets/ast_w104_owner/check', undefined],
        ['POST', '/api/v1/game-studio/assets/ast_w104_owner/approve', undefined],
        ['GET', '/api/v1/game-studio/builds/gb_w104_owner', undefined],
        ['POST', '/api/v1/game-studio/builds/gb_w104_owner/run', undefined],
        ['GET', `/godot-web/${ownerGame.id}/index.html`, undefined],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, method, path, {
          cookie: accounts.other.cookie, body,
        }), `B ${method} ${path}`);
      }
      assert.equal((await getWithCookie(runtime.app, '/api/v1/game-studio/assets/ast_w104_owner', accounts.owner.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/game-studio/builds/gb_w104_owner', accounts.owner.cookie)).status, 200);
      const ownerGodot = await getWithCookie(runtime.app, `/godot-web/${ownerGame.id}/index.html`, accounts.owner.cookie);
      assert.equal(ownerGodot.status, 404, 'owner passes the gate; the route then reports no Godot export');
      assert.notEqual((await ownerGodot.json()).code, 'authz/route-not-wired');

      // The game list has a global top-200 SQL window; an accessible older game
      // must still be in B's list after 201 newer A games are inserted.
      const insertGame = db.prepare(`INSERT INTO game_projects
        (id, project_id, name, concept, created_at, updated_at) VALUES (?,?,?,?,?,?)`);
      db.exec('BEGIN');
      try {
        for (let i = 0; i < 201; i += 1) {
          insertGame.run(`gp_w104_owner_bulk_${i}`, ownerProject, `Owner Game ${i}`, `concept ${i}`,
            '2099-01-01T00:00:00.000Z', '2099-01-01T00:00:00.000Z');
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      const afterBulk = await getWithCookie(runtime.app, '/api/v1/game-studio/games', accounts.other.cookie);
      assert.equal(afterBulk.status, 200);
      const afterBulkIds = (await afterBulk.json()).games.map((g) => g.id);
      assert.ok(afterBulkIds.includes(secondGame.id), 'w58 filter is applied before the top-200 game window');
      assert.equal(afterBulkIds.includes(ownerGame.id), false);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Approvals: list filtered by readable target, create authorizes the body
//    target, decide requires approve (a read-only share does not grant it).
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: approvals filter by target access and decide requires the approve action', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const ownerApprovalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/approvals', {
        cookie: accounts.owner.cookie,
        body: { kind: 'w104-test', scope: 'project', scopeId: ownerProject, payload: { action: 'owner-only' } },
      });
      assert.equal(ownerApprovalRes.status, 201, await ownerApprovalRes.clone().text());
      const ownerApproval = await ownerApprovalRes.json();

      const secondApprovalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/approvals', {
        cookie: accounts.other.cookie,
        body: { kind: 'w104-test', scope: 'project', scopeId: secondProject, payload: { action: 'second' } },
      });
      assert.equal(secondApprovalRes.status, 201, await secondApprovalRes.clone().text());
      const secondApproval = await secondApprovalRes.json();

      const countBefore = db.prepare('SELECT COUNT(*) AS n FROM approvals').get().n;
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/approvals', {
        cookie: accounts.other.cookie,
        body: { kind: 'w104-test', scope: 'project', scopeId: ownerProject, payload: { action: 'injected' } },
      }), 'B POST approval on A project');
      for (const scope of ['organization', 'org', 'tenant']) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/approvals', {
          cookie: accounts.other.cookie,
          body: { kind: 'w104-test', scope, scopeId: scope === 'tenant' ? 't_not_B' : 'o_not_B', payload: {} },
        }), `B POST approval on foreign ${scope}`);
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM approvals').get().n, countBefore,
        'denied approval creates inserted no row');

      const secondList = await getWithCookie(runtime.app, '/api/v1/approvals', accounts.other.cookie);
      assert.equal(secondList.status, 200);
      const secondIds = (await secondList.json()).approvals.map((a) => a.id);
      assert.ok(secondIds.includes(secondApproval.id), 'B sees an approval on its own project');
      assert.equal(secondIds.includes(ownerApproval.id), false, 'B does not see an approval on A project');

      const ownerList = await getWithCookie(runtime.app, '/api/v1/approvals', accounts.owner.cookie);
      assert.equal(ownerList.status, 200);
      const ownerIds = (await ownerList.json()).approvals.map((a) => a.id);
      assert.ok(ownerIds.includes(ownerApproval.id));
      assert.equal(ownerIds.includes(secondApproval.id), false);

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/approvals/${ownerApproval.id}/decide`, {
        cookie: accounts.other.cookie, body: { decision: 'approved', payload: { action: 'owner-only' } },
      }), 'B decide A approval');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(ownerApproval.id).status, 'pending');

      const ownDecision = await requestWithCookie(runtime.app, 'POST', `/api/v1/approvals/${secondApproval.id}/decide`, {
        cookie: accounts.other.cookie,
        body: { decision: 'approved', payload: { action: 'second' } },
      });
      assert.equal(ownDecision.status, 200, await ownDecision.clone().text());
      assert.equal(db.prepare('SELECT decided_by FROM approvals WHERE id = ?').get(secondApproval.id).decided_by, accounts.second.userId);

      // A read-only project share makes the target (and its approval) readable
      // to B, but never grants the separate approve action.
      const shareRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie,
        body: { accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'] },
      });
      assert.equal(shareRes.status, 201, await shareRes.clone().text());
      const sharedList = await getWithCookie(runtime.app, '/api/v1/approvals', accounts.other.cookie);
      assert.ok((await sharedList.json()).approvals.some((a) => a.id === ownerApproval.id),
        'approval visibility follows the shared target read');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/approvals/${ownerApproval.id}/decide`, {
        cookie: accounts.other.cookie, body: { decision: 'approved', payload: { action: 'owner-only' } },
      }), 'B decide shared-target approval with read-only share');
      assert.equal(db.prepare('SELECT status FROM approvals WHERE id = ?').get(ownerApproval.id).status, 'pending');

      const ownerDecision = await requestWithCookie(runtime.app, 'POST', `/api/v1/approvals/${ownerApproval.id}/decide`, {
        cookie: accounts.owner.cookie, body: { decision: 'approved', payload: { action: 'owner-only' } },
      });
      assert.equal(ownerDecision.status, 200);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Backlog/queue views: backlog scope authz, prompt ids filtered inside SQL
//    before LIMIT, counts recomputed over accessible prompts, read-only flow views.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: backlog and flow views are scope-filtered; counts and LIMIT only see accessible prompts', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const ownerBacklogRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/backlogs', {
        cookie: accounts.owner.cookie,
        body: { name: 'W104 Owner backlog', scopeType: 'project', scopeId: ownerProject },
      });
      assert.equal(ownerBacklogRes.status, 201, await ownerBacklogRes.clone().text());
      const ownerBacklog = await ownerBacklogRes.json();

      const secondBacklogRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/backlogs', {
        cookie: accounts.other.cookie,
        body: { name: 'W104 Second backlog', scopeType: 'project', scopeId: secondProject },
      });
      assert.equal(secondBacklogRes.status, 201, await secondBacklogRes.clone().text());
      const secondBacklog = await secondBacklogRes.json();

      const countBefore = db.prepare('SELECT COUNT(*) AS n FROM backlogs').get().n;
      for (const body of [
        { name: 'Injected owner backlog', scopeType: 'project', scopeId: ownerProject },
        { name: 'Injected unscoped backlog', scopeType: 'workspace' },
        { name: 'Injected owner scope backlog', scopeType: 'owner', scopeId: accounts.second.userId },
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/backlogs', {
          cookie: accounts.other.cookie, body,
        }), `B POST backlog ${body.name}`);
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM backlogs').get().n, countBefore,
        'denied backlog creates inserted no row');

      const insertPrompt = db.prepare(`INSERT INTO prompt_runs
        (id, project_id, prompt_text, backlog_id, position, status) VALUES (?,?,?,?,?,?)`);
      insertPrompt.run('pr_w104_owner_backlog', ownerProject, 'Owner backlog prompt secret', ownerBacklog.id, 0, 'queued');
      insertPrompt.run('pr_w104_owner_crosslink', ownerProject, 'Owner prompt crosslinked into B backlog', secondBacklog.id, 0, 'queued');
      insertPrompt.run('pr_w104_second_backlog', secondProject, 'Second backlog prompt', secondBacklog.id, 10, 'waiting');

      const secondList = await getWithCookie(runtime.app, '/api/v1/backlogs', accounts.other.cookie);
      assert.equal(secondList.status, 200);
      const secondBacklogs = (await secondList.json()).backlogs;
      assert.deepEqual(secondBacklogs.map((b) => b.id), [secondBacklog.id],
        'B sees only its own scoped backlog');
      assert.equal(secondBacklogs[0].total, 1, 'count excludes the crosslinked owner prompt');
      assert.deepEqual(secondBacklogs[0].counts, { waiting: 1 });

      const ownItems = await getWithCookie(runtime.app,
        `/api/v1/backlog/items?backlogId=${secondBacklog.id}`, accounts.other.cookie);
      assert.equal(ownItems.status, 200);
      const ownItemsBody = await ownItems.json();
      assert.deepEqual(ownItemsBody.items.map((i) => i.id), ['pr_w104_second_backlog'],
        'backlog items exclude inaccessible prompts even when their backlog_id matches');
      assert.equal(ownItemsBody.total, 1);
      assert.deepEqual(ownItemsBody.backlogs.map((b) => b.id), [secondBacklog.id],
        'the backlogs array is filtered too');

      // LIMIT 1 + a lower-position owner prompt: the w58 predicate must run
      // inside SQL before LIMIT, so B still gets its own (position 10) item.
      const limited = await getWithCookie(runtime.app, '/api/v1/backlog/items?limit=1', accounts.other.cookie);
      assert.equal(limited.status, 200);
      assert.deepEqual((await limited.json()).items.map((i) => i.id), ['pr_w104_second_backlog'],
        'accessible ids filter before the backlog LIMIT');

      const qSearch = await getWithCookie(runtime.app,
        `/api/v1/backlog/items?q=crosslinked`, accounts.other.cookie);
      assert.equal(qSearch.status, 200);
      assert.deepEqual((await qSearch.json()).items, [], 'q search never sees an inaccessible prompt');

      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/backlogs/${ownerBacklog.id}`, accounts.other.cookie),
        'B GET A backlog');
      for (const [method, path, body] of [
        ['PATCH', `/api/v1/backlogs/${ownerBacklog.id}`, { name: 'stolen backlog' }],
        ['POST', `/api/v1/backlogs/${ownerBacklog.id}/archive`, undefined],
        ['POST', `/api/v1/backlogs/${ownerBacklog.id}/restore`, undefined],
        ['DELETE', `/api/v1/backlogs/${ownerBacklog.id}`, undefined],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, method, path, {
          cookie: accounts.other.cookie, body,
        }), `B ${method} ${path}`);
      }
      assert.equal(db.prepare('SELECT name FROM backlogs WHERE id = ?').get(ownerBacklog.id).name, 'W104 Owner backlog');

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/backlogs/reorder', {
        cookie: accounts.other.cookie, body: { ids: [ownerBacklog.id] },
      }), 'B reorder with A backlog id');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', '/api/v1/prompts/pr_w104_second_backlog/backlog', {
        cookie: accounts.other.cookie, body: { backlogId: ownerBacklog.id },
      }), 'B move own prompt into A backlog');
      assert.equal(db.prepare('SELECT backlog_id FROM prompt_runs WHERE id = ?').get('pr_w104_second_backlog').backlog_id,
        secondBacklog.id);

      const ownPatch = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/backlogs/${secondBacklog.id}`, {
        cookie: accounts.other.cookie, body: { name: 'W104 Second backlog renamed' },
      });
      assert.equal(ownPatch.status, 200, await ownPatch.clone().text());
      const patched = await ownPatch.json();
      assert.equal(patched.total, 1, 'mutation responses also carry recomputed accessible counts');

      const ownReorder = await requestWithCookie(runtime.app, 'POST', '/api/v1/backlogs/reorder', {
        cookie: accounts.other.cookie, body: { ids: [secondBacklog.id] },
      });
      assert.equal(ownReorder.status, 200, await ownReorder.clone().text());

      // Read-only work-item/flow views: explicit projectId, w58 project read.
      db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run('wi_w104_owner', ownerProject, 'task', 'Owner work item', 'Owner work item description', '[]', 'medium', 'backlog', 'internal');
      db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run('wi_w104_second', secondProject, 'task', 'Second work item', 'Second work item description', '[]', 'medium', 'backlog', 'internal');

      const ownBoard = await getWithCookie(runtime.app, `/api/v1/flow/board?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(ownBoard.status, 200);
      const ownBoardBody = await ownBoard.json();
      assert.ok(ownBoardBody.board);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/flow/board?projectId=${ownerProject}`, accounts.other.cookie), 'B GET flow board of A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/flow/waiting?projectId=${ownerProject}`, accounts.other.cookie), 'B GET flow waiting of A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/flow/${'wi_w104_owner'}/history?projectId=${ownerProject}`, accounts.other.cookie),
      'B GET flow history of A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/flow/${'wi_w104_second'}/history?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/flow/board?projectId=${ownerProject}`, accounts.owner.cookie)).status, 200);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Search endpoints: knowledge/search and context-graph/search require
//    project read and return only the explicit project's rows.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: knowledge and context-graph search require project read', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const insertKnowledge = db.prepare(`INSERT INTO knowledge_records
        (id, project_id, category, content, source_uri, content_hash, classification, approval_status, verification_status)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      const ownerContent = 'Owner knowledge search needle secret';
      const secondContent = 'Second knowledge search needle';
      insertKnowledge.run('kr_w104_owner', ownerProject, 'architecture', ownerContent, 'test://owner', sha256(ownerContent),
        'internal', 'imported', 'unverified');
      insertKnowledge.run('kr_w104_second', secondProject, 'architecture', secondContent, 'test://second', sha256(secondContent),
        'internal', 'imported', 'unverified');

      const ownKnowledge = await getWithCookie(runtime.app,
        `/api/v1/knowledge/search?projectId=${secondProject}&q=needle`, accounts.other.cookie);
      assert.equal(ownKnowledge.status, 200, await ownKnowledge.clone().text());
      const ownKnowledgeBody = await ownKnowledge.json();
      const ownKnowledgeIds = ownKnowledgeBody.records.map((r) => r.id);
      assert.ok(ownKnowledgeIds.includes('kr_w104_second'));
      assert.equal(ownKnowledgeIds.includes('kr_w104_owner'), false);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge/search?projectId=${ownerProject}&q=needle`, accounts.other.cookie),
      'B knowledge/search A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge/search?projectId=${ownerProject}&q=needle`, accounts.thirdSession.cookie),
      'D cross-tenant knowledge/search');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/search?projectId=${ownerProject}&q=needle`, accounts.owner.cookie)).status, 200);

      const insertNode = db.prepare(`INSERT INTO context_nodes
        (id, project_id, node_type, source_id, label, summary, source_ref, metadata_json, observed, stale)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      insertNode.run('cn_w104_owner', ownerProject, 'work_item', 'wi_owner', 'Owner context needle node',
        'owner needle summary', 'test://owner', '{}', 1, 0);
      insertNode.run('cn_w104_second', secondProject, 'work_item', 'wi_second', 'Second context needle node',
        'second needle summary', 'test://second', '{}', 1, 0);

      const ownGraph = await getWithCookie(runtime.app,
        `/api/v1/context-graph/search?projectId=${secondProject}&q=needle`, accounts.other.cookie);
      assert.equal(ownGraph.status, 200, await ownGraph.clone().text());
      const ownGraphBody = await ownGraph.json();
      const ownNodeIds = ownGraphBody.nodes.map((n) => n.id);
      assert.ok(ownNodeIds.includes('cn_w104_second'));
      assert.equal(ownNodeIds.includes('cn_w104_owner'), false);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-graph/search?projectId=${ownerProject}&q=needle`, accounts.other.cookie),
      'B context-graph/search A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/context-graph/search?projectId=${ownerProject}&q=needle`, accounts.owner.cookie)).status, 200);

      // projectId is still required by the existing handlers.
      assert.equal((await getWithCookie(runtime.app, '/api/v1/context-graph/search?q=needle', accounts.other.cookie)).status, 404);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/knowledge/search?q=needle', accounts.other.cookie)).status, 400);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 7. Costs (w58 `cost`: org_owner only) and named exports (`export` action
//    on the real owning project / artifact / game). org_admin gets no cost.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: game cost routes are org_owner-only and export routes require the export action', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const gameRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/games', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, name: 'W104 Cost Game', concept: 'Cost owner check', platforms: ['android'], engine: 'auto' },
      });
      assert.equal(gameRes.status, 201, await gameRes.clone().text());
      const game = await gameRes.json();

      // C is org_admin in the OWNER's organization: read is allowed by w58's
      // ordinary membership rule, cost is NOT (only org_owner has cost).
      assert.equal((await getWithCookie(runtime.app, `/api/v1/game-studio/games/${game.id}`, accounts.adminSession.cookie)).status, 200);
      for (const [method, path, body] of [
        ['GET', `/api/v1/game-studio/games/${game.id}/budget`, undefined],
        ['GET', `/api/v1/game-studio/games/${game.id}/cost-events`, undefined],
        ['POST', `/api/v1/game-studio/games/${game.id}/budget`, { monthlyLimitCents: 999 }],
        ['POST', `/api/v1/game-studio/games/${game.id}/cost-checks`, { amountCents: 10 }],
      ]) {
        const denied = await requestWithCookie(runtime.app, method, path, {
          cookie: accounts.adminSession.cookie, body,
        });
        assert.equal(denied.status, 403, `C org_admin ${method} ${path}: ${await denied.clone().text()}`);
        assert.equal((await denied.json()).code, 'authz/forbidden');
      }
      // D is a different tenant: indistinguishable from a missing id.
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/game-studio/games/${game.id}/budget`, accounts.thirdSession.cookie),
      'D cross-tenant game budget');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/game-studio/games/${game.id}/budget`, accounts.other.cookie),
      'B other-org game budget');

      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/game-studio/games/${game.id}/budget`, accounts.owner.cookie)).status, 200);
      const ownerBudgetRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/game-studio/games/${game.id}/budget`, {
        cookie: accounts.owner.cookie, body: { monthlyLimitCents: 777 },
      });
      assert.equal(ownerBudgetRes.status, 200, await ownerBudgetRes.clone().text());
      assert.equal((await ownerBudgetRes.json()).monthlyLimitCents, 777);
      const ownerCostEvents = await getWithCookie(runtime.app,
        `/api/v1/game-studio/games/${game.id}/cost-events`, accounts.owner.cookie);
      assert.equal(ownerCostEvents.status, 200);
      const ownerCostCheck = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/game-studio/games/${game.id}/cost-checks`, {
          cookie: accounts.owner.cookie, body: { amountCents: 10 },
        });
      assert.equal(ownerCostCheck.status, 200, await ownerCostCheck.clone().text());

      // ---- knowledge export (project context export action) -----------------
      for (const [id, projectId, content] of [
        ['kr_w104_exp_owner', ownerProject, 'owner exportable knowledge'],
        ['kr_w104_exp_second', secondProject, 'second exportable knowledge'],
      ]) {
        db.prepare(`INSERT INTO knowledge_records
          (id, project_id, category, content, source_uri, content_hash, classification, approval_status, verification_status)
          VALUES (?,?,?,?,?,?,?,?,?)`)
          .run(id, projectId, 'architecture', content, 'test://export', sha256(content), 'internal', 'imported', 'unverified');
      }
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/export?projectId=${ownerProject}`, accounts.owner.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/export?projectId=${ownerProject}`, accounts.adminSession.cookie)).status, 200,
      'org_admin has the w58 export action in its own org');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge/export?projectId=${ownerProject}`, accounts.other.cookie),
      'B knowledge export A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge/export?projectId=${ownerProject}`, accounts.thirdSession.cookie),
      'D cross-tenant knowledge export');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/export?projectId=${secondProject}`, accounts.other.cookie)).status, 200);

      // ---- handoff export (explicit projectId + row ownership) ---------------
      db.prepare(`INSERT INTO agent_handoffs (id, project_id, agent_key, task_package_json, created_at, updated_at)
        VALUES (?,?,?,?,?,?)`)
        .run('ah_w104_owner', ownerProject, 'codex', JSON.stringify({ objective: 'Owner handoff export' }),
          '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/handoffs/ah_w104_owner/export?projectId=${ownerProject}`, accounts.owner.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/handoffs/ah_w104_owner/export?projectId=${ownerProject}`, accounts.other.cookie),
      'B handoff export with A projectId');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/handoffs/ah_w104_owner/export?projectId=${secondProject}`, accounts.other.cookie)).status, 404,
      'an authorized B projectId cannot fetch A handoff row (handler row check)');

      // ---- smart spec export (lookup owning project -> export action) -------
      db.prepare(`INSERT INTO specifications (id, project_id, title, idea, created_by)
        VALUES (?,?,?,?,?)`)
        .run('spec_w104_owner', ownerProject, 'W104 Owner spec', 'Owner spec idea', accounts.ownerAccountId);
      assert.equal((await getWithCookie(runtime.app,
        '/api/v1/specs/spec_w104_owner/export', accounts.owner.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/specs/spec_w104_owner/export', accounts.other.cookie),
      'B spec export of A project');

      // ---- explicitly owner-only cost surfaces stay fail-closed -------------
      const costDenied = await getWithCookie(runtime.app, '/api/v1/cost', accounts.other.cookie);
      assert.equal(costDenied.status, 403, '/api/v1/cost should stay owner-only');
      assert.equal((await costDenied.json()).code, 'authz/route-not-wired');
      // Unscoped outcome-economics lists are now scoped to the caller's own
      // created_by attribution (SQL before LIMIT) instead of owner-only.
      for (const [path, key] of [
        ['/api/v1/outcome-economics/outcomes', 'outcomes'],
        ['/api/v1/outcome-economics/usage', 'usage'],
      ]) {
        const ownList = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(ownList.status, 200, `${path} should be own-scoped: ${await ownList.clone().text()}`);
        assert.deepEqual((await ownList.json())[key], []);
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 8. Devices: user-owned only. The list is the session user's own rows (never
//    the tenant/org), pairing binds to the session user, and per-device
//    actions require w58 device write. org_admin sees no other user's device.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: devices are user-owned only and org_admin gets no cross-user listing', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;

      const pairOwner = await requestWithCookie(runtime.app, 'POST', '/api/v1/devices/pairing', {
        cookie: accounts.owner.cookie, body: { label: 'owner laptop', permissionProfile: 'owner' },
      });
      assert.equal(pairOwner.status, 201, await pairOwner.clone().text());
      const ownerPair = await pairOwner.json();
      const ownerEnroll = await requestWithCookie(runtime.app, 'POST', '/api/v1/devices/enroll', {
        cookie: accounts.owner.cookie,
        body: { code: ownerPair.code, name: 'Owner Laptop', os: 'macOS', arch: 'arm64', agentVersion: '1.0.0' },
      });
      assert.equal(ownerEnroll.status, 201, await ownerEnroll.clone().text());
      const ownerDevice = await ownerEnroll.json();
      assert.equal(db.prepare('SELECT user_id FROM devices WHERE id = ?').get(ownerDevice.deviceId).user_id,
        runtime.bootstrap.owner.id);
      assert.equal(db.prepare('SELECT user_id FROM pairing_tokens WHERE id = ?').get(ownerPair.pairingId).user_id,
        runtime.bootstrap.owner.id);

      const pairSecond = await requestWithCookie(runtime.app, 'POST', '/api/v1/devices/pairing', {
        cookie: accounts.other.cookie, body: { label: 'second laptop', permissionProfile: 'operator' },
      });
      assert.equal(pairSecond.status, 201, await pairSecond.clone().text());
      const secondPair = await pairSecond.json();
      assert.equal(db.prepare('SELECT user_id FROM pairing_tokens WHERE id = ?').get(secondPair.pairingId).user_id,
        accounts.second.userId, 'pairing binds to the verified session user, not the instance owner');
      const secondEnroll = await requestWithCookie(runtime.app, 'POST', '/api/v1/devices/enroll', {
        cookie: accounts.other.cookie,
        body: { code: secondPair.code, name: 'Second Laptop', os: 'macOS', arch: 'arm64', agentVersion: '1.0.0' },
      });
      assert.equal(secondEnroll.status, 201, await secondEnroll.clone().text());
      const secondDevice = await secondEnroll.json();

      const ownerList = await getWithCookie(runtime.app, '/api/v1/devices', accounts.owner.cookie);
      assert.equal(ownerList.status, 200);
      const ownerIds = (await ownerList.json()).devices.map((d) => d.id);
      assert.ok(ownerIds.includes(ownerDevice.deviceId));
      assert.equal(ownerIds.includes(secondDevice.deviceId), false);

      const secondList = await getWithCookie(runtime.app, '/api/v1/devices', accounts.other.cookie);
      assert.equal(secondList.status, 200);
      const secondIds = (await secondList.json()).devices.map((d) => d.id);
      assert.ok(secondIds.includes(secondDevice.deviceId));
      assert.equal(secondIds.includes(ownerDevice.deviceId), false);

      // org_admin in the owner's organization still gets no cross-user listing.
      const adminList = await getWithCookie(runtime.app, '/api/v1/devices', accounts.adminSession.cookie);
      assert.equal(adminList.status, 200);
      const adminIds = (await adminList.json()).devices.map((d) => d.id);
      assert.equal(adminIds.includes(ownerDevice.deviceId), false, 'org_admin never lists another user\'s device');
      assert.equal(adminIds.length, 0);
      const thirdList = await getWithCookie(runtime.app, '/api/v1/devices', accounts.thirdSession.cookie);
      assert.equal(thirdList.status, 200);
      assert.deepEqual((await thirdList.json()).devices, []);

      // Per-device mutations require the device write action (owner only).
      for (const cookie of [accounts.other.cookie, accounts.adminSession.cookie, accounts.thirdSession.cookie]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
          `/api/v1/devices/${ownerDevice.deviceId}/revoke`, { cookie, body: {} }), 'cross-user device revoke');
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
          `/api/v1/devices/${ownerDevice.deviceId}/heartbeat`, { cookie, body: { state: 'online' } }),
        'cross-user device heartbeat');
      }
      assert.equal(db.prepare('SELECT state FROM devices WHERE id = ?').get(ownerDevice.deviceId).state !== 'revoked', true);

      const heartbeatPath = `/api/v1/devices/${ownerDevice.deviceId}/heartbeat`;
      const signedHeartbeat = (bodyObj) => {
        const raw = JSON.stringify(bodyObj);
        const signed = signRequest(ownerDevice.privateKeyPem, { method: 'POST', path: heartbeatPath, body: raw });
        return { body: bodyObj, headers: { 'x-device-id': ownerDevice.deviceId, 'x-device-timestamp': signed.timestamp, 'x-device-signature': signed.signature } };
      };
      const ownHeartbeat = await requestWithCookie(runtime.app, 'POST', heartbeatPath, {
        cookie: accounts.owner.cookie, ...signedHeartbeat({ state: 'busy' }),
      });
      assert.equal(ownHeartbeat.status, 200, await ownHeartbeat.clone().text());
      // A valid enrolled-device signature is device auth on its own: the auth
      // gate admits it without an owner session, and the route still verifies it.
      const signedNoSession = await requestWithCookie(runtime.app, 'POST', heartbeatPath, signedHeartbeat({ state: 'online' }));
      assert.equal(signedNoSession.status, 200, await signedNoSession.clone().text());

      // An explicit read share on a device does not turn the list into a
      // cross-user listing (devices are user-owned only).
      const deviceShare = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie,
        body: { accountId: accounts.secondAccountId, resourceType: 'device', resourceId: ownerDevice.deviceId, actions: ['read'] },
      });
      assert.equal(deviceShare.status, 201, await deviceShare.clone().text());
      const afterShareList = await getWithCookie(runtime.app, '/api/v1/devices', accounts.other.cookie);
      const afterShareIds = (await afterShareList.json()).devices.map((d) => d.id);
      assert.equal(afterShareIds.includes(ownerDevice.deviceId), false,
        'even an explicit read share does not surface another user\'s device in the list');

      const revoke = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/devices/${ownerDevice.deviceId}/revoke`, { cookie: accounts.owner.cookie, body: {} });
      assert.equal(revoke.status, 200, await revoke.clone().text());
      const afterRevoke = await getWithCookie(runtime.app, '/api/v1/devices', accounts.owner.cookie);
      assert.equal((await afterRevoke.json()).devices.some((d) => d.id === ownerDevice.deviceId), false,
        'revoked devices leave the w58-filtered list');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 9. Audit / events: handoff event trails + flow history + prompt events are
//    gated by their owning project/prompt; legacy NULL event rows stay owner-only.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: audit and event streams are gated by their owning project or prompt', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const insertHandoff = db.prepare(`INSERT INTO handoff_packages
        (id, project_id, version, objective, package_json, package_hash) VALUES (?,?,?,?,?,?)`);
      insertHandoff.run('hp_w104_owner', ownerProject, 1, 'Owner handoff', '{}', sha256('owner handoff'));
      insertHandoff.run('hp_w104_second', secondProject, 1, 'Second handoff', '{}', sha256('second handoff'));
      const insertHandoffEvent = db.prepare(`INSERT INTO handoff_events (id, handoff_id, type, actor)
        VALUES (?,?,?,?)`);
      insertHandoffEvent.run('he_w104_owner', 'hp_w104_owner', 'created', 'owner');
      insertHandoffEvent.run('he_w104_second', 'hp_w104_second', 'created', 'owner');

      const ownEvents = await getWithCookie(runtime.app,
        '/api/v1/context-handoffs/hp_w104_second/events', accounts.other.cookie);
      assert.equal(ownEvents.status, 200, await ownEvents.clone().text());
      assert.ok((await ownEvents.json()).events.some((event) => event.id === 'he_w104_second'));
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/context-handoffs/hp_w104_owner/events', accounts.other.cookie),
      'B GET A handoff events');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/context-handoffs/hp_w104_owner/events', accounts.thirdSession.cookie),
      'D cross-tenant handoff events');
      assert.equal((await getWithCookie(runtime.app,
        '/api/v1/context-handoffs/hp_w104_owner/events', accounts.owner.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/context-handoffs/hp_missing/events', accounts.other.cookie),
      'handoff events unknown id');

      db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run('wi_w104_events', ownerProject, 'task', 'Owner events work item', 'Owner history', '[]', 'medium', 'backlog', 'internal');
      assert.equal((await getWithCookie(runtime.app,
        '/api/v1/flow/wi_w104_events/history?projectId=' + ownerProject, accounts.owner.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/flow/wi_w104_events/history?projectId=' + ownerProject, accounts.other.cookie),
      'B GET A work-item history');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/flow/wi_w104_events?projectId=' + ownerProject, accounts.other.cookie),
      'B GET A work-item detail');

      db.prepare(`INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)`)
        .run('pr_w104_events', ownerProject, 'Owner event prompt');
      assert.equal((await getWithCookie(runtime.app,
        '/api/v1/prompts/pr_w104_events/events?projectId=' + ownerProject, accounts.owner.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/prompts/pr_w104_events/events?projectId=' + ownerProject, accounts.other.cookie),
      'B GET A prompt events');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/prompts/pr_w104_events', accounts.other.cookie),
      'B GET A prompt');

      // V6.4 A05 last slice: the unscoped permission audit now returns only the
      // verified session user's own rows (SQL user_id filter before LIMIT).
      const unscopedAudit = await getWithCookie(runtime.app, '/api/v1/permissions/audit', accounts.other.cookie);
      assert.equal(unscopedAudit.status, 200, await unscopedAudit.clone().text());
      assert.ok((await unscopedAudit.json()).events.every((event) => event.userId === accounts.second.userId),
        'unscoped permission audit lists only the caller\'s own rows');
      // Migration 0065: attributed event feeds are scoped lists now; no legacy
      // rows exist in this fresh runtime, so a non-owner session gets [].
      for (const path of [
        '/api/v1/model-evolution/events',
        '/api/v1/commercial/events',
        '/api/v1/plugins/w104-plugin/events',
      ]) {
        const scoped = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(scoped.status, 200, `${path} should be a scoped list: ${await scoped.clone().text()}`);
        assert.deepEqual((await scoped.json()).events, [], `${path} must not expose owner-only rows`);
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 10. Families intentionally left owner-only (schema lacks an owner/tenant
//     column or the route semantics cannot be filtered safely) stay fail-closed.
// ---------------------------------------------------------------------------

test('V6.4 A05 isolation: remaining owner-only families stay fail-closed for a non-owner session', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      seedOwnerProject(runtime);

      for (const path of [
        '/api/v1/cost',
        '/api/v1/plugins',
        '/api/v1/updates/status',
      ]) {
        const denied = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(denied.status, 403, `${path} must stay owner-only: ${await denied.clone().text()}`);
        assert.equal((await denied.json()).code, 'authz/route-not-wired', path);
      }
      // V6.4 A05 last slice: a project-scoped memory export needs project
      // export; an unreadable project is the normal authz not-found denial.
      const foreignExport = await getWithCookie(runtime.app,
        '/api/v1/memory/export?projectId=p_w104_owner', accounts.other.cookie);
      assert.equal(foreignExport.status, 404, await foreignExport.clone().text());
      assert.equal((await foreignExport.json()).code, 'authz/not-found');
      // w185: the unscoped memory export is a scoped session read now (B has no
      // readable project memory in this fixture, so the bundle is simply empty).
      const unscopedExport = await getWithCookie(runtime.app, '/api/v1/memory/export', accounts.other.cookie);
      assert.equal(unscopedExport.status, 200, await unscopedExport.clone().text());
      assert.deepEqual((await unscopedExport.json()).entries, []);
      const unscopedAudit = await getWithCookie(runtime.app, '/api/v1/permissions/audit', accounts.other.cookie);
      assert.equal(unscopedAudit.status, 200, await unscopedAudit.clone().text());
      assert.deepEqual((await unscopedAudit.json()).events, []);
      // V6.5 A09 D2: state/summary is a w58-scoped read for any session now;
      // the second account's counts exclude the owner's project.
      const summary = await getWithCookie(runtime.app, '/api/v1/state/summary', accounts.other.cookie);
      assert.equal(summary.status, 200, 'state summary is scoped, not owner-only');
      const summaryBody = await summary.json();
      assert.equal(summaryBody.projects, 1, 'state summary excludes the owner project');
      assert.equal(summaryBody.pendingApprovals, 0, 'state summary excludes the owner approvals');
      // Signed-out requests still get 401 for the same routes.
      assert.equal((await runtime.app.request('http://localhost/api/v1/cost')).status, 401);
      assert.equal((await runtime.app.request('http://localhost/api/v1/memory/export')).status, 401);
    });
  } finally { await provider.close(); }
});

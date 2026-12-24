// V6.4 A05 remaining — personal-memory routes scoped through w58 project access.
//
// Real auth-gated createApp on a temp SQLite database migrated through
// 0066_v64_template_ownership + the real loopback test IdP (test-only,
// SHALL_TEST_ONLY_IDP=1). Principals:
//   O = instance owner account (tenant T1, org_owner of the bootstrap org)
//   B = org_owner of its own organization in T1 (same tenant, separate org)
//   C = org_admin in O's organization, T1 (has export; not the instance owner)
//   D = org_owner in another tenant T2 (cross-tenant boundary)
//
// Policy under test: project-scoped memory rows are authorized via
// memory_entries.project_id -> projects with the w58 project read (reads) and
// write (mutations) actions; rows whose project_id IS NULL stay
// instance-owner-only; session exports include only readable active entries and
// recompute the sha256 digest; body actor/createdBy/projectId spoofing does not
// change the authorization decision or attribution; explicit-project export
// keeps its project `export` gate; legacy unconfigured runtime is unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w185test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w185-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43185/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-18501', email: 'w185-owner@example.invalid', email_verified: true, name: 'W185 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-18502', email: 'w185-second@example.invalid', email_verified: true, name: 'W185 Second' });
const ADMIN_USER = Object.freeze({ sub: 'google-sub-admin-18503', email: 'w185-admin@example.invalid', email_verified: true, name: 'W185 Admin' });
const THIRD_USER = Object.freeze({ sub: 'google-sub-third-18504', email: 'w185-third@example.invalid', email_verified: true, name: 'W185 Third' });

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

function tempDatabase(prefix = 'shall-v64-memory-scope-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dbPath: join(dir, 'memory-scope.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

async function withIsolationRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempDatabase();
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

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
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
  const binding = setCookieValue(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieValue(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w185-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w185-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w185_second';
  const userId = 'u_w185_second_owner';
  const workspaceId = 'w_w185_second';
  const projectId = 'p_w185_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W185 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W185 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W185 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W185 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function createAdminAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  const userId = 'u_w185_admin';
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, ADMIN_USER.email, 'W185 Admin', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  return { orgId, userId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w185_third_tenant';
  const orgId = 'o_w185_third';
  const userId = 'u_w185_third_owner';
  const workspaceId = 'w_w185_third';
  const projectId = 'p_w185_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w185-third', 'W185 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W185 Third Tenant Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, tenantId, THIRD_USER.email, 'W185 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W185 Third Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W185 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub, key: 'w185-link-owner' });
  const second = createSecondAccount(runtime);
  const admin = createAdminAccount(runtime);
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w185-link-second' });
  await linkIdentity(runtime, { subject: ADMIN_USER.sub, ownerUserId: admin.userId, key: 'w185-link-admin' });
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
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId, key: 'w185-link-third' });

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
    ownerUserId: ownerMe.principal.userId,
    secondUserId: otherMe.principal.userId,
    adminUserId: adminMe.principal.userId,
    thirdUserId: thirdMe.principal.userId,
    ownerTenantId: ownerMe.principal.tenantId,
    thirdTenantId: thirdMe.principal.tenantId,
  };
}

function seedOwnerProject(runtime) {
  const projectId = 'p_w185_owner';
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, runtime.bootstrap.workspaceId, 'W185 Owner Project', 'greenfield', 'active');
  return projectId;
}

async function assertAuthzDenied(res, label) {
  const body = await res.json().catch(() => ({}));
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${JSON.stringify(body)}`);
  assert.match(String(body.code ?? ''), /^authz\//, `${label}: expected an authz code, got ${JSON.stringify(body)}`);
  return body;
}

async function createShare(runtime, cookie, body) {
  const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
  assert.equal(res.status, 201, `share create failed: ${await res.clone().text()}`);
  return (await res.json()).share;
}

async function revokeShare(runtime, cookie, shareId) {
  const res = await requestWithCookie(runtime.app, 'POST',
    `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, { cookie, body: { reason: 'w185 test replace' } });
  assert.equal(res.status, 200, `share revoke failed: ${await res.clone().text()}`);
}

// ---------------------------------------------------------------------------
// 1. Unscoped list/summary/by-id/versions: project read scoping, NULL-project
//    rows instance-owner-only, unrelated projects invisible.
// ---------------------------------------------------------------------------

test('V6.4 memory scope: unscoped reads are project-scoped and NULL-project rows stay instance-owner-only', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const thirdProject = accounts.third.projectId;

      const ownerMem = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner project memory', content: 'owner project content', createdBy: 'owner' });
      const secondMem = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B project memory', content: 'b project content', createdBy: accounts.secondUserId });
      const thirdMem = runtime.memory.create({ projectId: thirdProject, scope: 'project', title: 'D project memory', content: 'd project content', createdBy: accounts.thirdUserId });
      const nullGlobal = runtime.memory.create({ projectId: null, scope: 'global_engineering', title: 'Owner global standard', content: 'global standard content', createdBy: 'owner' });
      const nullPersonal = runtime.memory.create({ projectId: null, scope: 'personal', title: 'Owner personal', content: 'owner personal content', createdBy: 'owner' });
      const nullPersonalB = runtime.memory.create({ projectId: null, scope: 'personal', title: 'B legacy personal', content: 'b personal content', createdBy: accounts.secondUserId });
      assert.equal(ownerMem.status, 'approved');
      assert.equal(secondMem.status, 'proposed');
      assert.equal(nullPersonalB.status, 'proposed');
      assert.equal(nullPersonalB.projectId, null);

      const list = async (cookie, query = '') => {
        const res = await getWithCookie(runtime.app, `/api/v1/memory${query}`, cookie);
        assert.equal(res.status, 200, await res.clone().text());
        return res.json();
      };
      const ids = (body) => body.memories.map((memory) => memory.id).sort();

      const ownerList = await list(accounts.owner.cookie, '?includeDeleted=1');
      assert.deepEqual(ids(ownerList), [ownerMem.id, nullGlobal.id, nullPersonal.id, nullPersonalB.id].sort(),
        'owner session keeps NULL-project rows and its org project, never B/D project rows');
      assert.equal(ids(ownerList).includes(secondMem.id), false);
      assert.equal(ids(ownerList).includes(thirdMem.id), false);

      const bList = await list(accounts.other.cookie, '?includeDeleted=1');
      assert.deepEqual(ids(bList), [secondMem.id], 'B sees only its readable project row and never a NULL-project row');
      const cList = await list(accounts.adminSession.cookie);
      assert.deepEqual(ids(cList), [ownerMem.id], 'org_admin C reads its org project memory but no NULL-project rows');
      const dList = await list(accounts.thirdSession.cookie);
      assert.deepEqual(ids(dList), [thirdMem.id], 'D sees only its tenant project memory');

      // Explicit ?projectId= requires project read; a readable project is scoped.
      const cOwnerScoped = await getWithCookie(runtime.app, `/api/v1/memory?projectId=${ownerProject}`, accounts.adminSession.cookie);
      assert.equal(cOwnerScoped.status, 200);
      assert.deepEqual(ids(await cOwnerScoped.json()), [ownerMem.id]);
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory?projectId=${ownerProject}`, accounts.other.cookie), 'B list owner project');
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory?projectId=${secondProject}`, accounts.thirdSession.cookie), 'D list second project');

      const byId = (cookie, id) => getWithCookie(runtime.app, `/api/v1/memory/${id}`, cookie);
      assert.equal((await byId(accounts.other.cookie, secondMem.id)).status, 200);
      assert.equal((await byId(accounts.adminSession.cookie, ownerMem.id)).status, 200);
      assert.equal((await byId(accounts.owner.cookie, nullGlobal.id)).status, 200, 'the instance owner keeps NULL-project access');
      await assertAuthzDenied(await byId(accounts.other.cookie, ownerMem.id), 'B GET owner project memory');
      await assertAuthzDenied(await byId(accounts.other.cookie, nullGlobal.id), 'B GET NULL-project global memory');
      await assertAuthzDenied(await byId(accounts.other.cookie, nullPersonalB.id), 'B GET its own legacy NULL-project personal row');
      await assertAuthzDenied(await byId(accounts.thirdSession.cookie, ownerMem.id), 'D GET owner project memory');

      const versions = (cookie, id) => getWithCookie(runtime.app, `/api/v1/memory/${id}/versions`, cookie);
      assert.equal((await versions(accounts.other.cookie, secondMem.id)).status, 200);
      assert.equal((await versions(accounts.owner.cookie, nullGlobal.id)).status, 200);
      await assertAuthzDenied(await versions(accounts.other.cookie, ownerMem.id), 'B GET owner memory versions');
      await assertAuthzDenied(await versions(accounts.other.cookie, nullGlobal.id), 'B GET NULL-project memory versions');
      await assertAuthzDenied(await versions(accounts.thirdSession.cookie, ownerMem.id), 'D GET owner memory versions');

      // Summary counts only the caller-visible rows: B's total is 1 (not 6, not
      // the owner's global rows); the owner only counts its own org project +
      // the three NULL-project rows.
      const bSummaryRes = await getWithCookie(runtime.app, '/api/v1/memory/summary', accounts.other.cookie);
      assert.equal(bSummaryRes.status, 200);
      const bSummary = await bSummaryRes.json();
      assert.equal(bSummary.total, 1);
      assert.equal(bSummary.byStatus.proposed, 1);
      const ownerSummaryRes = await getWithCookie(runtime.app, '/api/v1/memory/summary', accounts.owner.cookie);
      assert.equal(ownerSummaryRes.status, 200);
      assert.equal((await ownerSummaryRes.json()).total, 4);
      const cSummaryRes = await getWithCookie(runtime.app, `/api/v1/memory/summary?projectId=${ownerProject}`, accounts.adminSession.cookie);
      assert.equal(cSummaryRes.status, 200);
      assert.equal((await cSummaryRes.json()).total, 1);
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/summary?projectId=${ownerProject}`, accounts.other.cookie), 'B summary owner project');

      // Filter-before-LIMIT/cap: 2005 newer owner-project rows neither evict
      // B's one readable row from list's LIMIT 500 nor trip exportBundle's
      // maxEntries cap before the visibility predicate runs.
      const bulk = db.prepare(`INSERT INTO memory_entries
        (id, project_id, scope, title, content, kind, status, created_by) VALUES (?,?,?,?,?,?,?,?)`);
      db.exec('BEGIN');
      for (let i = 0; i < 2005; i += 1) {
        bulk.run(`mem_w185_bulk_${i}`, ownerProject, 'project', `Owner bulk ${i}`, 'bulk content',
          'explicit_owner_instruction', 'approved', 'owner');
      }
      db.exec('COMMIT');
      const bListAfterBulk = await list(accounts.other.cookie, '?includeDeleted=1');
      assert.deepEqual(ids(bListAfterBulk), [secondMem.id],
        'the SQL project-visibility predicate runs before memory.list LIMIT 500');
      const bSummaryAfterBulk = await (await getWithCookie(runtime.app, '/api/v1/memory/summary', accounts.other.cookie)).json();
      assert.equal(bSummaryAfterBulk.total, 1, 'summary counts only caller-visible rows, not the whole table');

      // The unscoped export helper is also scoped; full digest coverage is in test 5.
      const bExportRes = await getWithCookie(runtime.app, '/api/v1/memory/export', accounts.other.cookie);
      assert.equal(bExportRes.status, 200);
      const bExport = await bExportRes.json();
      assert.deepEqual(bExport.entries.map((entry) => entry.id).sort(), [secondMem.id]);
      assert.doesNotThrow(() => runtime.memory.importBundle(bExport, { dryRun: true }));
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Revoked/expired rows are hidden from non-owner reads (active-only w58
//    memory predicate), while the instance owner keeps management visibility.
// ---------------------------------------------------------------------------

test('V6.4 memory scope: non-owner reads exclude revoked rows while the owner keeps legacy status visibility', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      const ownerActive = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner active', content: 'owner active content', createdBy: 'owner' });
      const ownerRejected = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner rejected', content: 'owner rejected content', kind: 'inferred_preference', createdBy: 'owner' });
      runtime.memory.reject(ownerRejected.id, { actor: 'owner', reason: 'owner says no' });
      const ownerDeleted = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner deleted', content: 'owner deleted content', createdBy: 'owner' });
      runtime.memory.delete(ownerDeleted.id, { actor: 'owner' });
      const ownerExpired = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner expired', content: 'owner expired content', createdBy: 'owner' });
      db.prepare('UPDATE memory_entries SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', ownerExpired.id);

      const secondActive = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B active', content: 'b active content', createdBy: accounts.secondUserId });
      runtime.memory.approve(secondActive.id, { actor: accounts.secondUserId });
      const secondProposed = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B proposed', content: 'b proposed content', createdBy: accounts.secondUserId });
      const secondRejected = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B rejected', content: 'b rejected content', kind: 'inferred_preference', createdBy: accounts.secondUserId });
      runtime.memory.reject(secondRejected.id, { actor: accounts.secondUserId, reason: 'not wanted' });
      const secondDeleted = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B deleted', content: 'b deleted content', createdBy: accounts.secondUserId });
      runtime.memory.delete(secondDeleted.id, { actor: accounts.secondUserId });
      const secondExpired = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B expired', content: 'b expired content', createdBy: accounts.secondUserId });
      runtime.memory.approve(secondExpired.id, { actor: accounts.secondUserId });
      db.prepare('UPDATE memory_entries SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', secondExpired.id);

      const bListRes = await getWithCookie(runtime.app, '/api/v1/memory?includeDeleted=1', accounts.other.cookie);
      assert.equal(bListRes.status, 200);
      const bListIds = (await bListRes.json()).memories.map((memory) => memory.id).sort();
      assert.deepEqual(bListIds, [secondActive.id, secondProposed.id].sort(),
        'non-owner reads exclude rejected/deleted/expired memory even with includeDeleted=1');
      const bRejectedFilter = await getWithCookie(runtime.app, '/api/v1/memory?status=rejected', accounts.other.cookie);
      assert.equal(bRejectedFilter.status, 200);
      assert.deepEqual((await bRejectedFilter.json()).memories, [], 'a revoked status filter cannot reintroduce hidden rows');

      for (const [label, id] of [['rejected', secondRejected.id], ['deleted', secondDeleted.id], ['expired', secondExpired.id]]) {
        await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/${id}`, accounts.other.cookie), `B GET ${label} memory`);
        await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/${id}/versions`, accounts.other.cookie), `B GET ${label} versions`);
      }
      // C is a non-owner with project access in the owner org; revoked rows stay hidden.
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/${ownerRejected.id}`, accounts.adminSession.cookie), 'C GET rejected owner memory');
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/${ownerDeleted.id}`, accounts.adminSession.cookie), 'C GET deleted owner memory');
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/${ownerExpired.id}`, accounts.adminSession.cookie), 'C GET expired owner memory');
      const cListRes = await getWithCookie(runtime.app, `/api/v1/memory?projectId=${ownerProject}&includeDeleted=1`, accounts.adminSession.cookie);
      assert.equal(cListRes.status, 200);
      assert.deepEqual((await cListRes.json()).memories.map((memory) => memory.id), [ownerActive.id]);

      const bSummary = await (await getWithCookie(runtime.app, '/api/v1/memory/summary', accounts.other.cookie)).json();
      assert.equal(bSummary.total, 2, 'summary counts only the two active rows');
      assert.equal(bSummary.byStatus.rejected, undefined);
      assert.equal(bSummary.byStatus.deleted, undefined);
      assert.equal(bSummary.byStatus.expired, undefined);
      const cSummary = await (await getWithCookie(runtime.app, `/api/v1/memory/summary?projectId=${ownerProject}`, accounts.adminSession.cookie)).json();
      assert.equal(cSummary.total, 1);

      // Instance owner management view keeps all statuses in its readable org project.
      const ownerListRes = await getWithCookie(runtime.app, '/api/v1/memory?includeDeleted=1', accounts.owner.cookie);
      assert.equal(ownerListRes.status, 200);
      assert.deepEqual((await ownerListRes.json()).memories.map((memory) => memory.id).sort(),
        [ownerActive.id, ownerRejected.id, ownerDeleted.id, ownerExpired.id].sort());
      for (const id of [ownerRejected.id, ownerDeleted.id, ownerExpired.id]) {
        assert.equal((await getWithCookie(runtime.app, `/api/v1/memory/${id}`, accounts.owner.cookie)).status, 200,
          'instance owner keeps legacy by-id management visibility');
      }
      const ownerSummary = await (await getWithCookie(runtime.app, '/api/v1/memory/summary', accounts.owner.cookie)).json();
      assert.equal(ownerSummary.total, 4);
      assert.equal(ownerSummary.byStatus.rejected, 1);
      assert.equal(ownerSummary.byStatus.deleted, 1);
      assert.equal(ownerSummary.byStatus.expired, 1);

      // The explicit project export helper also excludes revoked rows for every session.
      const ownerExport = await (await getWithCookie(runtime.app, `/api/v1/memory/export?projectId=${ownerProject}&includeDeleted=1`, accounts.owner.cookie)).json();
      assert.deepEqual(ownerExport.entries.map((entry) => entry.id), [ownerActive.id]);
      const bExport = await (await getWithCookie(runtime.app, '/api/v1/memory/export?includeDeleted=1', accounts.other.cookie)).json();
      assert.deepEqual(bExport.entries.map((entry) => entry.id).sort(), [secondActive.id, secondProposed.id].sort());
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Mutations need project write, shares are action-specific, and body actor /
//    createdBy / projectId spoofing changes neither authorization nor actor.
// ---------------------------------------------------------------------------

test('V6.4 memory scope: mutations need project write, shares are respected and body spoof is ignored', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const thirdProject = accounts.third.projectId;

      const ownerMemory = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner memory', content: 'owner original', createdBy: 'owner' });
      const ownerProposed = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner proposed', content: 'owner proposed content', kind: 'inferred_preference', createdBy: 'owner' });
      assert.equal(ownerMemory.status, 'approved');
      assert.equal(ownerProposed.status, 'proposed');

      // A non-owner cannot create a NULL-project (instance-owner-only) row.
      const noProject = await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.other.cookie,
        body: { scope: 'personal', title: 'No project', content: 'no project content', createdBy: 'owner' },
      });
      assert.equal(noProject.status, 400, await noProject.clone().text());
      assert.equal((await noProject.json()).code, 'authz/invalid-request');

      // No share: another project's memory is invisible and not writable.
      const foreignCreate = await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, scope: 'project', title: 'B intruder', content: 'x' },
      });
      await assertAuthzDenied(foreignCreate, 'B create in owner project');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${ownerMemory.id}`, {
        cookie: accounts.other.cookie, body: { content: 'should not write', projectId: secondProject },
      }), 'B patch owner memory with spoofed own projectId');

      // Allowed create: spoofed ownership fields are ignored, created_by is the
      // verified user and a non-owner's row is not auto-approved.
      const createRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.other.cookie,
        body: {
          projectId: secondProject, scope: 'project', title: 'B shared memory', content: 'B content',
          kind: 'explicit_owner_instruction', createdBy: 'owner', actor: 'owner', owner: 'owner',
          ownerId: accounts.ownerUserId, accountId: accounts.ownerAccountId, tenantId: accounts.ownerTenantId,
        },
      });
      assert.equal(createRes.status, 201, await createRes.clone().text());
      const bMem = await createRes.json();
      assert.equal(bMem.createdBy, accounts.secondUserId, 'body createdBy is ignored for a session');
      assert.equal(bMem.status, 'proposed', 'a non-owner cannot auto-approve an explicit_owner_instruction');
      assert.equal(bMem.approvedBy, null);
      assert.equal(db.prepare('SELECT created_by FROM memory_entries WHERE id = ?').get(bMem.id).created_by, accounts.secondUserId);

      const patchRes = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${bMem.id}`, {
        cookie: accounts.other.cookie, body: { content: 'B edited content', actor: 'owner', projectId: secondProject },
      });
      assert.equal(patchRes.status, 200, await patchRes.clone().text());
      const patched = await patchRes.json();
      assert.equal(patched.content, 'B edited content');
      assert.equal(patched.versions.at(-1).changedBy, accounts.secondUserId, 'body actor is ignored');

      const mismatchRes = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${bMem.id}`, {
        cookie: accounts.other.cookie, body: { content: 'MUTATED', projectId: ownerProject },
      });
      assert.equal(mismatchRes.status, 404);
      assert.equal(runtime.memory.get(bMem.id).content, 'B edited content');

      const approveRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${bMem.id}/approve`, {
        cookie: accounts.other.cookie, body: { actor: 'owner', reason: 'B approves own shared memory' },
      });
      assert.equal(approveRes.status, 200, await approveRes.clone().text());
      const approved = await approveRes.json();
      assert.equal(approved.status, 'approved');
      assert.equal(approved.approvedBy, accounts.secondUserId);
      assert.equal(approved.versions.at(-1).changedBy, accounts.secondUserId);

      const toReject = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'Reject me', content: 'reject content', kind: 'inferred_preference', createdBy: 'owner' });
      const rejectRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${toReject.id}/reject`, {
        cookie: accounts.other.cookie, body: { actor: 'owner', reason: 'not acceptable' },
      });
      assert.equal(rejectRes.status, 200, await rejectRes.clone().text());
      const rejected = await rejectRes.json();
      assert.equal(rejected.status, 'rejected');
      assert.equal(rejected.versions.at(-1).changedBy, accounts.secondUserId);

      const toDelete = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'Delete me', content: 'delete content', createdBy: accounts.secondUserId });
      const deleteRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${toDelete.id}/delete`, {
        cookie: accounts.other.cookie, body: { actor: 'owner' },
      });
      assert.equal(deleteRes.status, 200, await deleteRes.clone().text());
      const deleted = await deleteRes.json();
      assert.equal(deleted.status, 'deleted');
      assert.equal(deleted.versions.at(-1).changedBy, accounts.secondUserId);

      // Instance-owner session keeps the legacy 'owner' sentinel and may create
      // NULL-project memory, but still needs project write for another project.
      const ownerCreateRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, scope: 'project', title: 'Owner create', content: 'owner content', createdBy: 'spoofed' },
      });
      assert.equal(ownerCreateRes.status, 201, await ownerCreateRes.clone().text());
      const ownerCreated = await ownerCreateRes.json();
      assert.equal(ownerCreated.createdBy, 'owner');
      assert.equal(ownerCreated.status, 'approved');
      const ownerNullRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.owner.cookie, body: { scope: 'personal', title: 'Owner null create', content: 'owner null content', createdBy: 'spoofed' },
      });
      assert.equal(ownerNullRes.status, 201, await ownerNullRes.clone().text());
      const ownerNull = await ownerNullRes.json();
      assert.equal(ownerNull.projectId, null);
      assert.equal(ownerNull.createdBy, 'owner');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.owner.cookie, body: { projectId: thirdProject, scope: 'project', title: 'Owner cross-tenant create', content: 'x' },
      }), 'owner create in D tenant project');

      // Read-only project share: reads work, every mutation is forbidden.
      const readShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      const sharedList = await getWithCookie(runtime.app, `/api/v1/memory?projectId=${ownerProject}`, accounts.other.cookie);
      assert.equal(sharedList.status, 200);
      assert.deepEqual((await sharedList.json()).memories.map((memory) => memory.id).sort(), [ownerMemory.id, ownerProposed.id, ownerCreated.id].sort());
      assert.equal((await getWithCookie(runtime.app, `/api/v1/memory/${ownerMemory.id}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${ownerMemory.id}`, {
        cookie: accounts.other.cookie, body: { content: 'read share cannot write' },
      }), 'read share patch');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, scope: 'project', title: 'read share create', content: 'x' },
      }), 'read share create');
      for (const action of ['approve', 'reject', 'delete']) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${ownerProposed.id}/${action}`, {
          cookie: accounts.other.cookie, body: { reason: 'read share must not decide' },
        }), `read share ${action}`);
      }
      assert.equal(runtime.memory.get(ownerProposed.id).status, 'proposed', 'read share mutations changed nothing');
      // Explicit-project export keeps needing the project `export` action.
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/export?projectId=${ownerProject}`, accounts.other.cookie), 'read share explicit export');
      await revokeShare(runtime, accounts.owner.cookie, readShare.id);

      // read+write project share: mutations allowed, attributed to the verified user.
      const writeShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read', 'write'],
      });
      const writeCreate = await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, scope: 'project', title: 'B created via write share', content: 'write share content', createdBy: 'owner' },
      });
      assert.equal(writeCreate.status, 201, await writeCreate.clone().text());
      const writeCreated = await writeCreate.json();
      assert.equal(writeCreated.createdBy, accounts.secondUserId);
      assert.equal(writeCreated.status, 'proposed');

      const writePatch = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${ownerMemory.id}`, {
        cookie: accounts.other.cookie, body: { content: 'written through shared project write', actor: 'owner' },
      });
      assert.equal(writePatch.status, 200, await writePatch.clone().text());
      const writePatched = await writePatch.json();
      assert.equal(writePatched.content, 'written through shared project write');
      assert.equal(writePatched.versions.at(-1).changedBy, accounts.secondUserId);

      const writeApprove = await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${ownerProposed.id}/approve`, {
        cookie: accounts.other.cookie, body: { actor: 'owner', reason: 'approved through project write share' },
      });
      assert.equal(writeApprove.status, 200, await writeApprove.clone().text());
      const writeApproved = await writeApprove.json();
      assert.equal(writeApproved.status, 'approved');
      assert.equal(writeApproved.approvedBy, accounts.secondUserId);

      const writeRejectTarget = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Write share reject target', content: 'content', kind: 'inferred_preference', createdBy: 'owner' });
      const writeReject = await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${writeRejectTarget.id}/reject`, {
        cookie: accounts.other.cookie, body: { actor: 'owner', reason: 'rejected through project write share' },
      });
      assert.equal(writeReject.status, 200, await writeReject.clone().text());
      assert.equal((await writeReject.json()).versions.at(-1).changedBy, accounts.secondUserId);

      const writeDeleteTarget = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Write share delete target', content: 'content', createdBy: 'owner' });
      const writeDelete = await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${writeDeleteTarget.id}/delete`, {
        cookie: accounts.other.cookie, body: { actor: 'owner' },
      });
      assert.equal(writeDelete.status, 200, await writeDelete.clone().text());
      assert.equal((await writeDelete.json()).status, 'deleted');

      // Cross-tenant D cannot create or mutate any owner-tenant memory.
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/memory', {
        cookie: accounts.thirdSession.cookie, body: { projectId: ownerProject, scope: 'project', title: 'D intrusion', content: 'x' },
      }), 'D create owner project');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${ownerMemory.id}`, {
        cookie: accounts.thirdSession.cookie, body: { content: 'D patch' },
      }), 'D patch owner memory');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/memory/${ownerMemory.id}/delete`, {
        cookie: accounts.thirdSession.cookie, body: {},
      }), 'D delete owner memory');

      // Revocation is immediate: the write share no longer authorizes a patch.
      await revokeShare(runtime, accounts.owner.cookie, writeShare.id);
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', `/api/v1/memory/${ownerMemory.id}`, {
        cookie: accounts.other.cookie, body: { content: 'after revoke' },
      }), 'revoked write share patch');
      assert.equal(runtime.memory.get(ownerMemory.id).content, 'written through shared project write');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. resolve/retrieve stay project-scoped and never include NULL-project
//    global_engineering rows for a non-owner; summary is project scoped too.
// ---------------------------------------------------------------------------

test('V6.4 memory scope: resolve, retrieve and summary are project-scoped and hide NULL-project global rows from non-owners', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const thirdProject = accounts.third.projectId;

      const ownerApproved = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'deploy policy', content: 'deploy policy owner release', createdBy: 'owner' });
      const ownerProposed = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'deploy policy draft', content: 'deploy policy proposal', kind: 'inferred_preference', createdBy: 'owner' });
      const secondApproved = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'deploy policy', content: 'deploy policy team rollout', createdBy: accounts.secondUserId });
      runtime.memory.approve(secondApproved.id, { actor: accounts.secondUserId });
      const nullGlobal = runtime.memory.create({ projectId: null, scope: 'global_engineering', title: 'deploy policy', content: 'deploy policy global engineering standard', createdBy: 'owner' });
      const nullPersonal = runtime.memory.create({ projectId: null, scope: 'personal', title: 'deploy policy', content: 'deploy policy personal note', createdBy: 'owner' });
      const thirdApproved = runtime.memory.create({ projectId: thirdProject, scope: 'project', title: 'deploy policy D', content: 'deploy policy tenant two', createdBy: 'owner' });
      assert.equal(ownerApproved.status, 'approved');
      assert.equal(ownerProposed.status, 'proposed');
      assert.equal(runtime.memory.get(secondApproved.id).status, 'approved');
      assert.equal(nullGlobal.status, 'approved');
      assert.equal(nullPersonal.status, 'approved');
      assert.equal(thirdApproved.status, 'approved');

      const resolveAs = async (cookie, projectId) => getWithCookie(runtime.app, `/api/v1/memory/resolve?projectId=${projectId}`, cookie);
      let res = await resolveAs(accounts.other.cookie, secondProject);
      assert.equal(res.status, 200, await res.clone().text());
      assert.deepEqual((await res.json()).memories.map((memory) => memory.id).sort(), [secondApproved.id],
        'B resolve excludes NULL-project global_engineering and other projects');
      res = await resolveAs(accounts.adminSession.cookie, ownerProject);
      assert.equal(res.status, 200);
      assert.deepEqual((await res.json()).memories.map((memory) => memory.id).sort(), [ownerApproved.id],
        'C resolve excludes owner NULL-project global rows too');
      res = await resolveAs(accounts.owner.cookie, ownerProject);
      assert.equal(res.status, 200);
      assert.deepEqual((await res.json()).memories.map((memory) => memory.id).sort(), [ownerApproved.id, nullGlobal.id].sort(),
        'instance owner keeps legacy NULL-project global_engineering resolution');
      await assertAuthzDenied(await resolveAs(accounts.other.cookie, ownerProject), 'B resolve owner project');
      await assertAuthzDenied(await resolveAs(accounts.thirdSession.cookie, ownerProject), 'D resolve owner project');
      assert.equal((await resolveAs(accounts.other.cookie, 'p_missing')).status, 404);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/memory/resolve', accounts.other.cookie)).status, 400,
        'missing projectId keeps the handler 400, not a route-not-wired denial');

      const retrieveAs = async (cookie, projectId, query = 'deploy policy', limit = '') => getWithCookie(runtime.app,
        `/api/v1/memory/retrieve?projectId=${projectId}&q=${encodeURIComponent(query)}${limit ? `&limit=${limit}` : ''}`, cookie);
      res = await retrieveAs(accounts.other.cookie, secondProject);
      assert.equal(res.status, 200, await res.clone().text());
      let retrieved = await res.json();
      assert.deepEqual(retrieved.results.map((memory) => memory.id).sort(), [secondApproved.id]);
      assert.equal(retrieved.total, 1, 'NULL-project global rows do not consume the ranking total/slots');
      assert.equal(retrieved.returned, 1);
      assert.ok(retrieved.results.every((memory) => memory.projectId === secondProject));

      res = await retrieveAs(accounts.other.cookie, secondProject, 'deploy policy', '1');
      assert.equal(res.status, 200);
      retrieved = await res.json();
      assert.deepEqual(retrieved.results.map((memory) => memory.id), [secondApproved.id]);
      assert.equal(retrieved.total, 1);

      res = await retrieveAs(accounts.adminSession.cookie, ownerProject);
      assert.equal(res.status, 200);
      retrieved = await res.json();
      assert.deepEqual(retrieved.results.map((memory) => memory.id).sort(), [ownerApproved.id]);
      assert.equal(retrieved.total, 1);

      res = await retrieveAs(accounts.owner.cookie, ownerProject);
      assert.equal(res.status, 200);
      retrieved = await res.json();
      assert.deepEqual(retrieved.results.map((memory) => memory.id).sort(), [ownerApproved.id, nullGlobal.id].sort());
      assert.equal(retrieved.total, 2, 'instance owner keeps legacy global_engineering lexical results');

      await assertAuthzDenied(await retrieveAs(accounts.other.cookie, ownerProject), 'B retrieve owner project');
      await assertAuthzDenied(await retrieveAs(accounts.thirdSession.cookie, secondProject), 'D retrieve B project');
      assert.equal((await getWithCookie(runtime.app, '/api/v1/memory/retrieve?q=x', accounts.other.cookie)).status, 400);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/memory/retrieve?projectId=${secondProject}&q=x&limit=0`, accounts.other.cookie)).status, 400);

      const cSummary = await (await getWithCookie(runtime.app, `/api/v1/memory/summary?projectId=${ownerProject}`, accounts.adminSession.cookie)).json();
      assert.equal(cSummary.total, 2, 'C only counts ownerProject rows, not owner NULL-project globals');
      assert.equal(cSummary.byStatus.approved, 1);
      assert.equal(cSummary.byStatus.proposed, 1);
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/summary?projectId=${ownerProject}`, accounts.other.cookie), 'B summary owner project');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Session export (unscoped and explicit project): only readable active
//    entries, includeDeleted ignored, digest recomputed and valid; explicit
//    project export keeps the stronger `export` action; shares respected.
// ---------------------------------------------------------------------------

test('V6.4 memory scope: session exports include only readable active entries with a recomputed digest', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const thirdProject = accounts.third.projectId;

      const ownerActive = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner active export', content: 'owner active export content', createdBy: 'owner' });
      const ownerProposed = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner proposed export', content: 'owner proposed export content', kind: 'inferred_preference', createdBy: 'owner' });
      const ownerRejected = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner rejected export', content: 'owner rejected export content', kind: 'inferred_preference', createdBy: 'owner' });
      runtime.memory.reject(ownerRejected.id, { actor: 'owner', reason: 'owner reject export' });
      const ownerDeleted = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner deleted export', content: 'owner deleted export content', createdBy: 'owner' });
      runtime.memory.delete(ownerDeleted.id, { actor: 'owner' });
      const ownerExpired = runtime.memory.create({ projectId: ownerProject, scope: 'project', title: 'Owner expired export', content: 'owner expired export content', createdBy: 'owner' });
      db.prepare('UPDATE memory_entries SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', ownerExpired.id);

      const secondActive = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B active export', content: 'b active export content', createdBy: accounts.secondUserId });
      const secondApproved = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B approved export', content: 'b approved export content', createdBy: accounts.secondUserId });
      runtime.memory.approve(secondApproved.id, { actor: accounts.secondUserId });
      const secondRejected = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B rejected export', content: 'b rejected export content', kind: 'inferred_preference', createdBy: accounts.secondUserId });
      runtime.memory.reject(secondRejected.id, { actor: accounts.secondUserId, reason: 'B rejects export' });
      const secondDeleted = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B deleted export', content: 'b deleted export content', createdBy: accounts.secondUserId });
      runtime.memory.delete(secondDeleted.id, { actor: accounts.secondUserId });
      const secondExpired = runtime.memory.create({ projectId: secondProject, scope: 'project', title: 'B expired export', content: 'b expired export content', createdBy: accounts.secondUserId });
      runtime.memory.approve(secondExpired.id, { actor: accounts.secondUserId });
      db.prepare('UPDATE memory_entries SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', secondExpired.id);

      const thirdActive = runtime.memory.create({ projectId: thirdProject, scope: 'project', title: 'D active export', content: 'd active export content', createdBy: accounts.thirdUserId });
      const nullGlobal = runtime.memory.create({ projectId: null, scope: 'global_engineering', title: 'Owner global export', content: 'owner global export content', createdBy: 'owner' });
      const nullPersonal = runtime.memory.create({ projectId: null, scope: 'personal', title: 'Owner personal export', content: 'owner personal export content', createdBy: 'owner' });
      const nullPersonalB = runtime.memory.create({ projectId: null, scope: 'personal', title: 'B legacy personal export', content: 'b legacy personal export content', createdBy: accounts.secondUserId });

      const exportAs = async (cookie, query = '') => {
        const res = await getWithCookie(runtime.app, `/api/v1/memory/export${query}`, cookie);
        assert.equal(res.status, 200, await res.clone().text());
        const bundle = await res.json();
        assert.equal(bundle.filters.includeDeleted, false, 'includeDeleted is forced false for a session export');
        assert.equal(bundle.integrity.algorithm, 'sha256');
        assert.match(bundle.integrity.digest, /^[a-f0-9]{64}$/);
        assert.doesNotThrow(() => runtime.memory.importBundle(bundle, { dryRun: true }),
          'the recomputed digest covers exactly the returned filtered payload');
        return bundle;
      };
      const entryIds = (bundle) => bundle.entries.map((entry) => entry.id).sort();

      // B unscoped download: only B's project's active rows (proposed counts as
      // readable; rejected/deleted/expired are gone; no NULL-project row even
      // one created_by B, no other project).
      let bundle = await exportAs(accounts.other.cookie, '?includeDeleted=1');
      assert.deepEqual(entryIds(bundle), [secondActive.id, secondApproved.id].sort());
      assert.equal(bundle.filters.projectId, null);
      assert.equal(bundle.filters.scope, null);
      assert.equal(JSON.stringify(bundle).includes(ownerActive.id), false);
      assert.equal(JSON.stringify(bundle).includes(ownerProposed.id), false);
      assert.equal(JSON.stringify(bundle).includes(thirdActive.id), false);
      assert.equal(JSON.stringify(bundle).includes(nullGlobal.id), false);
      assert.equal(JSON.stringify(bundle).includes(nullPersonalB.id), false);

      // Scope filter and the explicit-project form.
      bundle = await exportAs(accounts.other.cookie, '?scope=project');
      assert.deepEqual(entryIds(bundle), [secondActive.id, secondApproved.id].sort());
      bundle = await exportAs(accounts.other.cookie, `?projectId=${secondProject}&includeDeleted=1`);
      assert.equal(bundle.filters.projectId, secondProject);
      assert.deepEqual(entryIds(bundle), [secondActive.id, secondApproved.id].sort());
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/export?projectId=${ownerProject}`, accounts.other.cookie), 'B explicit export owner project');

      // C (org_admin in O's org, export role) sees only ownerProject active rows.
      bundle = await exportAs(accounts.adminSession.cookie, '?includeDeleted=1');
      assert.deepEqual(entryIds(bundle), [ownerActive.id, ownerProposed.id].sort(),
        'C export excludes revoked owner rows and all NULL-project rows');
      bundle = await exportAs(accounts.adminSession.cookie, `?projectId=${ownerProject}&includeDeleted=1`);
      assert.deepEqual(entryIds(bundle), [ownerActive.id, ownerProposed.id].sort());

      // Instance owner session: readable org project + instance-owner-only NULL
      // active rows; never B/D tenant rows, never revoked rows on export.
      bundle = await exportAs(accounts.owner.cookie, '?includeDeleted=1');
      assert.deepEqual(entryIds(bundle),
        [ownerActive.id, ownerProposed.id, nullGlobal.id, nullPersonal.id, nullPersonalB.id].sort(),
        'owner keeps legacy NULL-project export visibility inside the active predicate');
      assert.equal(JSON.stringify(bundle).includes(secondActive.id), false);
      assert.equal(JSON.stringify(bundle).includes(thirdActive.id), false);
      assert.equal(JSON.stringify(bundle).includes(ownerRejected.id), false);
      assert.equal(JSON.stringify(bundle).includes(ownerDeleted.id), false);
      assert.equal(JSON.stringify(bundle).includes(ownerExpired.id), false);
      bundle = await exportAs(accounts.owner.cookie, `?projectId=${ownerProject}&includeDeleted=1`);
      assert.deepEqual(entryIds(bundle), [ownerActive.id, ownerProposed.id].sort());

      // D only ever sees its own tenant project.
      bundle = await exportAs(accounts.thirdSession.cookie);
      assert.deepEqual(entryIds(bundle), [thirdActive.id]);

      // A read share opens reads (including the unscoped export of readable
      // entries) but never the explicit-project export `export` action.
      const share = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      bundle = await exportAs(accounts.other.cookie, '?includeDeleted=1');
      assert.deepEqual(entryIds(bundle), [ownerActive.id, ownerProposed.id, secondActive.id, secondApproved.id].sort(),
        'read share adds the shared project active rows to the unscoped filtered export');
      assert.equal(JSON.stringify(bundle).includes(nullGlobal.id), false);
      assert.equal(JSON.stringify(bundle).includes(thirdActive.id), false);
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/memory/export?projectId=${ownerProject}`, accounts.other.cookie), 'read share explicit export');
      await revokeShare(runtime, accounts.owner.cookie, share.id);
      bundle = await exportAs(accounts.other.cookie);
      assert.deepEqual(entryIds(bundle), [secondActive.id, secondApproved.id].sort(), 'revoke removes the shared entries immediately');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Signed-out memory routes are 401; the auth-unconfigured legacy runtime is
//    byte-for-byte the old single-owner service path (no filtering).
// ---------------------------------------------------------------------------

test('V6.4 memory scope: signed-out routes are 401 and the legacy unconfigured runtime is unchanged', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      await prepareAccounts(runtime);
      const routes = [
        ['GET', '/api/v1/memory'],
        ['GET', '/api/v1/memory/summary'],
        ['GET', '/api/v1/memory/summary?projectId=missing'],
        ['GET', '/api/v1/memory/resolve?projectId=missing'],
        ['GET', '/api/v1/memory/retrieve?projectId=missing&q=x'],
        ['GET', '/api/v1/memory/export'],
        ['GET', '/api/v1/memory/export?projectId=missing'],
        ['GET', '/api/v1/memory/missing'],
        ['GET', '/api/v1/memory/missing/versions'],
        ['POST', '/api/v1/memory'],
        ['POST', '/api/v1/memory/import'],
        ['PATCH', '/api/v1/memory/missing'],
        ['POST', '/api/v1/memory/missing/approve'],
        ['POST', '/api/v1/memory/missing/reject'],
        ['POST', '/api/v1/memory/missing/delete'],
      ];
      for (const [method, path] of routes) {
        const init = { method, headers: {} };
        if (method !== 'GET') { init.headers['content-type'] = 'application/json'; init.body = '{}'; }
        const res = await runtime.app.request(`http://localhost${path}`, init);
        assert.equal(res.status, 401, `${method} ${path} without a session must be 401`);
      }
    });
  } finally { await provider.close(); }

  const temp = tempDatabase('shall-v64-memory-scope-legacy-');
  try {
    await withAuthEnv({}, async () => {
      const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
      try {
        const db = runtime.db;
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70, 'migrations through 0067');
        assert.ok(db.prepare("SELECT version FROM schema_migrations WHERE version = '0066_v64_template_ownership'").get(), '0066 recorded');
        db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run('p_w185_legacy', runtime.bootstrap.workspaceId, 'W185 Legacy Project', 'greenfield', 'active');
        db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run('p_w185_legacy_other', runtime.bootstrap.workspaceId, 'W185 Legacy Other Project', 'greenfield', 'active');

        const createdRes = await runtime.app.request('http://localhost/api/v1/memory', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: 'p_w185_legacy', scope: 'project', title: 'Legacy API create',
            content: 'legacy api content', createdBy: 'legacy-body' }),
        });
        assert.equal(createdRes.status, 201, await createdRes.clone().text());
        const created = await createdRes.json();
        assert.equal(created.createdBy, 'legacy-body', 'legacy body createdBy is preserved');
        assert.equal(created.status, 'proposed');

        const otherMemory = runtime.memory.create({ projectId: 'p_w185_legacy_other', scope: 'project', title: 'Legacy other', content: 'legacy other content', createdBy: 'owner' });
        const globalMemory = runtime.memory.create({ projectId: null, scope: 'global_engineering', title: 'Legacy global', content: 'legacy global content', createdBy: 'owner' });
        const personalMemory = runtime.memory.create({ projectId: null, scope: 'personal', title: 'Legacy personal', content: 'legacy personal content', createdBy: 'owner' });

        const listRes = await runtime.app.request('http://localhost/api/v1/memory?includeDeleted=1');
        assert.equal(listRes.status, 200);
        const listIds = (await listRes.json()).memories.map((memory) => memory.id);
        assert.ok(listIds.includes(created.id));
        assert.ok(listIds.includes(otherMemory.id), 'legacy unscoped list still returns every project');
        assert.ok(listIds.includes(globalMemory.id), 'legacy list still returns NULL-project rows');
        assert.ok(listIds.includes(personalMemory.id));

        const resolveRes = await runtime.app.request('http://localhost/api/v1/memory/resolve?projectId=p_w185_legacy');
        assert.equal(resolveRes.status, 200);
        assert.ok((await resolveRes.json()).memories.some((memory) => memory.id === globalMemory.id),
          'legacy resolve still includes global_engineering NULL-project rows');

        const retrieveRes = await runtime.app.request('http://localhost/api/v1/memory/retrieve?projectId=p_w185_legacy&q=legacy%20global');
        assert.equal(retrieveRes.status, 200);
        const retrieved = await retrieveRes.json();
        assert.ok(retrieved.results.some((memory) => memory.id === globalMemory.id),
          'legacy retrieve still searches NULL-project global rows');

        const summaryRes = await runtime.app.request('http://localhost/api/v1/memory/summary');
        assert.equal(summaryRes.status, 200);
        assert.equal((await summaryRes.json()).total, 4, 'legacy unscoped summary still counts every scope/project');

        const exportRes = await runtime.app.request('http://localhost/api/v1/memory/export');
        assert.equal(exportRes.status, 200);
        const bundle = await exportRes.json();
        assert.deepEqual(bundle.entries.map((entry) => entry.id).sort(),
          [created.id, otherMemory.id, globalMemory.id, personalMemory.id].sort(),
          'legacy unscoped export is still the unfiltered service bundle');
        assert.doesNotThrow(() => runtime.memory.importBundle(bundle, { dryRun: true }));

        const patchRes = await runtime.app.request(`http://localhost/api/v1/memory/${created.id}`, {
          method: 'PATCH', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: 'legacy edited content', actor: 'legacy-editor' }),
        });
        assert.equal(patchRes.status, 200);
        const patched = await patchRes.json();
        assert.equal(patched.content, 'legacy edited content');
        assert.equal(patched.versions.at(-1).changedBy, 'legacy-editor', 'legacy body actor is preserved');
      } finally { runtime.db.close(); }
    });
  } finally { temp.cleanup(); }
});

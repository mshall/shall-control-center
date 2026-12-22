// V6.4 A05 follow-up — remaining owner-only families after w104, two-account
// loopback-IdP tests on real temp SQLite migrations.
//
// Real auth-gated createApp + real temp SQLite migrations (through 0064) with
// four session principals signed in through the multi-signal loopback test IdP:
//   A = instance owner account (linked to bootstrap.owner)
//   B = second org_owner in its own organization (same tenant)
//   C = org_admin in A's organization (role boundary, never a superuser)
//   D = org_owner in a different tenant (cross-tenant id guess must 404)
//
// Families covered: permissions audit/status/proposals (filter-before-LIMIT),
// flow mutations + timeline/collab, knowledge, smart specs, design studio,
// agent handoffs, context-handoffs, builtin template exports, outcome
// economics (cost action, explicit project), game role catalogue. Families
// that still have no safe ownership column are asserted fail-closed and are
// documented in docs/implementation/workstreams/v64-isolation-remain.md.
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
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w120test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w120-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43104/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-10401', email: 'w120-owner@example.invalid', email_verified: true,
  name: 'W120 Owner', picture: 'https://example.invalid/w120-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-10402', email: 'w120-second@example.invalid', email_verified: true,
  name: 'W120 Second', picture: 'https://example.invalid/w120-second.png',
});
const ADMIN_USER = Object.freeze({
  sub: 'google-sub-admin-10403', email: 'w120-admin@example.invalid', email_verified: true,
  name: 'W120 Admin', picture: 'https://example.invalid/w120-admin.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-third-10404', email: 'w120-third@example.invalid', email_verified: true,
  name: 'W120 Third', picture: 'https://example.invalid/w120-third.png',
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-isolation-remain-'));
  return {
    dir,
    dbPath: join(dir, 'isolation-remain.sqlite'),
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
      verifiedAt: new Date().toISOString(), method: 'w120-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w120-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w120-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w120_second';
  const userId = 'u_w120_second_owner';
  const workspaceId = 'w_w120_second';
  const projectId = 'p_w120_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W120 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W120 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W120 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W120 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// org_admin membership in the OWNER's organization: w58 grants read/write/
// approve/export there, but never cost, share or another user's device.
function createAdminAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  const userId = 'u_w120_admin';
  // Created as a legacy org_owner only long enough to pass the existing
  // AccountMigration owner-proof link; prepareAccounts() then demotes the
  // legacy + normalized membership to org_admin before any sign-in.
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, ADMIN_USER.email, 'W120 Admin', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  return { orgId, userId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w120_third_tenant';
  const orgId = 'o_w120_third';
  const userId = 'u_w120_third_owner';
  const workspaceId = 'w_w120_third';
  const projectId = 'p_w120_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w120-third', 'W120 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W120 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W120 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W120 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W120 Third Project', 'greenfield', 'active');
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
  const projectId = 'p_w120_owner';
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, runtime.bootstrap.workspaceId, 'W120 Owner Project', 'greenfield', 'active');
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

async function createShare(runtime, cookie, body) {
  const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
  assert.equal(res.status, 201, `share create failed: ${await res.clone().text()}`);
  return (await res.json()).share;
}

async function revokeShare(runtime, cookie, shareId) {
  const res = await requestWithCookie(runtime.app, 'POST',
    `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, { cookie, body: { reason: 'w120 test replace' } });
  assert.equal(res.status, 200, await res.clone().text());
}

function seedWorkItem(runtime, { id, projectId, stage = 'backlog' }) {
  runtime.db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, 'task', `W120 ${id}`, 'W120 synthetic work item', '[]', 'medium', stage, 'internal');
}

// ---------------------------------------------------------------------------
// 1. Permissions audit/status/proposals: own principal only, explicit project
//    read, and the SQL LIMIT runs AFTER the user + project predicates.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: permissions audit is filtered before LIMIT and only exposes the caller\'s own rows', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;
      const ownerUserId = runtime.bootstrap.owner.id;
      const secondUserId = accounts.second.userId;
      const createdAt = '2026-01-01T00:00:00.000Z';
      const expiresAt = '2999-01-01T00:00:00.000Z';

      const insertGrant = db.prepare(`INSERT INTO permission_grants
        (id,user_id,project_id,mode,scope_type,scope_id,ttl_seconds,metadata_json,created_at,expires_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      insertGrant.run('pg_w120_second', secondUserId, secondProject, 'full_admin', 'session', null, 3600, '{}', createdAt, expiresAt);
      insertGrant.run('pg_w120_owner', ownerUserId, ownerProject, 'full_admin', 'session', null, 3600, '{}', createdAt, expiresAt);

      const insertEvent = db.prepare(`INSERT INTO permission_events
        (id,grant_id,user_id,event_type,detail_json,created_at) VALUES (?,?,?,?,?,?)`);
      insertEvent.run('pe_w120_second_grant', 'pg_w120_second', secondUserId, 'grant_created',
        JSON.stringify({ projectId: secondProject }), '2026-01-01T00:00:01.000Z');
      insertEvent.run('pe_w120_second_detail', null, secondUserId, 'manual_proposal_created',
        JSON.stringify({ projectId: secondProject }), '2026-01-01T00:00:02.000Z');
      insertEvent.run('pe_w120_second_other_project', null, secondUserId, 'grant_created',
        JSON.stringify({ projectId: ownerProject }), '2026-01-01T00:00:03.000Z');
      for (let i = 1; i <= 3; i += 1) {
        insertEvent.run(`pe_w120_owner_${i}`, 'pg_w120_owner', ownerUserId, 'grant_created',
          JSON.stringify({ projectId: ownerProject }), `2026-03-0${i}T00:00:00.000Z`);
      }

      // A newer owner event must never consume the caller's limit=1 slot.
      const limited = await getWithCookie(runtime.app,
        `/api/v1/permissions/audit?projectId=${secondProject}&limit=1`, accounts.other.cookie);
      assert.equal(limited.status, 200, await limited.clone().text());
      const limitedBody = await limited.json();
      assert.equal(limitedBody.events.length, 1, 'limit applies after the access predicates');
      assert.equal(limitedBody.events[0].id, 'pe_w120_second_detail');

      const all = await getWithCookie(runtime.app,
        `/api/v1/permissions/audit?projectId=${secondProject}&limit=100`, accounts.other.cookie);
      assert.equal(all.status, 200);
      const allEvents = (await all.json()).events;
      assert.deepEqual(allEvents.map((event) => event.id),
        ['pe_w120_second_detail', 'pe_w120_second_grant']);
      assert.ok(allEvents.every((event) => event.userId === secondUserId), 'only the session user\'s rows are listed');
      assert.equal(allEvents.some((event) => event.id.startsWith('pe_w120_owner')), false);
      assert.equal(allEvents.some((event) => event.id === 'pe_w120_second_other_project'), false,
        'an own event whose project predicate names another project is excluded before LIMIT');

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/permissions/audit?projectId=${ownerProject}`, accounts.other.cookie),
      'B permissions audit of A project');

      const ownerAudit = await getWithCookie(runtime.app,
        `/api/v1/permissions/audit?projectId=${ownerProject}&limit=2`, accounts.owner.cookie);
      assert.equal(ownerAudit.status, 200);
      assert.deepEqual((await ownerAudit.json()).events.map((event) => event.id),
        ['pe_w120_owner_3', 'pe_w120_owner_2']);

      // status returns only the caller's own active grants in an authorized project.
      const status = await getWithCookie(runtime.app,
        `/api/v1/permissions/status?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(status.status, 200, await status.clone().text());
      assert.deepEqual((await status.json()).activeGrants.map((grant) => grant.id), ['pg_w120_second']);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/permissions/status?projectId=${ownerProject}`, accounts.other.cookie),
      'B permission status of A project');

      // Proposals are scoped to the verified session user; decide needs approve.
      const insertProposal = db.prepare(`INSERT INTO permission_proposals
        (id,user_id,project_id,requested_mode,payload_json,state,created_at,expires_at) VALUES (?,?,?,?,?,?,?,?)`);
      insertProposal.run('pp_w120_second', secondUserId, secondProject, 'execute', '{}', 'pending', createdAt, expiresAt);
      insertProposal.run('pp_w120_owner', ownerUserId, ownerProject, 'execute', '{}', 'pending', createdAt, expiresAt);
      const proposals = await getWithCookie(runtime.app, '/api/v1/permission-proposals', accounts.other.cookie);
      assert.equal(proposals.status, 200, await proposals.clone().text());
      assert.deepEqual((await proposals.json()).proposals.map((proposal) => proposal.id), ['pp_w120_second']);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/permission-proposals/pp_w120_owner', accounts.other.cookie), 'B get A proposal');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        '/api/v1/permission-proposals/pp_w120_owner/decide',
        { cookie: accounts.other.cookie, body: { decision: 'reject' } }), 'B decide A proposal');
      const decided = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/permission-proposals/pp_w120_second/decide',
        { cookie: accounts.other.cookie, body: { decision: 'reject' } });
      assert.equal(decided.status, 200, await decided.clone().text());
      assert.equal((await decided.json()).proposal.decidedBy, secondUserId, 'decidedBy is the verified session user');

      // Granting Full Admin Access stays owner-only (no w58 action delegates it).
      const grantDenied = await requestWithCookie(runtime.app, 'POST', '/api/v1/permissions/grants',
        { cookie: accounts.other.cookie, body: { projectId: secondProject } });
      assert.equal(grantDenied.status, 403);
      assert.equal((await grantDenied.json()).code, 'authz/route-not-wired');
      // V6.4 A05 last slice: the unscoped permission audit now lists only the
      // verified session user's own rows (the service filters user_id in SQL
      // before LIMIT); it never exposes the owner's events.
      const unscoped = await getWithCookie(runtime.app, '/api/v1/permissions/audit', accounts.other.cookie);
      assert.equal(unscoped.status, 200, await unscoped.clone().text());
      const unscopedEvents = (await unscoped.json()).events;
      assert.ok(unscopedEvents.every((event) => event.userId === secondUserId));
      const unscopedIds = unscopedEvents.map((event) => event.id);
      for (const id of ['pe_w120_second_other_project', 'pe_w120_second_detail', 'pe_w120_second_grant']) {
        assert.ok(unscopedIds.includes(id), `unscoped audit includes own event ${id}`);
      }
      assert.equal(unscopedIds.some((id) => id.startsWith('pe_w120_owner')), false,
        'unscoped audit never returns the owner\'s events');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Flow mutations: explicit project write (delete for soft delete), the
//    item must belong to that project, read share cannot mutate, write share can.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: flow mutations require project write on the explicit project and read shares cannot mutate', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;
      seedWorkItem(runtime, { id: 'wi_w120_owner', projectId: ownerProject });
      seedWorkItem(runtime, { id: 'wi_w120_second', projectId: secondProject });

      const ownTransition = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_second/transition',
        { cookie: accounts.other.cookie, body: { projectId: secondProject, to: 'refinement' } });
      assert.equal(ownTransition.status, 200, await ownTransition.clone().text());
      assert.equal((await ownTransition.json()).changed, true);
      assert.equal(db.prepare('SELECT stage FROM work_items WHERE id = ?').get('wi_w120_second').stage, 'refinement');
      const actorRow = db.prepare('SELECT actor FROM stage_transitions WHERE work_item_id = ? ORDER BY ts DESC LIMIT 1')
        .get('wi_w120_second');
      assert.equal(actorRow.actor, accounts.second.userId, 'transition actor is the verified session user');

      for (const [suffix, body] of [
        ['transition', { to: 'refinement' }],
        ['delete', {}],
        ['assign', { agentId: 'agent_w120' }],
        ['route', {}],
        ['route-role', { role: 'engineer' }],
        ['decompose', {}],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
          `/api/v1/flow/wi_w120_owner/${suffix}`,
          { cookie: accounts.other.cookie, body: { projectId: ownerProject, ...body } }),
        `B flow ${suffix} on A item`);
      }
      assert.equal(db.prepare('SELECT deleted_at FROM work_items WHERE id = ?').get('wi_w120_owner')?.deleted_at, null);

      // projectId is only the scope claim; the handler still requires the item in it.
      const crossItem = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_owner/transition',
        { cookie: accounts.other.cookie, body: { projectId: secondProject, to: 'refinement' } });
      assert.equal(crossItem.status, 404);
      assert.equal(db.prepare('SELECT stage FROM work_items WHERE id = ?').get('wi_w120_owner').stage, 'backlog');

      const deleted = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_second/delete',
        { cookie: accounts.other.cookie, body: { projectId: secondProject } });
      assert.equal(deleted.status, 200, await deleted.clone().text());
      assert.equal((await deleted.json()).deleted, true);
      const restored = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_second/restore',
        { cookie: accounts.other.cookie, body: { projectId: secondProject } });
      assert.equal(restored.status, 200, await restored.clone().text());
      assert.equal((await restored.json()).restored, true);

      // timeline + collaboration events share the same project parent.
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/flow/wi_w120_second/timeline?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/flow/wi_w120_owner/timeline?projectId=${ownerProject}`, accounts.other.cookie),
      'B timeline of A item');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/collab/events',
        { cookie: accounts.other.cookie, body: { projectId: ownerProject, type: 'TASK_CREATED', actorKind: 'human' } }),
      'B collab event on A project');
      const ownEvent = await requestWithCookie(runtime.app, 'POST', '/api/v1/collab/events',
        { cookie: accounts.other.cookie,
          body: { projectId: secondProject, type: 'TASK_CREATED', actorKind: 'human', workItemId: 'wi_w120_second' } });
      assert.equal(ownEvent.status, 201, await ownEvent.clone().text());

      // A read-only share allows the board read but never the mutation.
      const readShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      const sharedBoard = await getWithCookie(runtime.app,
        `/api/v1/flow/board?projectId=${ownerProject}`, accounts.other.cookie);
      assert.equal(sharedBoard.status, 200, await sharedBoard.clone().text());
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_owner/transition',
        { cookie: accounts.other.cookie, body: { projectId: ownerProject, to: 'refinement' } }),
      'B mutates A item with a read-only share');
      await revokeShare(runtime, accounts.owner.cookie, readShare.id);

      // An explicit write share allows the write mutation on that project only...
      const writeShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read', 'write'],
      });
      const sharedTransition = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_owner/transition',
        { cookie: accounts.other.cookie, body: { projectId: ownerProject, to: 'refinement' } });
      assert.equal(sharedTransition.status, 200, await sharedTransition.clone().text());
      assert.equal(db.prepare('SELECT stage FROM work_items WHERE id = ?').get('wi_w120_owner').stage, 'refinement');
      // ...and does not imply delete.
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_owner/delete',
        { cookie: accounts.other.cookie, body: { projectId: ownerProject } }),
      'write share cannot delete a flow item');
      await revokeShare(runtime, accounts.owner.cookie, writeShare.id);

      // Cross-tenant is the same authz denial.
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        '/api/v1/flow/wi_w120_owner/transition',
        { cookie: accounts.thirdSession.cookie, body: { projectId: ownerProject, to: 'refinement' } }),
      'D transitions A item');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Knowledge: explicit project read/write/delete on every route, edits
//    attribute to the verified session user, foreign record ids stay scoped.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: knowledge routes require the owning project and attribute edits to the session user', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const createdB = await requestWithCookie(runtime.app, 'POST', '/api/v1/knowledge', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, category: 'architecture', content: 'W120 second-account knowledge body' },
      });
      assert.equal(createdB.status, 201, await createdB.clone().text());
      const recB = await createdB.json();
      assert.ok(recB.id);
      const createdA = await requestWithCookie(runtime.app, 'POST', '/api/v1/knowledge', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, category: 'architecture', content: 'W120 owner knowledge body' },
      });
      assert.equal(createdA.status, 201, await createdA.clone().text());
      const recA = await createdA.json();
      const ownerCountBefore = db.prepare('SELECT COUNT(*) AS n FROM knowledge_records WHERE project_id = ?').get(ownerProject).n;

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/knowledge', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, category: 'architecture', content: 'w120 injected knowledge' },
      }), 'B knowledge create in A project');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM knowledge_records WHERE project_id = ?').get(ownerProject).n,
        ownerCountBefore, 'denied knowledge create inserted no row');

      const listB = await getWithCookie(runtime.app, `/api/v1/knowledge?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(listB.status, 200, await listB.clone().text());
      const recordsB = (await listB.json()).records;
      assert.ok(recordsB.some((record) => record.id === recB.id));
      assert.equal(recordsB.some((record) => record.id === recA.id), false);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge?projectId=${ownerProject}`, accounts.other.cookie), 'B knowledge list of A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge/${recA.id}?projectId=${ownerProject}`, accounts.other.cookie),
      'B knowledge record of A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/${recB.id}?projectId=${secondProject}`, accounts.other.cookie)).status, 200);

      // An own projectId cannot retarget A's record: the handler owns the
      // record by project and refuses; nothing changes.
      const spoofed = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${recA.id}`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, content: 'w120 overwritten' },
      });
      assert.ok(spoofed.status >= 400 && spoofed.status < 500,
        `foreign knowledge record must not be edited: ${spoofed.status}`);
      assert.equal(db.prepare('SELECT content FROM knowledge_records WHERE id = ?').get(recA.id).content,
        'W120 owner knowledge body');

      const patched = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${recB.id}`, {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, content: 'W120 second-account knowledge edited' },
      });
      assert.equal(patched.status, 200, await patched.clone().text());
      const readBack = await getWithCookie(runtime.app,
        `/api/v1/knowledge/${recB.id}?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(readBack.status, 200);
      assert.equal((await readBack.json()).updatedBy, accounts.second.userId,
        'knowledge edits attribute to the verified session user');
      // A body-supplied changedBy cannot override the session identity.
      await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${recB.id}`, {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, content: 'W120 second-account knowledge edited again', changedBy: 'owner' },
      });
      const readBack2 = await getWithCookie(runtime.app,
        `/api/v1/knowledge/${recB.id}?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal((await readBack2.json()).updatedBy, accounts.second.userId,
        'changedBy from the request body is ignored for a session');

      const pinned = await requestWithCookie(runtime.app, 'POST', `/api/v1/knowledge/${recB.id}/pin`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject },
      });
      assert.equal(pinned.status, 200, await pinned.clone().text());
      const deleted = await requestWithCookie(runtime.app, 'POST', `/api/v1/knowledge/${recB.id}/delete`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, reason: 'w120 test delete' },
      });
      assert.equal(deleted.status, 200, await deleted.clone().text());
      const restored = await requestWithCookie(runtime.app, 'POST', `/api/v1/knowledge/${recB.id}/restore`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject },
      });
      assert.equal(restored.status, 200, await restored.clone().text());
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/${recB.id}/versions?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge/coverage?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge/coverage?projectId=${ownerProject}`, accounts.other.cookie),
      'B knowledge coverage of A project');
      assert.equal((await getWithCookie(runtime.app, '/api/v1/knowledge/categories', accounts.other.cookie)).status, 200);

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/knowledge?projectId=${secondProject}`, accounts.thirdSession.cookie),
      'D knowledge list of B project');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/knowledge/${recB.id}/delete`, {
        cookie: accounts.thirdSession.cookie, body: { projectId: secondProject },
      }), 'D deletes B knowledge');

      // A read-only share can read the list but cannot delete; write share can
      // edit but soft delete still needs the separate delete action.
      const readShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/knowledge?projectId=${ownerProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${recA.id}`, {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, content: 'w120 share edit attempt' },
      }), 'read share edits knowledge');
      await revokeShare(runtime, accounts.owner.cookie, readShare.id);
      const writeShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read', 'write'],
      });
      const sharedPatch = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${recA.id}`, {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, content: 'W120 shared knowledge edit' },
      });
      assert.equal(sharedPatch.status, 200, await sharedPatch.clone().text());
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/knowledge/${recA.id}/delete`, {
        cookie: accounts.other.cookie, body: { projectId: ownerProject },
      }), 'write share cannot delete knowledge (needs delete action)');
      await revokeShare(runtime, accounts.owner.cookie, writeShare.id);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Smart specs: explicit project read/write, unscoped list filtered before
//    its LIMIT 300, and APPROVE through w58 project `approve` for a non-owner
//    (org_owner B), recorded with B's verified user id.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: spec routes are project-authorized, the unscoped list is filtered before LIMIT, APPROVE needs project approve', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;

      const createB = await requestWithCookie(runtime.app, 'POST', '/api/v1/specs', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, title: 'W120 B spec', idea: 'W120 second spec idea',
          requirements: [{ key: 'R1', wording: 'W120 requirement', classification: 'owner_requested' }] },
      });
      assert.equal(createB.status, 201, await createB.clone().text());
      const specB = await createB.json();
      assert.equal(specB.createdBy, accounts.second.userId, 'spec create attributes to the verified session user');
      const createA = await requestWithCookie(runtime.app, 'POST', '/api/v1/specs', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, title: 'W120 A spec', idea: 'W120 owner spec idea',
          requirements: [{ key: 'R1', wording: 'W120 requirement', classification: 'owner_requested' }] },
      });
      assert.equal(createA.status, 201, await createA.clone().text());
      const specA = await createA.json();
      assert.equal(specA.createdBy, 'owner', 'instance owner keeps the legacy owner sentinel the service expects');

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/specs', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, title: 'x', idea: 'y' },
      }), 'B spec create in A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/specs?projectId=${ownerProject}`, accounts.other.cookie), 'B spec list of A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/specs/${specA.id}`, accounts.other.cookie), 'B spec of A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/specs/${specA.id}/versions`, accounts.other.cookie), 'B spec versions of A project');
      assert.equal((await getWithCookie(runtime.app, `/api/v1/specs/${specB.id}`, accounts.other.cookie)).status, 200);

      // 301 newer rows in A's project: the unscoped session list must still
      // return B's spec because filtering happens before the service's LIMIT.
      const insertSpec = db.prepare('INSERT INTO specifications (id, project_id, title, idea, updated_at) VALUES (?,?,?,?,?)');
      for (let i = 0; i < 301; i += 1) {
        insertSpec.run(`spec_w120_a_bulk_${i}`, ownerProject, `W120 bulk ${i}`, 'bulk idea',
          `2999-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`);
      }
      const unscoped = await getWithCookie(runtime.app, '/api/v1/specs', accounts.other.cookie);
      assert.equal(unscoped.status, 200, await unscoped.clone().text());
      const unscopedSpecs = (await unscoped.json()).specs;
      assert.ok(unscopedSpecs.some((spec) => spec.id === specB.id), 'B\'s spec survives the global LIMIT 300');
      assert.equal(unscopedSpecs.some((spec) => spec.id === specA.id), false);
      assert.equal(unscopedSpecs.some((spec) => spec.id.startsWith('spec_w120_a_bulk_')), false);
      assert.equal(unscopedSpecs.length, 1);

      const patchOwn = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/specs/${specB.id}`, {
        cookie: accounts.other.cookie, body: { title: 'W120 B spec edited' },
      });
      assert.equal(patchOwn.status, 200, await patchOwn.clone().text());
      assert.equal((await patchOwn.json()).title, 'W120 B spec edited');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'PATCH', `/api/v1/specs/${specA.id}`, {
        cookie: accounts.other.cookie, body: { title: 'w120 hijack' },
      }), 'B patches A spec');
      // A spoofed own projectId cannot edit A's spec.
      const spoof = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/specs/${specA.id}`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, title: 'w120 spoof' },
      });
      assert.equal(spoof.status, 404);
      assert.equal(db.prepare('SELECT title FROM specifications WHERE id = ?').get(specA.id).title, 'W120 A spec');

      // B: DRAFT -> REVIEW (write), then APPROVE is allowed because B is
      // org_owner and holds w58 project `approve` on its own project.
      const review = await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${specB.id}/transition`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, to: 'REVIEW' },
      });
      assert.equal(review.status, 200, await review.clone().text());
      assert.equal((await review.json()).status, 'REVIEW');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${specA.id}/transition`, {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, to: 'REVIEW' },
      }), 'B transitions A spec');
      const approveOwn = await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${specB.id}/transition`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, to: 'APPROVE' },
      });
      assert.equal(approveOwn.status, 200, await approveOwn.clone().text());
      const approvedB = await approveOwn.json();
      assert.equal(approvedB.status, 'APPROVE');
      assert.equal(approvedB.approvedBy, accounts.second.userId);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/specs/${specB.id}`, accounts.other.cookie)).status, 200);

      // The instance owner keeps the legacy APPROVE path working.
      const ownerReview = await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${specA.id}/transition`, {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject, to: 'REVIEW' },
      });
      assert.equal(ownerReview.status, 200, await ownerReview.clone().text());
      const ownerApprove = await requestWithCookie(runtime.app, 'POST', `/api/v1/specs/${specA.id}/transition`, {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject, to: 'APPROVE' },
      });
      assert.equal(ownerApprove.status, 200, await ownerApprove.clone().text());
      assert.equal((await ownerApprove.json()).status, 'APPROVE');

      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/specs/${specB.id}`, accounts.thirdSession.cookie),
        'D spec of B project');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Design studio: every route resolves its system/component/annotation row
//    to project_id and needs the matching project action (approve for approve).
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: design studio routes are authorized through their owning project', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      const createdB = await requestWithCookie(runtime.app, 'POST', '/api/v1/design/systems', {
        cookie: accounts.other.cookie, body: { projectId: secondProject, name: 'W120 B Design System' },
      });
      assert.equal(createdB.status, 201, await createdB.clone().text());
      const dsB = await createdB.json();
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/design/systems', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, name: 'W120 injected DS' },
      }), 'B design system create in A project');
      const createdA = await requestWithCookie(runtime.app, 'POST', '/api/v1/design/systems', {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject, name: 'W120 A Design System' },
      });
      assert.equal(createdA.status, 201, await createdA.clone().text());
      const dsA = await createdA.json();

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/design/systems?projectId=${ownerProject}`, accounts.other.cookie),
      'B design systems list of A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsA.id}`, accounts.other.cookie), 'B design system of A project');
      assert.equal((await getWithCookie(runtime.app, `/api/v1/design/systems?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/design/systems/${dsB.id}`, accounts.other.cookie)).status, 200);

      const tokenRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/systems/${dsB.id}/tokens`, {
        cookie: accounts.other.cookie, body: { tokenType: 'color', name: 'w120-brand', value: '#112233' },
      });
      assert.equal(tokenRes.status, 201, await tokenRes.clone().text());
      const compRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/systems/${dsB.id}/components`, {
        cookie: accounts.other.cookie, body: { name: 'W120 Button', accessibilityNotes: 'focus ring', rtlNotes: 'mirror' },
      });
      assert.equal(compRes.status, 201, await compRes.clone().text());
      const dsBWithComp = await compRes.json();
      const compB = dsBWithComp.components.find((component) => component.name === 'W120 Button');
      assert.ok(compB);
      const annRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/systems/${dsB.id}/annotations`, {
        cookie: accounts.other.cookie, body: { comment: 'W120 annotation', pageUrl: 'https://example.invalid' },
      });
      assert.equal(annRes.status, 201, await annRes.clone().text());
      const dsBWithAnn = await annRes.json();
      const annB = dsBWithAnn.annotations.find((annotation) => annotation.comment === 'W120 annotation');
      assert.ok(annB);

      // Mutations on the owner's system are denied through the row's project.
      for (const [pathSuffix, body] of [
        ['tokens', { tokenType: 'color', name: 'w120-hijack', value: '#000000' }],
        ['components', { name: 'W120 Hijack Button' }],
        ['annotations', { comment: 'w120 hijack annotation' }],
        ['approve', {}],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
          `/api/v1/design/systems/${dsA.id}/${pathSuffix}`,
          { cookie: accounts.other.cookie, body }),
        `B design ${pathSuffix} on A system`);
      }
      await requestWithCookie(runtime.app, 'POST', `/api/v1/design/systems/${dsA.id}/components`, {
        cookie: accounts.owner.cookie, body: { name: 'W120 Owner Button' },
      }).then(async (res) => {
        assert.equal(res.status, 201, await res.clone().text());
      });
      const dsAWithComp = await (await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsA.id}`, accounts.owner.cookie)).json();
      const compA = dsAWithComp.components.find((component) => component.name === 'W120 Owner Button');
      assert.ok(compA);
      const annARes = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/systems/${dsA.id}/annotations`, {
        cookie: accounts.owner.cookie, body: { comment: 'W120 owner annotation' },
      });
      assert.equal(annARes.status, 201, await annARes.clone().text());
      const annA = (await annARes.json()).annotations.find((annotation) => annotation.comment === 'W120 owner annotation');
      assert.ok(annA);

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/design/components/${compA.id}/update`, {
        cookie: accounts.other.cookie, body: { status: 'implemented' },
      }), 'B updates A component');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/design/annotations/${annA.id}/status`, {
        cookie: accounts.other.cookie, body: { status: 'accepted' },
      }), 'B updates A annotation');
      const compUpdate = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/components/${compB.id}/update`, {
        cookie: accounts.other.cookie, body: { status: 'implemented' },
      });
      assert.equal(compUpdate.status, 200, await compUpdate.clone().text());
      const annUpdate = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/annotations/${annB.id}/status`, {
        cookie: accounts.other.cookie, body: { status: 'accepted' },
      });
      assert.equal(annUpdate.status, 200, await annUpdate.clone().text());
      const approveOwn = await requestWithCookie(runtime.app, 'POST', `/api/v1/design/systems/${dsB.id}/approve`, {
        cookie: accounts.other.cookie, body: {},
      });
      assert.equal(approveOwn.status, 200, await approveOwn.clone().text());
      assert.equal((await approveOwn.json()).status, 'approved');

      // Reads and exports through the same project parent.
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsB.id}/tokens/export`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsB.id}/tokens/css`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsB.id}/tokens/contrast`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsB.id}/tokens/diff?against=${dsB.id}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsB.id}/tokens/diff?against=${dsA.id}`, accounts.other.cookie),
      'B token diff against A design system');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsA.id}/tokens/export`, accounts.other.cookie),
      'B export of A design tokens');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/design/systems/${dsB.id}`, accounts.thirdSession.cookie), 'D design system of B project');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Agent handoffs (agent_handoffs.project_id) and context handoff packages
//    (handoff_packages.project_id): explicit project gate + unscoped list
//    merged from readable projects before LIMIT 200.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: agent handoffs and context-handoffs are project-authorized and list-filtered before LIMIT', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const db = runtime.db;
      db.prepare(`INSERT OR IGNORE INTO agent_integrations
        (agent_key, display_name, vendor, installed, enabled, selected) VALUES ('deepseek','DeepSeek Harness','deepseek',1,1,1)`).run();
      db.prepare("UPDATE agent_integrations SET installed = 1, enabled = 1, selected = 1 WHERE agent_key = 'deepseek'").run();

      const createB = await requestWithCookie(runtime.app, 'POST', '/api/v1/handoffs', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, agentKey: 'deepseek', promptText: 'W120 second handoff task' },
      });
      assert.equal(createB.status, 201, await createB.clone().text());
      const handoffB = await createB.json();
      const createB2 = await requestWithCookie(runtime.app, 'POST', '/api/v1/handoffs', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, agentKey: 'deepseek', promptText: 'W120 second import task' },
      });
      assert.equal(createB2.status, 201, await createB2.clone().text());
      const handoffB2 = await createB2.json();
      const createA = await requestWithCookie(runtime.app, 'POST', '/api/v1/handoffs', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, agentKey: 'deepseek', promptText: 'W120 owner handoff task' },
      });
      assert.equal(createA.status, 201, await createA.clone().text());
      const handoffA = await createA.json();

      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/handoffs', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, agentKey: 'deepseek', promptText: 'w120 injected' },
      }), 'B handoff create in A project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/handoffs?projectId=${ownerProject}`, accounts.other.cookie), 'B handoff list of A project');
      const ownList = await getWithCookie(runtime.app,
        `/api/v1/handoffs?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(ownList.status, 200, await ownList.clone().text());
      const ownIds = (await ownList.json()).handoffs.map((handoff) => handoff.id);
      assert.ok(ownIds.includes(handoffB.id));
      assert.equal(ownIds.includes(handoffA.id), false);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/handoffs/${handoffA.id}?projectId=${ownerProject}`, accounts.other.cookie),
      'B handoff get of A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/handoffs/${handoffB.id}?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/handoffs/summary?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/handoffs/summary?projectId=${ownerProject}`, accounts.other.cookie),
      'B handoff summary of A project');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        `/api/v1/handoffs/${handoffA.id}/cancel`,
        { cookie: accounts.other.cookie, body: { projectId: ownerProject } }), 'B cancels A handoff');
      // Cross open must be denied at the gate (the handler would invoke macOS open).
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        `/api/v1/handoffs/${handoffA.id}/open`,
        { cookie: accounts.other.cookie, body: { projectId: ownerProject } }), 'B opens A handoff');
      const imported = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/handoffs/${handoffB2.id}/import`,
        { cookie: accounts.other.cookie, body: { projectId: secondProject, resultText: 'W120 imported result' } });
      assert.equal(imported.status, 200, await imported.clone().text());
      assert.equal((await imported.json()).status, 'imported');
      const cancelled = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/handoffs/${handoffB.id}/cancel`,
        { cookie: accounts.other.cookie, body: { projectId: secondProject } });
      assert.equal(cancelled.status, 200, await cancelled.clone().text());
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/handoffs/${handoffB2.id}/export?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/handoffs/${handoffA.id}/export?projectId=${ownerProject}`, accounts.other.cookie),
      'B exports A handoff');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/handoffs?projectId=${secondProject}`, accounts.thirdSession.cookie),
      'D handoff list of B project');

      // --- context handoff packages -------------------------------------------
      const contextB = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-handoffs', {
        cookie: accounts.other.cookie, body: { projectId: secondProject },
      });
      assert.equal(contextB.status, 201, await contextB.clone().text());
      const packageB = await contextB.json();
      assert.equal(packageB.createdBy, accounts.second.userId,
        'context handoff createdBy is the verified session user');
      const contextA = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-handoffs', {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject },
      });
      assert.equal(contextA.status, 201, await contextA.clone().text());
      const packageA = await contextA.json();
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/context-handoffs', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject },
      }), 'B context handoff in A project');

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-handoffs?projectId=${ownerProject}`, accounts.other.cookie),
      'B context handoffs of A project');
      const contextList = await getWithCookie(runtime.app, '/api/v1/context-handoffs', accounts.other.cookie);
      assert.equal(contextList.status, 200, await contextList.clone().text());
      const listedBefore = (await contextList.json()).handoffs;
      assert.ok(listedBefore.some((handoff) => handoff.id === packageB.id));
      assert.ok(listedBefore.every((handoff) => handoff.projectId === secondProject),
        'the unscoped list only contains readable projects');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-handoffs/${packageA.id}`, accounts.other.cookie), 'B context handoff of A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/context-handoffs/${packageB.id}`, accounts.other.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/context-handoffs/${packageB.id}/verify`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-handoffs/${packageA.id}/verify`, accounts.other.cookie), 'B verifies A package');
      const claimed = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/context-handoffs/${packageB.id}/claim`,
        { cookie: accounts.other.cookie, body: { agent: 'deepseek' } });
      assert.equal(claimed.status, 200, await claimed.clone().text());
      assert.equal((await claimed.json()).status, 'claimed');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        `/api/v1/context-handoffs/${packageA.id}/claim`,
        { cookie: accounts.other.cookie, body: { agent: 'deepseek' } }), 'B claims A package');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        `/api/v1/context-handoffs/${packageA.id}/revoke`,
        { cookie: accounts.other.cookie, body: { reason: 'w120 hijack' } }), 'B revokes A package');
      const revoked = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/context-handoffs/${packageB.id}/revoke`,
        { cookie: accounts.other.cookie, body: { reason: 'w120 done' } });
      assert.equal(revoked.status, 200, await revoked.clone().text());
      assert.equal((await revoked.json()).status, 'revoked');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/context-handoffs/${packageB.id}/events`, accounts.other.cookie)).status, 200);

      // 201 newer rows in A's project must not push B's package out of its
      // unscoped top-200 list: the project predicate runs before the limit.
      const insertPackage = db.prepare(`INSERT INTO handoff_packages
        (id, project_id, version, objective, package_json, package_hash, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?)`);
      for (let i = 0; i < 201; i += 1) {
        insertPackage.run(`ho_w120_a_bulk_${i}`, ownerProject, 1, `bulk ${i}`, '{}', 'w120-hash',
          `2999-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z`,
          '2999-01-01T00:00:00.000Z');
      }
      const afterBulk = await getWithCookie(runtime.app, '/api/v1/context-handoffs', accounts.other.cookie);
      assert.equal(afterBulk.status, 200, await afterBulk.clone().text());
      const afterBulkList = (await afterBulk.json()).handoffs;
      assert.ok(afterBulkList.some((handoff) => handoff.id === packageB.id),
        'B\'s package survives the global LIMIT 200');
      assert.equal(afterBulkList.some((handoff) => handoff.id === packageA.id), false);
      assert.ok(afterBulkList.every((handoff) => handoff.projectId === secondProject));
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-handoffs/${packageB.id}`, accounts.thirdSession.cookie),
      'D context handoff of B project');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 7. Templates: builtin catalogue rows are shared static guidance; custom rows
//    are scoped to their verified creator account + same-tenant org_owner /
//    org_admin (migration 0066). Outcome economics: explicit projectId in SQL
//    before LIMIT, cost action for cost-bearing data.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: builtin template exports are shared, custom templates are creator/tenant-admin scoped, outcome economics needs explicit project + cost', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      // --- templates ----------------------------------------------------------
      const builtinList = await getWithCookie(runtime.app, '/api/v1/templates', accounts.other.cookie);
      assert.equal(builtinList.status, 200, await builtinList.clone().text());
      const builtinTemplates = (await builtinList.json()).templates;
      assert.ok(builtinTemplates.length > 0);
      assert.ok(builtinTemplates.every((template) => template.builtin === true),
        'a non-owner session only sees built-in templates');
      const builtinId = builtinTemplates[0].id;
      for (const path of [
        `/api/v1/templates/${builtinId}`,
        `/api/v1/templates/${builtinId}/preview`,
        `/api/v1/templates/${builtinId}/export`,
        `/api/v1/templates/${builtinId}/scaffold`,
        `/api/v1/templates/${builtinId}/scaffold/export`,
      ]) {
        assert.equal((await getWithCookie(runtime.app, path, accounts.other.cookie)).status, 200, path);
      }
      const exported = await getWithCookie(runtime.app,
        `/api/v1/templates/${builtinId}/export`, accounts.other.cookie);
      assert.equal((await exported.json()).format, 'shall-template-v1');

      const createdCustom = await requestWithCookie(runtime.app, 'POST', '/api/v1/templates', {
        cookie: accounts.owner.cookie,
        body: { name: 'W120 Custom Template', category: 'custom', description: 'W120 synthetic',
          config: { productBrief: 'W120 synthetic brief' } },
      });
      assert.equal(createdCustom.status, 201, await createdCustom.clone().text());
      const custom = await createdCustom.json();
      const ownerTemplates = (await (await getWithCookie(runtime.app, '/api/v1/templates', accounts.owner.cookie)).json()).templates;
      assert.ok(ownerTemplates.some((template) => template.id === custom.id), 'the instance owner still sees custom templates');

      const afterCustom = await getWithCookie(runtime.app, '/api/v1/templates', accounts.other.cookie);
      assert.equal((await afterCustom.json()).templates.some((template) => template.id === custom.id), true,
        'a same-tenant org_owner is a tenant admin for the account-owned custom template');
      assert.equal((await getWithCookie(runtime.app, `/api/v1/templates/${custom.id}`, accounts.adminSession.cookie)).status, 200,
        'a same-tenant org_admin can read the account-owned custom template');
      const thirdTemplates = await getWithCookie(runtime.app, '/api/v1/templates', accounts.thirdSession.cookie);
      assert.equal((await thirdTemplates.json()).templates.some((template) => template.id === custom.id), false,
        'cross-tenant list excludes the T1 custom template');
      for (const path of [
        `/api/v1/templates/${custom.id}`,
        `/api/v1/templates/${custom.id}/preview`,
        `/api/v1/templates/${custom.id}/export`,
        `/api/v1/templates/${custom.id}/scaffold/export`,
      ]) {
        const denied = await getWithCookie(runtime.app, path, accounts.thirdSession.cookie);
        assert.equal(denied.status, 404, `${path} is hidden from a cross-tenant session`);
        assert.equal((await denied.json()).code, 'authz/not-found', path);
      }
      // owner keeps exporting the custom template
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/templates/${custom.id}/export`, accounts.owner.cookie)).status, 200);
      // A signed-in session creates its own account-owned template (0066); the
      // verified account is stamped, never a caller-supplied owner field.
      const bCreated = await requestWithCookie(runtime.app, 'POST', '/api/v1/templates', {
        cookie: accounts.other.cookie,
        body: { name: 'W120 B custom template', category: 'custom', config: { productBrief: 'x' }, createdBy: 'owner' },
      });
      assert.equal(bCreated.status, 201, await bCreated.clone().text());
      const createdB = await bCreated.json();
      assert.notEqual(createdB.createdBy, 'owner');
      const stamped = runtime.db.prepare('SELECT account_id, tenant_id FROM startup_templates WHERE id = ?').get(createdB.id);
      assert.equal(stamped.account_id, accounts.secondAccountId);
      assert.ok(stamped.tenant_id, 'the verified session tenant is stamped');

      // --- outcome economics --------------------------------------------------
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/usage?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/usage?projectId=${ownerProject}`, accounts.other.cookie),
      'B outcome usage of A project');
      const adminUsage = await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/usage?projectId=${ownerProject}`, accounts.adminSession.cookie);
      assert.equal(adminUsage.status, 403, 'org_admin has read but not cost');
      assert.equal((await adminUsage.json()).code, 'authz/forbidden');
      const unscopedUsage = await getWithCookie(runtime.app,
        '/api/v1/outcome-economics/usage', accounts.other.cookie);
      assert.equal(unscopedUsage.status, 200);
      assert.deepEqual((await unscopedUsage.json()).usage, [], 'unscoped usage is own-attributed only');

      const outcomeCreate = await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/outcomes', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, outcomeType: 'verified_feature', evidence: 'W120 outcome evidence',
          verifiedBy: 'W120 Verifier' },
      });
      assert.equal(outcomeCreate.status, 201, await outcomeCreate.clone().text());
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/outcomes', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, outcomeType: 'verified_feature', evidence: 'w120', verifiedBy: 'w120' },
      }), 'B outcome create in A project');
      const usageCreate = await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/usage', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, costClass: 'local_estimated', amountUsd: 2, evidence: 'W120 usage evidence' },
      });
      assert.equal(usageCreate.status, 201, await usageCreate.clone().text());
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/usage', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, costClass: 'local_estimated', amountUsd: 2, evidence: 'w120' },
      }), 'B usage create in A project');

      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/outcomes?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/outcomes?projectId=${ownerProject}`, accounts.other.cookie),
      'B outcomes of A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/outcomes?projectId=${ownerProject}`, accounts.adminSession.cookie)).status, 200,
      'org_admin read of outcomes is allowed (not cost-bearing)');

      const analytics = await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/analytics?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(analytics.status, 200, await analytics.clone().text());
      assert.ok((await analytics.json()).outcomes.totalVerified >= 1);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/analytics?projectId=${ownerProject}`, accounts.other.cookie),
      'B analytics of A project');
      const adminAnalytics = await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/analytics?projectId=${ownerProject}`, accounts.adminSession.cookie);
      assert.equal(adminAnalytics.status, 403);
      assert.equal((await adminAnalytics.json()).code, 'authz/forbidden');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/joins?projectId=${secondProject}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/joins?projectId=${ownerProject}`, accounts.other.cookie),
      'B joins of A project');
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/joins?projectId=${ownerProject}`, accounts.adminSession.cookie)).status, 403);

      const captured = await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/usage/capture', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, sourceKind: 'provider_usage_export', sourceReference: 'w120-ref',
          evidence: 'W120 capture evidence', currency: 'USD',
          rows: [{ lineRef: 'line-1', costClass: 'local_estimated', amount: 1, amountUsd: 1, evidence: 'W120 row evidence' }] },
      });
      assert.equal(captured.status, 201, await captured.clone().text());
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/usage/capture', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, sourceKind: 'provider_usage_export', sourceReference: 'w120-ref2',
          evidence: 'w120', currency: 'USD',
          rows: [{ lineRef: 'line-1', costClass: 'local_estimated', amount: 1, amountUsd: 1, evidence: 'w120' }] },
      }), 'B usage capture in A project');

      // A project share with read+write still does not grant the cost action.
      const writeShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read', 'write'],
      });
      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/outcomes?projectId=${ownerProject}`, accounts.other.cookie)).status, 200,
      'a read share exposes non-cost outcome rows');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/usage?projectId=${ownerProject}`, accounts.other.cookie),
      'read+write share must not grant cost usage');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/analytics?projectId=${ownerProject}`, accounts.other.cookie),
      'read+write share must not grant cost analytics');
      await revokeShare(runtime, accounts.owner.cookie, writeShare.id);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 8. Global registries: the built-in game role catalogue is shared (gameId
//    assignments need game read); registries with no ownership column stay
//    fail-closed. Blocker families from w104 keep their old denial code.
// ---------------------------------------------------------------------------

test('V6.4 A05 follow-up: game role catalogue is gated by game read; ownership-less registries stay fail-closed and attributed event feeds are scoped', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      const catalogue = await getWithCookie(runtime.app, '/api/v1/game-studio/workforce/roles', accounts.other.cookie);
      assert.equal(catalogue.status, 200, await catalogue.clone().text());
      const roles = (await catalogue.json()).roles;
      assert.ok(roles.length > 0);
      assert.ok(roles.every((role) => role.assigned === false),
        'without a gameId the catalogue has no per-game assignment data');

      const ownerGameRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/games', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, name: 'W120 Owner Game', concept: 'W120 owner game concept' },
      });
      assert.equal(ownerGameRes.status, 201, await ownerGameRes.clone().text());
      const ownerGame = await ownerGameRes.json();
      const secondGameRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/games', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, name: 'W120 Second Game', concept: 'W120 second game concept' },
      });
      assert.equal(secondGameRes.status, 201, await secondGameRes.clone().text());
      const secondGame = await secondGameRes.json();

      assert.equal((await getWithCookie(runtime.app,
        `/api/v1/game-studio/workforce/roles?gameId=${secondGame.id}`, accounts.other.cookie)).status, 200);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/game-studio/workforce/roles?gameId=${ownerGame.id}`, accounts.other.cookie),
      'B game role catalogue for A game');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/game-studio/workforce/roles?gameId=${secondGame.id}`, accounts.thirdSession.cookie),
      'D game role catalogue for B game');

      // V6.4 A05 last slice: the static engine adapter catalogue and built-in
      // creative providers are shared metadata; the unscoped permission audit
      // returns only the caller's own rows. Unscoped outcome-economics lists
      // are scoped to the caller's own created_by attribution.
      const engines = await getWithCookie(runtime.app, '/api/v1/game-studio/engines', accounts.other.cookie);
      assert.equal(engines.status, 200, await engines.clone().text());
      assert.deepEqual((await engines.json()).engines, [], 'detected local engine rows stay owner-only');
      const providers = await getWithCookie(runtime.app,
        '/api/v1/game-studio/creative-providers', accounts.other.cookie);
      assert.equal(providers.status, 200, await providers.clone().text());
      assert.ok((await providers.json()).providers.length > 0, 'built-in creative providers are shared');
      const ownAudit = await getWithCookie(runtime.app, '/api/v1/permissions/audit', accounts.other.cookie);
      assert.equal(ownAudit.status, 200, await ownAudit.clone().text());
      assert.deepEqual((await ownAudit.json()).events, []);
      for (const [path, key] of [
        ['/api/v1/outcome-economics/usage', 'usage'],
        ['/api/v1/outcome-economics/outcomes', 'outcomes'],
      ]) {
        const scoped = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(scoped.status, 200, `${path} should be own-scoped: ${await scoped.clone().text()}`);
        assert.deepEqual((await scoped.json())[key], [], `${path} must not expose owner-only rows`);
      }
      // Migration 0065: the three event feeds are SQL-scoped lists now. In this
      // fresh runtime there are no rows attributed to B and no legacy rows.
      for (const path of [
        '/api/v1/model-evolution/events',
        '/api/v1/commercial/events',
        '/api/v1/plugins/w120-plugin/events',
      ]) {
        const scoped = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(scoped.status, 200, `${path} should be a scoped list: ${await scoped.clone().text()}`);
        assert.deepEqual((await scoped.json()).events, [], `${path} must not expose owner-only rows`);
      }
      const providerCreate = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/game-studio/creative-providers',
        { cookie: accounts.other.cookie, body: { name: 'W120 injected provider', categories: ['ui'] } });
      assert.equal(providerCreate.status, 403);
      assert.equal((await providerCreate.json()).code, 'authz/route-not-wired');
      const engineConfigure = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/game-studio/engines/w120-any/configure',
        { cookie: accounts.other.cookie, body: { configured: true } });
      assert.equal(engineConfigure.status, 403);
      assert.equal((await engineConfigure.json()).code, 'authz/route-not-wired');

      // Newly wired routes still require a session when auth is configured.
      for (const path of ['/api/v1/specs', '/api/v1/knowledge/categories',
        '/api/v1/outcome-economics/usage', '/api/v1/game-studio/workforce/roles',
        '/api/v1/model-evolution/events', '/api/v1/commercial/events',
        '/api/v1/plugins/w120-plugin/events']) {
        const res = await runtime.app.request(`http://localhost${path}`);
        assert.equal(res.status, 401, `${path} without a session`);
      }
    });
  } finally { await provider.close(); }
});

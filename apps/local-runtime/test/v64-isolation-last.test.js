// V6.4 A05 last slice — remaining schema-compatible owner-only families.
//
// Real auth-gated createApp on a temp SQLite database migrated through
// 0065_v64_ownership_columns + the loopback test IdP (imported by the test
// only; SHALL_TEST_ONLY_IDP=1). Principals:
//   O = instance owner account (tenant T1)
//   B = org_owner of its own organization in T1 (same tenant as O)
//   C = org_admin in O's organization (role boundary, no cost)
//   D = org_owner in another tenant T2 (cross-tenant boundary)
//
// The suite covers model-evolution reviews/champions/summary, tenant-scoped
// commercial entitlement bookkeeping (cost/org_owner), the shared static game
// catalogues, the project-scoped context graph, unscoped own permission audit,
// the project-scoped memory export digest, a project-row spot-check for the
// earlier knowledge/specs/design/handoff families, and legacy/signed-out paths.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { KNOWN_AGENT_ADAPTERS } from '@shall/shall-providers/discovery';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w164test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w164-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43104/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-16401', email: 'w164-owner@example.invalid', email_verified: true, name: 'W164 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-16402', email: 'w164-second@example.invalid', email_verified: true, name: 'W164 Second' });
const ADMIN_USER = Object.freeze({ sub: 'google-sub-admin-16403', email: 'w164-admin@example.invalid', email_verified: true, name: 'W164 Admin' });
const THIRD_USER = Object.freeze({ sub: 'google-sub-third-16404', email: 'w164-third@example.invalid', email_verified: true, name: 'W164 Third' });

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

function tempDatabase(prefix = 'shall-v64-isolation-last-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dbPath: join(dir, 'isolation-last.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

async function withIsolationRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempDatabase();
    // Host-independent DeepSeek discovery fixture for the handoff HTTP flow;
    // the test must not depend on whether the runner has DeepSeek installed.
    const home = join(temp.dir, 'home');
    mkdirSync(join(home, '.local', 'bin'), { recursive: true });
    const dsh = join(home, '.local', 'bin', 'dsh');
    writeFileSync(dsh, '#!/bin/sh\nexit 0\n');
    chmodSync(dsh, 0o755);
    const discoveryOptions = {
      adapters: KNOWN_AGENT_ADAPTERS.filter((adapter) => adapter.key === 'deepseek'),
      home, env: { PATH: '' },
      run: async (cmd, args) => cmd.endsWith('/dsh') && args[0] === '--version'
        ? { ok: true, stdout: 'deepseek-harness 0.3.0', stderr: '', exitCode: 0 }
        : { ok: false, stdout: '', stderr: '', exitCode: 127 },
      fetchImpl: async () => ({ ok: false, json: async () => ({}) }),
    };
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, discoveryOptions,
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
      verifiedAt: new Date().toISOString(), method: 'w164-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w164-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w164_second';
  const userId = 'u_w164_second_owner';
  const workspaceId = 'w_w164_second';
  const projectId = 'p_w164_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W164 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W164 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W164 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W164 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function createAdminAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  const userId = 'u_w164_admin';
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, ADMIN_USER.email, 'W164 Admin', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  return { orgId, userId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w164_third_tenant';
  const orgId = 'o_w164_third';
  const userId = 'u_w164_third_owner';
  const workspaceId = 'w_w164_third';
  const projectId = 'p_w164_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w164-third', 'W164 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W164 Third Tenant Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, tenantId, THIRD_USER.email, 'W164 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W164 Third Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W164 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub, key: 'w164-link-owner' });
  const second = createSecondAccount(runtime);
  const admin = createAdminAccount(runtime);
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w164-link-second' });
  await linkIdentity(runtime, { subject: ADMIN_USER.sub, ownerUserId: admin.userId, key: 'w164-link-admin' });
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
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId, key: 'w164-link-third' });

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
  const projectId = 'p_w164_owner';
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, runtime.bootstrap.workspaceId, 'W164 Owner Project', 'greenfield', 'active');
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
    `/api/v1/shares/${encodeURIComponent(shareId)}/revoke`, { cookie, body: { reason: 'w164 test replace' } });
  assert.equal(res.status, 200, `share revoke failed: ${await res.clone().text()}`);
}

// ---------------------------------------------------------------------------
// 1. Model-evolution reviews/champions/summary (created_by + event attribution)
// ---------------------------------------------------------------------------

test('V6.4 A05 last: model-evolution reviews, champions and summary are scoped by verified user and attributed events', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      const ownerReviewRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/model-evolution/reviews', {
        cookie: accounts.owner.cookie,
        body: { taskCategory: 'code_generation', championIdentifier: 'w164-champ', candidateIdentifier: 'w164-cand',
          createdBy: 'spoofed-created-by' },
      });
      assert.equal(ownerReviewRes.status, 201, await ownerReviewRes.clone().text());
      const ownerReview = await ownerReviewRes.json();
      assert.equal(ownerReview.createdBy, 'owner', 'instance owner keeps the legacy owner sentinel; body is ignored');

      const bReviewRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/model-evolution/reviews', {
        cookie: accounts.other.cookie,
        body: { taskCategory: 'documentation', championIdentifier: 'w164-b-champ', candidateIdentifier: 'w164-b-cand',
          createdBy: 'owner' },
      });
      assert.equal(bReviewRes.status, 201, await bReviewRes.clone().text());
      const bReview = await bReviewRes.json();
      assert.equal(bReview.createdBy, accounts.secondUserId, 'body createdBy is ignored; verified user recorded');
      assert.equal(db.prepare('SELECT created_by FROM model_evolution_reviews WHERE id = ?').get(bReview.id).created_by,
        accounts.secondUserId);

      // 305 newer rows owned by the instance owner must not consume the SQL
      // LIMIT 300 window for B: the ownership predicate runs inside the query.
      const insertHidden = db.prepare(`INSERT INTO model_evolution_reviews
        (id, task_category, champion_identifier, candidate_identifier, status, recommendation, summary, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`);
      db.exec('BEGIN');
      for (let i = 0; i < 305; i += 1) {
        insertHidden.run(`mev_w164_hidden_${i}`, 'debugging', 'champ', 'cand', 'evaluated', 'keep_champion', 'hidden', 'owner',
          '2026-01-01T00:00:00.000Z', new Date(Date.parse('2027-01-01T00:00:00.000Z') + i * 1000).toISOString());
      }
      db.exec('COMMIT');
      const bList = await getWithCookie(runtime.app, '/api/v1/model-evolution/reviews', accounts.other.cookie);
      assert.equal(bList.status, 200, await bList.clone().text());
      const bListIds = (await bList.json()).reviews.map((review) => review.id);
      assert.deepEqual(bListIds, [bReview.id], 'only B own review; hidden newer rows never evict it');
      const bFiltered = await getWithCookie(runtime.app,
        '/api/v1/model-evolution/reviews?taskCategory=documentation', accounts.other.cookie);
      assert.equal(bFiltered.status, 200);
      assert.deepEqual((await bFiltered.json()).reviews.map((review) => review.id), [bReview.id]);
      const bFilteredForeign = await getWithCookie(runtime.app,
        '/api/v1/model-evolution/reviews?taskCategory=code_generation', accounts.other.cookie);
      assert.equal(bFilteredForeign.status, 200);
      assert.deepEqual((await bFilteredForeign.json()).reviews, []);

      // A review created by the owner but attributed through a migration-0065
      // promotion event to B's account is visible to B (event ownership rule).
      db.prepare(`INSERT INTO model_evolution_reviews
        (id, task_category, champion_identifier, candidate_identifier, status, recommendation, summary, created_by, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run('mev_w164_event', 'general', 'champ', 'candidate', 'promoted', 'promote', 'event-attributed', 'owner',
          '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');
      db.prepare(`INSERT INTO model_promotion_events
        (id, task_category, type, to_identifier, review_id, actor, created_at, account_id, tenant_id, project_id)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run('mpe_w164_event', 'general', 'promote', 'candidate', 'mev_w164_event', 'synthetic',
          '2026-02-01T00:00:01.000Z', accounts.secondAccountId, accounts.ownerTenantId, null);

      const bEventReview = await getWithCookie(runtime.app, '/api/v1/model-evolution/reviews/mev_w164_event', accounts.other.cookie);
      assert.equal(bEventReview.status, 200, await bEventReview.clone().text());
      const bEventReviewBody = await bEventReview.json();
      assert.equal(bEventReviewBody.id, 'mev_w164_event');

      for (const [method, path, body] of [
        ['GET', `/api/v1/model-evolution/reviews/${ownerReview.id}`, undefined],
        ['POST', `/api/v1/model-evolution/reviews/${ownerReview.id}/measurements`,
          { metric: 'functional_quality', championValue: 1, candidateValue: 2, evidence: 'w164 denied' }],
        ['POST', `/api/v1/model-evolution/reviews/${ownerReview.id}/evaluate`, {}],
        ['POST', `/api/v1/model-evolution/reviews/${ownerReview.id}/promote`, {}],
        ['POST', '/api/v1/model-evolution/champions/code_generation/rollback', { reason: 'w164 denied' }],
      ]) {
        const denied = await requestWithCookie(runtime.app, method, path, { cookie: accounts.other.cookie, body });
        assert.ok([403, 404].includes(denied.status), `${method} ${path} must deny: ${await denied.clone().text()}`);
        const deniedBody = await denied.json();
        assert.ok(deniedBody.code === 'authz/not-found' || deniedBody.code === 'authz/route-not-wired',
          `${method} ${path} authz code: ${JSON.stringify(deniedBody)}`);
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_promotion_events WHERE review_id = ?').get(ownerReview.id).n,
        0, 'denied promote wrote no event');

      // B's own review accepts a measurement (write path).
      const ownMeasure = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/model-evolution/reviews/${bReview.id}/measurements`, {
          cookie: accounts.other.cookie,
          body: { metric: 'functional_quality', championValue: 1, candidateValue: 2, evidence: 'w164 own evidence' },
        });
      assert.equal(ownMeasure.status, 201, await ownMeasure.clone().text());

      // model_champions is a global singleton per category: only champions that
      // point at a readable review are listed.
      const insertChampion = db.prepare(`INSERT INTO model_champions
        (task_category, model_identifier, model_version, previous_model_identifier, review_id, promoted_at, updated_at)
        VALUES (?,?,?,?,?,?,?)`);
      insertChampion.run('general', 'b-model', null, 'previous', 'mev_w164_event', '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');
      insertChampion.run('code_generation', 'owner-model', null, 'previous', ownerReview.id, '2026-02-01T00:00:00.000Z', '2026-02-01T00:00:00.000Z');
      const bChampions = await getWithCookie(runtime.app, '/api/v1/model-evolution/champions', accounts.other.cookie);
      assert.equal(bChampions.status, 200, await bChampions.clone().text());
      assert.deepEqual((await bChampions.json()).champions.map((champion) => champion.task_category), ['general']);
      const ownerChampions = await getWithCookie(runtime.app, '/api/v1/model-evolution/champions', accounts.owner.cookie);
      assert.equal(ownerChampions.status, 200);
      assert.deepEqual((await ownerChampions.json()).champions.map((champion) => champion.task_category).sort(),
        ['code_generation', 'general'], 'owner sees its own review plus the owner-created event-attributed review');

      const bSummary = await getWithCookie(runtime.app, '/api/v1/model-evolution/summary', accounts.other.cookie);
      assert.equal(bSummary.status, 200, await bSummary.clone().text());
      const bSummaryBody = await bSummary.json();
      assert.equal(bSummaryBody.reviews, 2, 'summary counts only B own + attributed reviews');
      assert.deepEqual(bSummaryBody.byCategory, { documentation: 1, general: 1 });
      assert.equal(bSummaryBody.champions, 1, 'summary counts only B-readable champion');
      const ownerSummary = await getWithCookie(runtime.app, '/api/v1/model-evolution/summary', accounts.owner.cookie);
      assert.equal(ownerSummary.status, 200);
      const ownerSummaryBody = await ownerSummary.json();
      assert.equal(ownerSummaryBody.reviews, 300, 'owner summary counts only its own rows, within the LIMIT 300 window');
      const ownerList = await getWithCookie(runtime.app, '/api/v1/model-evolution/reviews', accounts.owner.cookie);
      assert.equal(ownerList.status, 200);
      assert.equal((await ownerList.json()).reviews.some((review) => review.id === bReview.id), false,
        'instance owner session is not a wildcard for another account\'s review');

      // D (other tenant) sees none of the T1 reviews or champions.
      const dList = await getWithCookie(runtime.app, '/api/v1/model-evolution/reviews', accounts.thirdSession.cookie);
      assert.equal(dList.status, 200);
      assert.deepEqual((await dList.json()).reviews, []);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/model-evolution/reviews/${bReview.id}`, accounts.thirdSession.cookie), 'D GET B review');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/model-evolution/reviews/${ownerReview.id}`, accounts.thirdSession.cookie), 'D GET owner review');
      const dSummary = await getWithCookie(runtime.app, '/api/v1/model-evolution/summary', accounts.thirdSession.cookie);
      assert.equal(dSummary.status, 200);
      assert.equal((await dSummary.json()).reviews, 0);

      // A read share on the owner project exposes that project's attributed
      // review (via its event project_id) but not mutations of a review whose
      // only attribution is another account's.
      db.prepare(`INSERT INTO model_promotion_events
        (id, task_category, type, to_identifier, review_id, actor, created_at, account_id, tenant_id, project_id)
        VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run('mpe_w164_owner_project', 'general', 'promote', 'candidate', 'mev_w164_event', 'synthetic',
          '2026-02-02T00:00:00.000Z', accounts.ownerAccountId, accounts.ownerTenantId, ownerProject);
      // (without a share the project attribution does not reach B)
      const beforeShare = await getWithCookie(runtime.app, '/api/v1/model-evolution/reviews/mev_w164_event', accounts.other.cookie);
      assert.equal(beforeShare.status, 200, 'event already attributed to B account; stays readable');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Commercial entitlement bookkeeping: own tenant + w58 cost authority.
// ---------------------------------------------------------------------------

test('V6.4 A05 last: commercial entitlement bookkeeping is tenant-scoped and needs the cost authority', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);

      const templates = await getWithCookie(runtime.app, '/api/v1/commercial/templates', accounts.adminSession.cookie);
      assert.equal(templates.status, 200, 'static edition templates are shared metadata');
      assert.ok((await templates.json()).templates.length > 0);

      const ownerEditionRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.owner.cookie, body: { key: 'w164-owner-edition', name: 'W164 Owner Edition', licenseModel: 'free' },
      });
      assert.equal(ownerEditionRes.status, 201, await ownerEditionRes.clone().text());
      const ownerEdition = await ownerEditionRes.json();
      assert.equal(ownerEdition.tenantId, accounts.ownerTenantId, 'owner session writes only its own tenant');
      const ownerEditionEvent = db.prepare(`SELECT * FROM commercial_events WHERE type = 'edition_created' ORDER BY rowid DESC LIMIT 1`).get();
      assert.equal(ownerEditionEvent.account_id, accounts.ownerAccountId);

      // C is org_admin in the owner's org: no cost action.
      for (const [method, path, body] of [
        ['GET', '/api/v1/commercial/editions', undefined],
        ['GET', '/api/v1/commercial/plan', undefined],
        ['GET', '/api/v1/commercial/overview', undefined],
        ['GET', '/api/v1/commercial/check?featureKey=missions', undefined],
        ['POST', '/api/v1/commercial/editions', { key: 'w164-admin-edition', name: 'W164 Admin Edition', licenseModel: 'free' }],
      ]) {
        const denied = await requestWithCookie(runtime.app, method, path, { cookie: accounts.adminSession.cookie, body });
        assert.equal(denied.status, 403, `${method} ${path} admin must fail: ${await denied.clone().text()}`);
        assert.equal((await denied.json()).code, 'authz/forbidden');
      }
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM commercial_editions WHERE key = 'w164-admin-edition'").get().n, 0);

      // B is an org_owner in O's tenant (its own org): cost authority in T1.
      const bEditions = await getWithCookie(runtime.app, '/api/v1/commercial/editions', accounts.other.cookie);
      assert.equal(bEditions.status, 200, await bEditions.clone().text());
      assert.ok((await bEditions.json()).editions.some((edition) => edition.id === ownerEdition.id),
        'B sees its own tenant editions');
      for (const path of ['/api/v1/commercial/plan', '/api/v1/commercial/overview',
        '/api/v1/commercial/check?featureKey=missions']) {
        const res = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(res.status, 200, `${path} for same-tenant org_owner: ${await res.clone().text()}`);
      }
      const overview = await getWithCookie(runtime.app, '/api/v1/commercial/overview', accounts.other.cookie);
      const overviewBody = await overview.json();
      assert.equal(overviewBody.tenantId, accounts.ownerTenantId);
      assert.equal(overviewBody.events.some((event) => event.id === ownerEditionEvent.id), false,
        'overview events keep the w132 account/org/project predicate');

      const bEditionRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.other.cookie, body: { key: 'w164-b-edition', name: 'W164 B Edition', licenseModel: 'subscription' },
      });
      assert.equal(bEditionRes.status, 201, await bEditionRes.clone().text());
      const bEdition = await bEditionRes.json();
      assert.equal(bEdition.tenantId, accounts.ownerTenantId);
      const bEvent = db.prepare(`SELECT * FROM commercial_events WHERE type = 'edition_created' AND account_id = ? ORDER BY rowid DESC LIMIT 1`)
        .get(accounts.secondAccountId);
      assert.equal(bEvent.tenant_id, accounts.ownerTenantId, 'session tenant is stamped');
      // (createEdition hard-codes the legacy actor text in the service; the
      // account/tenant attribution is what this slice controls.)
      assert.equal(bEvent.account_id, accounts.secondAccountId);

      const bPlan = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/plan', {
        cookie: accounts.other.cookie, body: { editionId: bEdition.id, note: 'w164 plan' },
      });
      assert.equal(bPlan.status, 200, await bPlan.clone().text());
      assert.equal((await bPlan.json()).assignedBy, accounts.secondUserId);
      for (const [path, body] of [
        ['/api/v1/commercial/overrides', { featureKey: 'missions', enabled: true }],
        ['/api/v1/commercial/overrides/clear', { featureKey: 'missions' }],
      ]) {
        const res = await requestWithCookie(runtime.app, 'POST', path, { cookie: accounts.other.cookie, body });
        assert.equal(res.status, 200, `${path}: ${await res.clone().text()}`);
      }

      // Same-tenant but unreadable project scope is refused (no event stamped
      // into another account's project).
      const beforeScope = db.prepare('SELECT COUNT(*) AS n FROM commercial_editions').get().n;
      const scopeSpoof = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.other.cookie,
        body: { key: 'w164-scope-spoof', name: 'W164 Scope Spoof', licenseModel: 'free', projectId: ownerProject },
      });
      assert.equal(scopeSpoof.status, 400, await scopeSpoof.clone().text());
      assert.equal((await scopeSpoof.json()).code, 'authz/invalid-request');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM commercial_editions').get().n, beforeScope);

      // D owns another tenant: sees only T2, never T1's plan/edition.
      const dEditionsBefore = await getWithCookie(runtime.app, '/api/v1/commercial/editions', accounts.thirdSession.cookie);
      assert.equal(dEditionsBefore.status, 200, await dEditionsBefore.clone().text());
      assert.deepEqual((await dEditionsBefore.json()).editions, [], 'D cannot see T1 editions');
      const dEditionRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.thirdSession.cookie, body: { key: 'w164-d-edition', name: 'W164 D Edition', licenseModel: 'free' },
      });
      assert.equal(dEditionRes.status, 201, await dEditionRes.clone().text());
      const dEdition = await dEditionRes.json();
      assert.equal(dEdition.tenantId, accounts.thirdTenantId);
      const dOverview = await getWithCookie(runtime.app, '/api/v1/commercial/overview', accounts.thirdSession.cookie);
      assert.equal(dOverview.status, 200);
      const dOverviewBody = await dOverview.json();
      assert.equal(dOverviewBody.tenantId, accounts.thirdTenantId);
      assert.equal(dOverviewBody.editionsList.some((edition) => edition.tenantId !== accounts.thirdTenantId), false);
      const ownerAfterD = await getWithCookie(runtime.app, '/api/v1/commercial/editions', accounts.owner.cookie);
      assert.equal(ownerAfterD.status, 200);
      assert.equal((await ownerAfterD.json()).editions.some((edition) => edition.id === dEdition.id), false,
        'owner session is not a cross-tenant wildcard');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Shared static game catalogues; owner registries/mutators stay owner-only.
// ---------------------------------------------------------------------------

test('V6.4 A05 last: static game engine/creative-provider catalogues are shared, owner state and mutators are not', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;

      const customRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/game-studio/creative-providers', {
        cookie: accounts.owner.cookie,
        body: { name: 'W164 Owner Custom Provider', categories: ['ui'], license: 'synthetic', costClass: 'free' },
      });
      assert.equal(customRes.status, 201, await customRes.clone().text());
      const custom = await customRes.json();

      const bProviders = await getWithCookie(runtime.app, '/api/v1/game-studio/creative-providers', accounts.other.cookie);
      assert.equal(bProviders.status, 200, await bProviders.clone().text());
      const bProviderIds = (await bProviders.json()).providers.map((provider) => provider.id);
      assert.ok(bProviderIds.includes('prov_shall_canvas'), 'built-in provider shared');
      assert.equal(bProviderIds.includes(custom.id), false, 'owner-registered custom provider is hidden from B');
      assert.ok(bProviderIds.length >= 4);
      const dProviders = await getWithCookie(runtime.app, '/api/v1/game-studio/creative-providers', accounts.thirdSession.cookie);
      assert.equal(dProviders.status, 200);
      assert.equal((await dProviders.json()).providers.some((provider) => provider.id === custom.id), false,
        'custom provider not shared cross-tenant');
      const ownerProviders = await getWithCookie(runtime.app, '/api/v1/game-studio/creative-providers', accounts.owner.cookie);
      assert.equal(ownerProviders.status, 200);
      assert.ok((await ownerProviders.json()).providers.some((provider) => provider.id === custom.id), 'owner sees own custom provider');

      db.prepare(`INSERT INTO game_engine_registry
        (id, adapter_key, name, version, install_path, status, capabilities_json, detected_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`)
        .run('eng_w164_owner', 'godot', 'Godot Engine', '4.4', '/Users/w164-secret/Godot.app', 'configured', '{}',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');

      const bEngines = await getWithCookie(runtime.app, '/api/v1/game-studio/engines', accounts.other.cookie);
      assert.equal(bEngines.status, 200, await bEngines.clone().text());
      const bEnginesText = await bEngines.clone().text();
      const bEnginesBody = JSON.parse(bEnginesText);
      assert.deepEqual(bEnginesBody.engines, [], 'detected local engine registry rows stay owner-only');
      assert.deepEqual(bEnginesBody.adapters, ['unreal', 'unity', 'godot'], 'static adapter catalogue is shared');
      assert.equal(bEnginesText.includes('w164-secret'), false, 'install path never leaks');
      const ownerEngines = await getWithCookie(runtime.app, '/api/v1/game-studio/engines', accounts.owner.cookie);
      assert.equal(ownerEngines.status, 200);
      assert.ok((await ownerEngines.json()).engines.some((engine) => engine.id === 'eng_w164_owner'));
      const dEngines = await getWithCookie(runtime.app, '/api/v1/game-studio/engines', accounts.thirdSession.cookie);
      assert.equal(dEngines.status, 200);
      assert.deepEqual((await dEngines.json()).engines, []);

      // Mutators stay owner-only and change nothing for B/D.
      for (const [cookie, method, path, body] of [
        [accounts.other.cookie, 'POST', '/api/v1/game-studio/creative-providers',
          { name: 'W164 B Injected Provider', categories: ['ui'] }],
        [accounts.other.cookie, 'POST', '/api/v1/game-studio/engines/discover', {}],
        [accounts.other.cookie, 'POST', '/api/v1/game-studio/engines/eng_w164_owner/configure', { configured: false }],
        [accounts.thirdSession.cookie, 'POST', '/api/v1/game-studio/engines/eng_w164_owner/configure', { configured: false }],
      ]) {
        const denied = await requestWithCookie(runtime.app, method, path, { cookie, body });
        assert.equal(denied.status, 403, `${method} ${path}: ${await denied.clone().text()}`);
        assert.equal((await denied.json()).code, 'authz/route-not-wired');
      }
      assert.equal(db.prepare('SELECT status FROM game_engine_registry WHERE id = ?').get('eng_w164_owner').status, 'configured');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM game_creative_providers WHERE name = 'W164 B Injected Provider'").get().n, 0);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Context graph: every route is project-scoped (reads vs writes).
// ---------------------------------------------------------------------------

test('V6.4 A05 last: context graph read/index/link routes require the row project action', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const thirdProject = accounts.third.projectId;

      const insertNode = db.prepare('INSERT INTO context_nodes (id, project_id, node_type, source_id, label, summary) VALUES (?,?,?,?,?,?)');
      insertNode.run('cn_w164_owner_1', ownerProject, 'prompt', 'src_o1', 'W164 owner node one', 'owner summary');
      insertNode.run('cn_w164_owner_2', ownerProject, 'prompt', 'src_o2', 'W164 owner node two', 'owner summary');
      insertNode.run('cn_w164_b_1', secondProject, 'prompt', 'src_b1', 'W164 B node one', 'B summary');
      insertNode.run('cn_w164_b_2', secondProject, 'prompt', 'src_b2', 'W164 B node two', 'B summary');
      insertNode.run('cn_w164_d_1', thirdProject, 'prompt', 'src_d1', 'W164 D node one', 'D summary');
      insertNode.run('cn_w164_d_2', thirdProject, 'prompt', 'src_d2', 'W164 D node two', 'D summary');
      const insertEdge = db.prepare(`INSERT INTO context_edges (id, project_id, from_node_id, to_node_id, relation, provenance, confidence)
        VALUES (?,?,?,?,?,?,?)`);
      insertEdge.run('ce_w164_owner', ownerProject, 'cn_w164_owner_1', 'cn_w164_owner_2', 'related_to', 'observed', 1);
      insertEdge.run('ce_w164_b', secondProject, 'cn_w164_b_1', 'cn_w164_b_2', 'related_to', 'observed', 1);
      insertEdge.run('ce_w164_d', thirdProject, 'cn_w164_d_1', 'cn_w164_d_2', 'related_to', 'observed', 1);

      // B's own project: every read works; summary/nodes/edges/impact are project-only.
      for (const path of [
        `/api/v1/context-graph/preview?projectId=${secondProject}`,
        `/api/v1/context-graph/summary?projectId=${secondProject}`,
        `/api/v1/context-graph/nodes?projectId=${secondProject}`,
        `/api/v1/context-graph/edges?projectId=${secondProject}`,
        `/api/v1/context-graph/nodes/cn_w164_b_1`,
        `/api/v1/context-graph/impact?projectId=${secondProject}&nodeId=cn_w164_b_1&depth=1`,
      ]) {
        const res = await getWithCookie(runtime.app, path, accounts.other.cookie);
        assert.equal(res.status, 200, `${path}: ${await res.clone().text()}`);
      }
      const bNodes = await getWithCookie(runtime.app, `/api/v1/context-graph/nodes?projectId=${secondProject}`, accounts.other.cookie);
      const bNodeIds = (await bNodes.json()).nodes.map((node) => node.id).sort();
      assert.deepEqual(bNodeIds, ['cn_w164_b_1', 'cn_w164_b_2']);
      const bEdges = await getWithCookie(runtime.app, `/api/v1/context-graph/edges?projectId=${secondProject}`, accounts.other.cookie);
      assert.deepEqual((await bEdges.json()).edges.map((edge) => edge.id), ['ce_w164_b']);
      const bSummary = await getWithCookie(runtime.app, `/api/v1/context-graph/summary?projectId=${secondProject}`, accounts.other.cookie);
      const bSummaryBody = await bSummary.json();
      assert.equal(bSummaryBody.nodeCount, 2);
      assert.equal(bSummaryBody.edgeCount, 1);

      // Foreign project and foreign node: 404 authz on every shape.
      for (const path of [
        `/api/v1/context-graph/preview?projectId=${ownerProject}`,
        `/api/v1/context-graph/summary?projectId=${ownerProject}`,
        `/api/v1/context-graph/nodes?projectId=${ownerProject}`,
        `/api/v1/context-graph/edges?projectId=${ownerProject}`,
        `/api/v1/context-graph/impact?projectId=${ownerProject}&nodeId=cn_w164_owner_1`,
        '/api/v1/context-graph/nodes/cn_w164_owner_1',
      ]) {
        await assertAuthzDenied(await getWithCookie(runtime.app, path, accounts.other.cookie), `B ${path}`);
      }
      await assertAuthzDenied(await getWithCookie(runtime.app,
        '/api/v1/context-graph/nodes/cn_w164_missing', accounts.other.cookie), 'B missing node');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-graph/summary?projectId=${ownerProject}`, accounts.thirdSession.cookie), 'D owner project context');

      // Link requires project write on the explicit project (do it before the
      // index call, which would mark these synthetic non-canonical nodes stale).
      const linkB = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-graph/links', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, fromNodeId: 'cn_w164_b_1', toNodeId: 'cn_w164_b_2',
          relation: 'related_to', provenance: 'inferred', confidence: 0.5, evidence: 'w164 test evidence' },
      });
      assert.equal(linkB.status, 201, await linkB.clone().text());
      const linkOwner = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-graph/links', {
        cookie: accounts.other.cookie,
        body: { projectId: ownerProject, fromNodeId: 'cn_w164_owner_1', toNodeId: 'cn_w164_owner_2',
          relation: 'related_to', provenance: 'inferred', confidence: 0.5, evidence: 'w164 denied' },
      });
      await assertAuthzDenied(linkOwner, 'B link owner project');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM context_edges WHERE project_id = ?').get(ownerProject).n, 1,
        'denied link wrote nothing');
      const indexB = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-graph/index', {
        cookie: accounts.other.cookie, body: { projectId: secondProject, mode: 'incremental' },
      });
      assert.equal(indexB.status, 200, await indexB.clone().text());
      const indexOwner = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-graph/index', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, mode: 'incremental' },
      });
      await assertAuthzDenied(indexOwner, 'B index owner project');
      const missing = await requestWithCookie(runtime.app, 'POST', '/api/v1/context-graph/index', {
        cookie: accounts.other.cookie, body: {},
      });
      assert.equal(missing.status, 400);
      assert.equal((await missing.json()).code, 'authz/invalid-request');

      // Read share opens reads, never index/link (no write action).
      const share = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      const sharedRead = await getWithCookie(runtime.app,
        `/api/v1/context-graph/summary?projectId=${ownerProject}`, accounts.other.cookie);
      assert.equal(sharedRead.status, 200, await sharedRead.clone().text());
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/context-graph/index', {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, mode: 'incremental' },
      }), 'B index shared read-only project');
      await revokeShare(runtime, accounts.owner.cookie, share.id);
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/context-graph/summary?projectId=${ownerProject}`, accounts.other.cookie), 'B after revoke');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Unscoped permission audit: own rows, SQL user predicate before LIMIT.
// ---------------------------------------------------------------------------

test('V6.4 A05 last: unscoped permission audit returns only the caller\'s own rows, filtered before LIMIT', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const insert = db.prepare(`INSERT INTO permission_events
        (id, grant_id, user_id, event_type, detail_json, created_at) VALUES (?,?,?,?,?,?)`);
      insert.run('pe_w164_owner_new_3', null, accounts.ownerUserId, 'manual_proposal_created', '{}', '2026-03-03T00:00:00.000Z');
      insert.run('pe_w164_owner_new_2', null, accounts.ownerUserId, 'manual_proposal_created', '{}', '2026-03-02T00:00:00.000Z');
      insert.run('pe_w164_owner_new_1', null, accounts.ownerUserId, 'manual_proposal_created', '{}', '2026-03-01T00:00:00.000Z');
      insert.run('pe_w164_b_old_1', null, accounts.secondUserId, 'manual_proposal_created', '{}', '2026-01-01T00:00:00.000Z');
      insert.run('pe_w164_b_old_2', null, accounts.secondUserId, 'manual_proposal_created', '{}', '2026-01-02T00:00:00.000Z');
      insert.run('pe_w164_d_old', null, accounts.thirdUserId, 'manual_proposal_created', '{}', '2026-01-03T00:00:00.000Z');

      const limited = await getWithCookie(runtime.app, '/api/v1/permissions/audit?limit=1', accounts.other.cookie);
      assert.equal(limited.status, 200, await limited.clone().text());
      const limitedBody = await limited.json();
      assert.equal(limitedBody.events.length, 1, 'length limited after the user predicate');
      assert.equal(limitedBody.events[0].id, 'pe_w164_b_old_2', 'newer owner rows never consume B\'s limit slot');
      assert.equal(limitedBody.events[0].userId, accounts.secondUserId);

      const all = await getWithCookie(runtime.app, '/api/v1/permissions/audit?limit=100', accounts.other.cookie);
      assert.equal(all.status, 200);
      const allEvents = (await all.json()).events;
      assert.deepEqual(allEvents.map((event) => event.id), ['pe_w164_b_old_2', 'pe_w164_b_old_1']);
      assert.ok(allEvents.every((event) => event.userId === accounts.secondUserId));

      const owner = await getWithCookie(runtime.app, '/api/v1/permissions/audit?limit=100', accounts.owner.cookie);
      assert.equal(owner.status, 200);
      const ownerEvents = (await owner.json()).events;
      assert.deepEqual(ownerEvents.map((event) => event.id),
        ['pe_w164_owner_new_3', 'pe_w164_owner_new_2', 'pe_w164_owner_new_1']);
      assert.equal(ownerEvents.some((event) => event.userId !== accounts.ownerUserId), false,
        'instance owner session is not a wildcard');
      const admin = await getWithCookie(runtime.app, '/api/v1/permissions/audit', accounts.adminSession.cookie);
      assert.equal(admin.status, 200);
      assert.deepEqual((await admin.json()).events, []);
      const d = await getWithCookie(runtime.app, '/api/v1/permissions/audit', accounts.thirdSession.cookie);
      assert.equal(d.status, 200);
      assert.deepEqual((await d.json()).events.map((event) => event.id), ['pe_w164_d_old']);
      assert.equal((await runtime.app.request('http://localhost/api/v1/permissions/audit')).status, 401);

      // Grants remain privileged: no w58 action delegates granting full admin.
      const grantDenied = await requestWithCookie(runtime.app, 'POST', '/api/v1/permissions/grants', {
        cookie: accounts.other.cookie, body: { projectId: accounts.second.projectId },
      });
      assert.equal(grantDenied.status, 403);
      assert.equal((await grantDenied.json()).code, 'authz/route-not-wired');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 6. Project-scoped memory export: readable ids only, includeDeleted dropped,
//    integrity digest recomputed over the exact filtered payload.
// ---------------------------------------------------------------------------

test('V6.4 A05 last: project-scoped memory export is filtered to readable memory and re-digested', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      const createMemory = (key, projectId, title, createdBy) => runtime.memory.create({
        projectId, scope: 'project', title, content: `w164 content ${key}`, createdBy,
      });
      const ownerMemory = createMemory('owner', ownerProject, 'W164 owner memory', 'owner');
      const activeMemory = createMemory('b_active', secondProject, 'W164 B active memory', accounts.secondUserId);
      const bRejected = createMemory('b_rejected', secondProject, 'W164 B rejected memory', accounts.secondUserId);
      const bDeleted = createMemory('b_deleted', secondProject, 'W164 B deleted memory', accounts.secondUserId);
      const bExpired = createMemory('b_expired', secondProject, 'W164 B expired memory', accounts.secondUserId);
      db.prepare("UPDATE memory_entries SET status = 'rejected' WHERE id = ?").run(bRejected.id);
      runtime.memory.delete(bDeleted.id, { actor: accounts.secondUserId });
      db.prepare("UPDATE memory_entries SET status = 'approved', expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(bExpired.id);

      const exported = await getWithCookie(runtime.app,
        `/api/v1/memory/export?projectId=${secondProject}&includeDeleted=1`, accounts.other.cookie);
      assert.equal(exported.status, 200, await exported.clone().text());
      const bundle = await exported.json();
      const ids = bundle.entries.map((entry) => entry.id).sort();
      assert.deepEqual(ids, [activeMemory.id],
        'only w58-readable memory enters the export; rejected/deleted/expired are filtered out');
      assert.equal(bundle.filters.projectId, secondProject);
      assert.equal(bundle.filters.includeDeleted, false, 'session export never re-admits revoked rows');
      assert.equal(JSON.stringify(bundle).includes(ownerMemory.id), false);
      // The exact returned payload must validate against the service's own
      // integrity checker (canonical JSON + sha256).
      assert.doesNotThrow(() => runtime.memory.importBundle(bundle, { dryRun: true }),
        'recomputed digest covers the filtered payload');
      assert.equal(bundle.integrity.algorithm, 'sha256');
      assert.match(bundle.integrity.digest, /^[a-f0-9]{64}$/);

      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/memory/export?projectId=${ownerProject}`, accounts.other.cookie), 'B export owner project');
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/memory/export?projectId=${ownerProject}`, accounts.thirdSession.cookie), 'D export owner project');
      // w185: the unscoped session export is now readable-project filtered and
      // re-digested too (it used to fall through to owner-only).
      const unscoped = await getWithCookie(runtime.app, '/api/v1/memory/export', accounts.other.cookie);
      assert.equal(unscoped.status, 200, await unscoped.clone().text());
      const unscopedBundle = await unscoped.json();
      assert.deepEqual(unscopedBundle.entries.map((entry) => entry.id), [activeMemory.id],
        'unscoped export contains only the caller\'s readable memory');
      assert.equal(unscopedBundle.filters.includeDeleted, false);
      assert.doesNotThrow(() => runtime.memory.importBundle(unscopedBundle, { dryRun: true }));

      // A read-only share never grants the export action.
      const share = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      await assertAuthzDenied(await getWithCookie(runtime.app,
        `/api/v1/memory/export?projectId=${ownerProject}`, accounts.other.cookie), 'B export shared read-only project');
      await revokeShare(runtime, accounts.owner.cookie, share.id);

      // C (org_admin in the owner org) holds export: its bundle is valid too.
      const adminExport = await getWithCookie(runtime.app,
        `/api/v1/memory/export?projectId=${ownerProject}`, accounts.adminSession.cookie);
      assert.equal(adminExport.status, 200, await adminExport.clone().text());
      const adminBundle = await adminExport.json();
      assert.deepEqual(adminBundle.entries.map((entry) => entry.id), [ownerMemory.id]);
      assert.doesNotThrow(() => runtime.memory.importBundle(adminBundle, { dryRun: true }));
      assert.equal((await runtime.app.request(`http://localhost/api/v1/memory/export?projectId=${ownerProject}`)).status, 401);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 7. Earlier project-row families (knowledge/specs/design/handoffs): a spoofed
//    own projectId cannot retitle another project's row.
// ---------------------------------------------------------------------------

test('V6.4 A05 last: knowledge/specs/design/handoffs still authorize by the row project, not the caller-supplied projectId', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      const recRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/knowledge', {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject, category: 'architecture', content: 'w164 owner knowledge' },
      });
      assert.equal(recRes.status, 201, await recRes.clone().text());
      const rec = await recRes.json();

      const specRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/specs', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, title: 'W164 owner spec', idea: 'w164 owner idea',
          requirements: [{ key: 'R1', wording: 'w164 requirement', classification: 'owner_requested' }] },
      });
      assert.equal(specRes.status, 201, await specRes.clone().text());
      const spec = await specRes.json();

      const designRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/design/systems', {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject, name: 'W164 Owner Design System' },
      });
      assert.equal(designRes.status, 201, await designRes.clone().text());
      const design = await designRes.json();

      const handoffRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/handoffs', {
        cookie: accounts.owner.cookie, body: { projectId: ownerProject, promptText: 'w164 owner handoff' },
      });
      assert.equal(handoffRes.status, 201, await handoffRes.clone().text());
      const handoff = await handoffRes.json();

      const knowledgeGet = await getWithCookie(runtime.app,
        `/api/v1/knowledge/${rec.id}?projectId=${secondProject}`, accounts.other.cookie);
      assert.ok([400, 403, 404].includes(knowledgeGet.status), await knowledgeGet.clone().text());
      const knowledgePatch = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${rec.id}`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, content: 'w164 overwritten' },
      });
      assert.ok([403, 404].includes(knowledgePatch.status), await knowledgePatch.clone().text());
      assert.equal(db.prepare('SELECT content FROM knowledge_records WHERE id = ?').get(rec.id).content, 'w164 owner knowledge');

      const specSpoof = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/specs/${spec.id}`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject, title: 'w164 overwritten' },
      });
      assert.equal(specSpoof.status, 404, await specSpoof.clone().text());
      assert.equal(db.prepare('SELECT title FROM specifications WHERE id = ?').get(spec.id).title, 'W164 owner spec');

      const designSpoof = await getWithCookie(runtime.app,
        `/api/v1/design/systems/${design.id}?projectId=${secondProject}`, accounts.other.cookie);
      assert.equal(designSpoof.status, 404, await designSpoof.clone().text());

      const handoffSpoof = await requestWithCookie(runtime.app, 'POST', `/api/v1/handoffs/${handoff.id}/cancel`, {
        cookie: accounts.other.cookie, body: { projectId: secondProject },
      });
      await assertAuthzDenied(handoffSpoof, 'B cancel owner handoff with own projectId');
      assert.equal(db.prepare('SELECT status FROM agent_handoffs WHERE id = ?').get(handoff.id).status, 'ready');

      // Explicit read share opens reads only.
      const share = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'],
      });
      const sharedKnowledge = await getWithCookie(runtime.app,
        `/api/v1/knowledge/${rec.id}?projectId=${ownerProject}`, accounts.other.cookie);
      assert.equal(sharedKnowledge.status, 200, await sharedKnowledge.clone().text());
      const sharedPatch = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/knowledge/${rec.id}`, {
        cookie: accounts.other.cookie, body: { projectId: ownerProject, content: 'w164 shared overwrite' },
      });
      await assertAuthzDenied(sharedPatch, 'B write knowledge via read share');
      await revokeShare(runtime, accounts.owner.cookie, share.id);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 8. Legacy unconfigured runtime keeps the original single-owner behaviour;
//    signed-out requests to newly wired routes are 401.
// ---------------------------------------------------------------------------

test('V6.4 A05 last: legacy unconfigured behaviour is unchanged and newly wired routes still need a session', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const ownerProject = seedOwnerProject(runtime);
      for (const path of [
        '/api/v1/model-evolution/reviews',
        '/api/v1/model-evolution/champions',
        '/api/v1/model-evolution/summary',
        '/api/v1/commercial/editions',
        '/api/v1/commercial/templates',
        '/api/v1/game-studio/engines',
        '/api/v1/game-studio/creative-providers',
        '/api/v1/context-graph/summary?projectId=' + ownerProject,
        '/api/v1/permissions/audit',
        '/api/v1/memory/export?projectId=' + ownerProject,
      ]) {
        const res = await runtime.app.request(`http://localhost${path}`);
        assert.equal(res.status, 401, `${path} without a session must be 401`);
      }
      assert.ok(accounts);
    });
  } finally { await provider.close(); }

  const temp = tempDatabase('shall-v64-isolation-last-legacy-');
  try {
    await withAuthEnv({}, async () => {
      const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
      try {
        const db = runtime.db;
        assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get());
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70, 'migrations through 0067');
        assert.ok(db.prepare("SELECT version FROM schema_migrations WHERE version = '0065_v64_ownership_columns'").get(), '0065 recorded');
        assert.ok(db.prepare("SELECT version FROM schema_migrations WHERE version = '0066_v64_template_ownership'").get(), '0066 recorded');
        db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run('p_w164_legacy', runtime.bootstrap.workspaceId, 'W164 Legacy Project', 'greenfield', 'active');

        const reviewRes = await runtime.app.request('http://localhost/api/v1/model-evolution/reviews', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ taskCategory: 'general', championIdentifier: 'legacy-champ', candidateIdentifier: 'legacy-cand', createdBy: 'legacy-body' }),
        });
        assert.equal(reviewRes.status, 201, await reviewRes.clone().text());
        const review = await reviewRes.json();
        assert.equal(review.createdBy, 'legacy-body', 'legacy body createdBy is preserved');
        const reviewList = await runtime.app.request('http://localhost/api/v1/model-evolution/reviews');
        assert.equal(reviewList.status, 200);
        assert.ok((await reviewList.json()).reviews.some((row) => row.id === review.id));
        const summary = await runtime.app.request('http://localhost/api/v1/model-evolution/summary');
        assert.equal(summary.status, 200);
        assert.ok((await summary.json()).reviews >= 1);

        const editionRes = await runtime.app.request('http://localhost/api/v1/commercial/editions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: 'w164-legacy-edition', name: 'W164 Legacy Edition', licenseModel: 'free' }),
        });
        assert.equal(editionRes.status, 201, await editionRes.clone().text());
        const edition = await editionRes.json();
        assert.equal(edition.tenantId, runtime.bootstrap.owner.tenant_id);
        const editions = await runtime.app.request('http://localhost/api/v1/commercial/editions');
        assert.equal(editions.status, 200);
        assert.ok((await editions.json()).editions.some((row) => row.id === edition.id));
        const engines = await runtime.app.request('http://localhost/api/v1/game-studio/engines');
        assert.equal(engines.status, 200);
        assert.ok(Array.isArray((await engines.json()).adapters));

        runtime.memory.create({ projectId: 'p_w164_legacy', scope: 'project', title: 'W164 legacy memory',
          content: 'w164 legacy content', createdBy: 'owner' });
        const legacyExport = await runtime.app.request('http://localhost/api/v1/memory/export?projectId=p_w164_legacy');
        assert.equal(legacyExport.status, 200, await legacyExport.clone().text());
        const legacyBundle = await legacyExport.json();
        assert.deepEqual(legacyBundle.entries.map((entry) => entry.title), ['W164 legacy memory']);
        assert.equal(legacyBundle.filters.includeDeleted, false);
      } finally { runtime.db.close(); }
    });
  } finally { temp.cleanup(); }
});

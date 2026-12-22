// V6.4 A05 actor/template follow-up — service-level session attribution and
// schema-compatible scoping for the remaining item/economics lists.
//
// Real auth-gated createApp on a temp SQLite database migrated through
// 0065_v64_ownership_columns + the loopback test IdP (imported by the test
// only; SHALL_TEST_ONLY_IDP=1). Principals:
//   O = instance owner account (tenant T1)
//   B = org_owner of its own organization in T1 (same tenant as O)
//   C = org_admin in O's organization (role boundary, no cost)
//   D = org_owner in another tenant T2 (cross-tenant boundary)
//
// Covered: CommercialReadinessService.createEdition event/edition actor,
// DesignStudioService.createSystem/addAnnotation created_by,
// OutcomeEconomicsService.recordOutcome/recordUsage created_by, the
// created_by-scoped unscoped outcome-economics lists (SQL before LIMIT), the
// no-unsafe-mapping decision for legacy free-text startup_templates.created_by,
// and unchanged legacy/unconfigured + capture provenance sentinels.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w169test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w169-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43105/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-16901', email: 'w169-owner@example.invalid', email_verified: true, name: 'W169 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-16902', email: 'w169-second@example.invalid', email_verified: true, name: 'W169 Second' });
const ADMIN_USER = Object.freeze({ sub: 'google-sub-admin-16903', email: 'w169-admin@example.invalid', email_verified: true, name: 'W169 Admin' });
const THIRD_USER = Object.freeze({ sub: 'google-sub-third-16904', email: 'w169-third@example.invalid', email_verified: true, name: 'W169 Third' });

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

function tempDatabase(prefix = 'shall-v64-actor-template-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dbPath: join(dir, 'actor-template.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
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
      verifiedAt: new Date().toISOString(), method: 'w169-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w169-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w169_second';
  const userId = 'u_w169_second_owner';
  const workspaceId = 'w_w169_second';
  const projectId = 'p_w169_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W169 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W169 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W169 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W169 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function createAdminAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  const userId = 'u_w169_admin';
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, ADMIN_USER.email, 'W169 Admin', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  return { orgId, userId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w169_third_tenant';
  const orgId = 'o_w169_third';
  const userId = 'u_w169_third_owner';
  const workspaceId = 'w_w169_third';
  const projectId = 'p_w169_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w169-third', 'W169 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W169 Third Tenant Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, tenantId, THIRD_USER.email, 'W169 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W169 Third Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W169 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub, key: 'w169-link-owner' });
  const second = createSecondAccount(runtime);
  const admin = createAdminAccount(runtime);
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w169-link-second' });
  await linkIdentity(runtime, { subject: ADMIN_USER.sub, ownerUserId: admin.userId, key: 'w169-link-admin' });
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
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId, key: 'w169-link-third' });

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
  const projectId = 'p_w169_owner';
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, runtime.bootstrap.workspaceId, 'W169 Owner Project', 'greenfield', 'active');
  return projectId;
}

async function assertAuthzDenied(res, label) {
  const body = await res.json().catch(() => ({}));
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${JSON.stringify(body)}`);
  assert.match(String(body.code ?? ''), /^authz\//, `${label}: expected an authz code, got ${JSON.stringify(body)}`);
  return body;
}

function seedOutcomeRow(db, { id, projectId, createdBy, occurredAt, evidence }) {
  db.prepare(`INSERT INTO outcome_events
    (id, project_id, outcome_type, evidence, verified_by, occurred_at, created_by)
    VALUES (?,?,?,?,?,?,?)`)
    .run(id, projectId, 'verified_feature', evidence, 'w169 seeder', occurredAt, createdBy);
}

function seedUsageRow(db, { id, projectId, createdBy, recordedAt, evidence }) {
  db.prepare(`INSERT INTO resource_usage
    (id, project_id, cost_class, amount_usd, evidence, recorded_at, created_by)
    VALUES (?,?,?,?,?,?,?)`)
    .run(id, projectId, 'local_estimated', 0, evidence, recordedAt, createdBy);
}

async function createOutcome(app, cookie, body) {
  const res = await requestWithCookie(app, 'POST', '/api/v1/outcome-economics/outcomes', { cookie, body });
  assert.equal(res.status, 201, `outcome create failed: ${await res.clone().text()}`);
  return res.json();
}

async function createUsage(app, cookie, body) {
  const res = await requestWithCookie(app, 'POST', '/api/v1/outcome-economics/usage', { cookie, body });
  assert.equal(res.status, 201, `usage create failed: ${await res.clone().text()}`);
  return res.json();
}

// ---------------------------------------------------------------------------
// 1. Commercial edition actor/event attribution (service-level actor).
// ---------------------------------------------------------------------------

test('V6.4 actor-template: commercial createEdition records the verified session actor on the edition and event', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      assert.ok(db.prepare("SELECT version FROM schema_migrations WHERE version = '0065_v64_ownership_columns'").get());

      // Instance owner keeps the legacy 'owner' sentinel, body actor ignored.
      const ownerRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.owner.cookie,
        body: { key: 'w169-owner-edition', name: 'W169 Owner Edition', licenseModel: 'free',
          actor: 'spoofed-owner-actor', createdBy: 'spoofed-created-by' },
      });
      assert.equal(ownerRes.status, 201, await ownerRes.clone().text());
      const ownerEdition = await ownerRes.json();
      assert.equal(ownerEdition.createdBy, 'owner', 'owner session keeps the legacy sentinel');
      const ownerEditionRow = db.prepare('SELECT created_by FROM commercial_editions WHERE id = ?').get(ownerEdition.id);
      assert.equal(ownerEditionRow.created_by, 'owner');
      const ownerEvent = db.prepare("SELECT * FROM commercial_events WHERE type = 'edition_created' AND detail_json LIKE ? ORDER BY rowid DESC LIMIT 1")
        .get(`%${ownerEdition.id}%`);
      assert.equal(ownerEvent.actor, 'owner');
      assert.equal(ownerEvent.account_id, accounts.ownerAccountId);

      // B is a same-tenant org_owner (cost): its verified user id is recorded.
      const bRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.other.cookie,
        body: { key: 'w169-b-edition', name: 'W169 B Edition', licenseModel: 'subscription',
          actor: 'spoofed-b-actor', createdBy: 'owner' },
      });
      assert.equal(bRes.status, 201, await bRes.clone().text());
      const bEdition = await bRes.json();
      assert.equal(bEdition.createdBy, accounts.secondUserId, 'body createdBy/actor are ignored for a session');
      assert.equal(db.prepare('SELECT created_by FROM commercial_editions WHERE id = ?').get(bEdition.id).created_by,
        accounts.secondUserId);
      const bEvent = db.prepare("SELECT * FROM commercial_events WHERE type = 'edition_created' AND detail_json LIKE ? ORDER BY rowid DESC LIMIT 1")
        .get(`%${bEdition.id}%`);
      assert.equal(bEvent.actor, accounts.secondUserId, 'event actor is the verified session user, not hardcoded owner');
      assert.equal(bEvent.tenant_id, accounts.ownerTenantId);
      assert.equal(bEvent.account_id, accounts.secondAccountId);

      // D is another tenant: own tenant + own actor only.
      const dRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.thirdSession.cookie,
        body: { key: 'w169-d-edition', name: 'W169 D Edition', licenseModel: 'free', actor: accounts.secondUserId },
      });
      assert.equal(dRes.status, 201, await dRes.clone().text());
      const dEdition = await dRes.json();
      assert.equal(dEdition.createdBy, accounts.thirdUserId);
      assert.equal(dEdition.tenantId, accounts.thirdTenantId);
      const dEvent = db.prepare("SELECT * FROM commercial_events WHERE type = 'edition_created' AND detail_json LIKE ? ORDER BY rowid DESC LIMIT 1")
        .get(`%${dEdition.id}%`);
      assert.equal(dEvent.actor, accounts.thirdUserId);
      assert.equal(dEvent.account_id, accounts.thirdAccountId);
      assert.equal(dEvent.tenant_id, accounts.thirdTenantId);

      // C (org_admin, no cost) is still refused by the existing gate.
      const cRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: accounts.adminSession.cookie,
        body: { key: 'w169-c-edition', name: 'W169 C Edition', licenseModel: 'free' },
      });
      assert.equal(cRes.status, 403);
      assert.equal((await cRes.json()).code, 'authz/forbidden');
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM commercial_editions WHERE key = 'w169-c-edition'").get().n, 0);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Design studio created_by attribution (system + annotation).
// ---------------------------------------------------------------------------

test('V6.4 actor-template: design createSystem/addAnnotation record the verified session user and ignore body spoofing', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;

      // B creates its own design system; body createdBy is ignored.
      const bSystemRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/design/systems', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, name: 'W169 B System', createdBy: 'spoofed-created-by' },
      });
      assert.equal(bSystemRes.status, 201, await bSystemRes.clone().text());
      const bSystem = await bSystemRes.json();
      assert.equal(bSystem.createdBy, accounts.secondUserId);
      assert.equal(db.prepare('SELECT created_by FROM design_systems WHERE id = ?').get(bSystem.id).created_by,
        accounts.secondUserId);

      const bAnnotationRes = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/design/systems/${bSystem.id}/annotations`, {
          cookie: accounts.other.cookie,
          body: { comment: 'W169 B annotation', createdBy: 'owner' },
        });
      assert.equal(bAnnotationRes.status, 201, await bAnnotationRes.clone().text());
      const bAnnotationSystem = await bAnnotationRes.json();
      const bAnnotation = bAnnotationSystem.annotations.find((a) => a.comment === 'W169 B annotation');
      assert.ok(bAnnotation, 'annotation is returned');
      assert.equal(bAnnotation.createdBy, accounts.secondUserId);
      assert.equal(db.prepare('SELECT created_by FROM design_annotations WHERE id = ?').get(bAnnotation.id).created_by,
        accounts.secondUserId);

      // Owner session keeps the legacy sentinel on both rows.
      const ownerSystemRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/design/systems', {
        cookie: accounts.owner.cookie,
        body: { projectId: ownerProject, name: 'W169 Owner System', createdBy: accounts.secondUserId },
      });
      assert.equal(ownerSystemRes.status, 201, await ownerSystemRes.clone().text());
      const ownerSystem = await ownerSystemRes.json();
      assert.equal(ownerSystem.createdBy, 'owner');
      const ownerAnnotationRes = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/design/systems/${ownerSystem.id}/annotations`, {
          cookie: accounts.owner.cookie, body: { comment: 'W169 owner annotation', createdBy: accounts.secondUserId },
        });
      assert.equal(ownerAnnotationRes.status, 201, await ownerAnnotationRes.clone().text());
      const ownerAnnotation = (await ownerAnnotationRes.json()).annotations
        .find((a) => a.comment === 'W169 owner annotation');
      assert.equal(ownerAnnotation.createdBy, 'owner');

      // D cross-tenant cannot annotate owner/B system (no row written).
      const before = db.prepare('SELECT COUNT(*) AS n FROM design_annotations').get().n;
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST',
        `/api/v1/design/systems/${bSystem.id}/annotations`, {
          cookie: accounts.thirdSession.cookie, body: { comment: 'W169 cross-tenant annotation' },
        }), 'D annotation on B design system');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM design_annotations').get().n, before);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM design_annotations WHERE comment = 'W169 cross-tenant annotation'").get().n, 0);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Outcome economics created_by + own-scoped unscoped lists.
// ---------------------------------------------------------------------------

test('V6.4 actor-template: outcome economics records the session actor and unscoped lists are own-attributed before LIMIT', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const ownerProject = seedOwnerProject(runtime);
      const secondProject = accounts.second.projectId;
      const thirdProject = accounts.third.projectId;

      // B records with a spoofed createdBy: the verified user is stored.
      const bOutcome = await createOutcome(runtime.app, accounts.other.cookie, {
        projectId: secondProject, outcomeType: 'verified_feature', evidence: 'W169 B outcome',
        verifiedBy: 'W169 B verifier', createdBy: 'spoofed-created-by', occurredAt: '2026-01-01T00:00:00.000Z',
      });
      assert.equal(bOutcome.createdBy, accounts.secondUserId, 'body createdBy is ignored');
      assert.equal(db.prepare('SELECT created_by FROM outcome_events WHERE id = ?').get(bOutcome.id).created_by,
        accounts.secondUserId);
      const bUsage = await createUsage(runtime.app, accounts.other.cookie, {
        projectId: secondProject, costClass: 'local_estimated', amountUsd: 2, evidence: 'W169 B usage',
        recordedAt: '2026-01-01T00:00:00.000Z', createdBy: 'owner',
      });
      assert.equal(bUsage.createdBy, accounts.secondUserId, 'body createdBy is ignored');
      assert.equal(db.prepare('SELECT created_by FROM resource_usage WHERE id = ?').get(bUsage.id).created_by,
        accounts.secondUserId);

      // Owner keeps the 'owner' sentinel (never the body value).
      const ownerOutcome = await createOutcome(runtime.app, accounts.owner.cookie, {
        projectId: ownerProject, outcomeType: 'verified_feature', evidence: 'W169 owner outcome',
        verifiedBy: 'W169 owner verifier', createdBy: 'spoofed-created-by', occurredAt: '2026-01-02T00:00:00.000Z',
      });
      assert.equal(ownerOutcome.createdBy, 'owner');
      const ownerUsage = await createUsage(runtime.app, accounts.owner.cookie, {
        projectId: ownerProject, costClass: 'local_estimated', amountUsd: 3, evidence: 'W169 owner usage',
        recordedAt: '2026-01-02T00:00:00.000Z', createdBy: accounts.secondUserId,
      });
      assert.equal(ownerUsage.createdBy, 'owner');

      // D records in its own tenant.
      const dOutcome = await createOutcome(runtime.app, accounts.thirdSession.cookie, {
        projectId: thirdProject, outcomeType: 'verified_feature', evidence: 'W169 D outcome',
        verifiedBy: 'W169 D verifier', occurredAt: '2026-01-03T00:00:00.000Z',
      });
      assert.equal(dOutcome.createdBy, accounts.thirdUserId);
      const dUsage = await createUsage(runtime.app, accounts.thirdSession.cookie, {
        projectId: thirdProject, costClass: 'local_estimated', amountUsd: 1, evidence: 'W169 D usage',
        recordedAt: '2026-01-03T00:00:00.000Z',
      });
      assert.equal(dUsage.createdBy, accounts.thirdUserId);

      // Capture keeps the provenance sentinel 'capture' (used by
      // decodeUsageEvidence to classify captured vs manual rows).
      const captureRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/outcome-economics/usage/capture', {
        cookie: accounts.other.cookie,
        body: { projectId: secondProject, sourceKind: 'provider_usage_export', sourceReference: 'w169-capture',
          evidence: 'W169 capture evidence', currency: 'USD', recordedAt: '2026-01-04T00:00:00.000Z',
          rows: [{ lineRef: 'w169-line-1', costClass: 'local_estimated', amount: 1, amountUsd: 1, evidence: 'W169 captured row' }] },
      });
      assert.equal(captureRes.status, 201, await captureRes.clone().text());
      const captured = await captureRes.json();
      assert.equal(captured.records.length, 1);
      assert.equal(captured.records[0].createdBy, 'capture');
      assert.equal(db.prepare('SELECT created_by FROM resource_usage WHERE id = ?').get(captured.records[0].id).created_by, 'capture');

      // Seed > LIMIT 1000 newer rows attributed to the owner (and to D) in an
      // open transaction; the own-attribution predicate must run in SQL before
      // LIMIT 1000, so B's one older row is still returned.
      db.exec('BEGIN');
      for (let i = 0; i < 1010; i += 1) {
        const stamp = new Date(Date.parse('2027-01-01T00:00:00.000Z') + i * 1000).toISOString();
        seedOutcomeRow(db, { id: `oe_w169_hidden_${i}`, projectId: ownerProject, createdBy: 'owner',
          occurredAt: stamp, evidence: 'W169 hidden owner outcome' });
        seedUsageRow(db, { id: `ru_w169_hidden_${i}`, projectId: ownerProject, createdBy: 'owner',
          recordedAt: stamp, evidence: 'W169 hidden owner usage' });
      }
      db.exec('COMMIT');

      // Unscoped outcomes: B sees only its own row even though 1010 owner rows
      // are newer; C (org_admin, no cost) may still read outcomes (not cost).
      const bOutcomes = await getWithCookie(runtime.app, '/api/v1/outcome-economics/outcomes', accounts.other.cookie);
      assert.equal(bOutcomes.status, 200, await bOutcomes.clone().text());
      const bOutcomeRows = (await bOutcomes.json()).outcomes;
      assert.deepEqual(bOutcomeRows.map((row) => row.id), [bOutcome.id], 'own row survives the LIMIT window');
      assert.equal(bOutcomeRows.some((row) => row.createdBy === 'owner'), false);
      const cOutcomes = await getWithCookie(runtime.app, '/api/v1/outcome-economics/outcomes', accounts.adminSession.cookie);
      assert.equal(cOutcomes.status, 200, await cOutcomes.clone().text());
      assert.deepEqual((await cOutcomes.json()).outcomes, [], 'C has no attributed rows; never a global list');
      const dOutcomes = await getWithCookie(runtime.app, '/api/v1/outcome-economics/outcomes', accounts.thirdSession.cookie);
      assert.equal(dOutcomes.status, 200);
      assert.deepEqual((await dOutcomes.json()).outcomes.map((row) => row.id), [dOutcome.id]);

      // Unscoped usage: own rows only, and needs tenant cost authority (C is 403).
      const cUsage = await getWithCookie(runtime.app, '/api/v1/outcome-economics/usage', accounts.adminSession.cookie);
      assert.equal(cUsage.status, 403, await cUsage.clone().text());
      assert.equal((await cUsage.json()).code, 'authz/forbidden');
      const bUsageList = await getWithCookie(runtime.app, '/api/v1/outcome-economics/usage', accounts.other.cookie);
      assert.equal(bUsageList.status, 200, await bUsageList.clone().text());
      const bUsageRows = (await bUsageList.json()).usage;
      assert.deepEqual(bUsageRows.map((row) => row.id), [bUsage.id], 'manual own row only; capture is provenance-not-actor');
      assert.equal(bUsageRows.some((row) => row.createdBy === 'capture'), false);
      assert.equal(bUsageRows.some((row) => row.createdBy === 'owner'), false);
      const dUsageList = await getWithCookie(runtime.app, '/api/v1/outcome-economics/usage', accounts.thirdSession.cookie);
      assert.equal(dUsageList.status, 200);
      assert.deepEqual((await dUsageList.json()).usage.map((row) => row.id), [dUsage.id]);

      // Owner session is not a wildcard: own 'owner' rows only (LIMIT 1000),
      // never B/D rows and never the 'capture' provenance row.
      const ownerOutcomes = await getWithCookie(runtime.app, '/api/v1/outcome-economics/outcomes', accounts.owner.cookie);
      assert.equal(ownerOutcomes.status, 200, await ownerOutcomes.clone().text());
      const ownerOutcomeRows = (await ownerOutcomes.json()).outcomes;
      assert.equal(ownerOutcomeRows.length, 1000, 'service LIMIT 1000 still applies after the own filter');
      assert.equal(ownerOutcomeRows.every((row) => row.createdBy === 'owner'), true);
      assert.equal(ownerOutcomeRows.some((row) => row.id === bOutcome.id || row.id === dOutcome.id), false);
      const ownerUsageList = await getWithCookie(runtime.app, '/api/v1/outcome-economics/usage', accounts.owner.cookie);
      assert.equal(ownerUsageList.status, 200);
      const ownerUsageRows = (await ownerUsageList.json()).usage;
      assert.equal(ownerUsageRows.length, 1000);
      assert.equal(ownerUsageRows.every((row) => row.createdBy === 'owner'), true);
      assert.equal(ownerUsageRows.some((row) => row.id === bUsage.id || row.id === captured.records[0].id), false);

      // Explicit projectId keeps the project-authorized, unfiltered list:
      // owner read-shares its project with B, then B sees owner-created
      // outcome rows for that project (createdBy='owner') through project read.
      const shareRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie,
        body: { accountId: accounts.secondAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'] },
      });
      assert.equal(shareRes.status, 201, await shareRes.clone().text());
      const projectOutcomes = await getWithCookie(runtime.app,
        `/api/v1/outcome-economics/outcomes?projectId=${ownerProject}`, accounts.other.cookie);
      assert.equal(projectOutcomes.status, 200, await projectOutcomes.clone().text());
      const projectOutcomeRows = (await projectOutcomes.json()).outcomes;
      assert.equal(projectOutcomeRows.length, 1000, 'explicit project list is limited to the project rows');
      assert.ok(projectOutcomeRows.every((row) => row.projectId === ownerProject));
      assert.ok(projectOutcomeRows.some((row) => row.createdBy === 'owner'), 'project share exposes owner-attributed rows');
      assert.ok(projectOutcomeRows.some((row) => row.id.startsWith('oe_w169_hidden_')), 'project share is not filtered by created_by');

      // Cross-tenant D cannot read owner's project authors; unscoped list stays own.
      const dAfter = await getWithCookie(runtime.app, '/api/v1/outcome-economics/outcomes', accounts.thirdSession.cookie);
      assert.deepEqual((await dAfter.json()).outcomes.map((row) => row.id), [dOutcome.id]);

      // Signed-out requests still get 401 from the session gate.
      for (const path of ['/api/v1/outcome-economics/outcomes', '/api/v1/outcome-economics/usage']) {
        const res = await runtime.app.request(`http://localhost${path}`);
        assert.equal(res.status, 401, `${path} without a session`);
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Legacy free-text template created_by is NOT trusted as an ownership map.
//    Migration 0066 adds separate verified ownership; a session create now
//    stamps the verified account/tenant and ignores the body createdBy spoof.
// ---------------------------------------------------------------------------

test('V6.4 actor-template: startup_templates legacy created_by text is not used as an account mapping', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;

      // Insert a legacy (pre-0066) custom row directly: account_id/tenant_id
      // stay NULL and the legacy free-text created_by equals B's verified user
      // id. B must still not see it: free text is not an ownership predicate.
      const at = new Date().toISOString();
      db.prepare(`INSERT INTO startup_templates
        (id, name, category, description, version, builtin, config_json, created_by, created_at, updated_at)
        VALUES ('tpl_w169_legacy_custom','W169 Legacy Custom Template','custom',NULL,1,0,?,?,?,?)`)
        .run(JSON.stringify({ productBrief: 'W169 legacy custom' }), accounts.secondUserId, at, at);
      const legacyGetForB = await getWithCookie(runtime.app, '/api/v1/templates/tpl_w169_legacy_custom', accounts.other.cookie);
      assert.equal(legacyGetForB.status, 404, 'legacy NULL-ownership row is hidden from a non-owner session');
      assert.equal((await legacyGetForB.json()).code, 'authz/not-found');
      const legacyGetForOwner = await getWithCookie(runtime.app, '/api/v1/templates/tpl_w169_legacy_custom', accounts.owner.cookie);
      assert.equal(legacyGetForOwner.status, 200);

      // A session create now stamps the verified creator account/tenant (0066)
      // and ignores the body createdBy spoof.
      const bCreate = await requestWithCookie(runtime.app, 'POST', '/api/v1/templates', {
        cookie: accounts.other.cookie,
        body: { name: 'W169 B Template', category: 'custom', config: { productBrief: 'x' }, createdBy: 'owner' },
      });
      assert.equal(bCreate.status, 201, await bCreate.clone().text());
      const bTemplate = await bCreate.json();
      assert.equal(bTemplate.createdBy, accounts.secondUserId, 'session actor is the verified B user id');
      const bRow = db.prepare('SELECT * FROM startup_templates WHERE id = ?').get(bTemplate.id);
      assert.equal(bRow.created_by, accounts.secondUserId);
      assert.equal(bRow.account_id, accounts.secondAccountId);
      assert.equal(bRow.tenant_id, accounts.ownerTenantId);
      assert.equal(bRow.builtin, 0);

      // The owner session keeps the 'owner' sentinel even when the body spoofs
      // another user id, and its row is stamped with the owner account.
      const createRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/templates', {
        cookie: accounts.owner.cookie,
        body: { name: 'W169 Custom Template', category: 'custom', config: { productBrief: 'W169 custom' },
          createdBy: accounts.secondUserId },
      });
      assert.equal(createRes.status, 201, await createRes.clone().text());
      const custom = await createRes.json();
      assert.equal(custom.createdBy, 'owner', 'instance owner keeps the legacy sentinel; body createdBy is ignored');
      const ownerRow = db.prepare('SELECT * FROM startup_templates WHERE id = ?').get(custom.id);
      assert.equal(ownerRow.account_id, accounts.ownerAccountId);
      assert.equal(ownerRow.tenant_id, accounts.ownerTenantId);

      // B (same-tenant org_owner) is an admin of T1, so B now sees the owner's
      // account-owned custom template, but not the legacy NULL row above.
      const bList = await getWithCookie(runtime.app, '/api/v1/templates', accounts.other.cookie);
      assert.equal(bList.status, 200, await bList.clone().text());
      const bListBody = await bList.json();
      assert.equal(bListBody.templates.some((template) => template.id === 'tpl_w169_legacy_custom'), false,
        'created_by text must not act as an account ownership map');
      assert.ok(bListBody.templates.some((template) => template.id === custom.id && template.builtin === false),
        'same-tenant org_owner sees the new account-owned template');
      assert.ok(bListBody.templates.some((template) => template.id === bTemplate.id));
      const bGet = await getWithCookie(runtime.app, `/api/v1/templates/${encodeURIComponent(custom.id)}`, accounts.other.cookie);
      assert.equal(bGet.status, 200, await bGet.clone().text());
      const ownerGet = await getWithCookie(runtime.app, `/api/v1/templates/${encodeURIComponent(custom.id)}`, accounts.owner.cookie);
      assert.equal(ownerGet.status, 200);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Legacy unconfigured runtime keeps the 'owner' sentinels and global lists.
// ---------------------------------------------------------------------------

test('V6.4 actor-template: legacy unconfigured runtime keeps owner sentinels and global outcome lists', async () => {
  const temp = tempDatabase('shall-v64-actor-template-legacy-');
  try {
    await withAuthEnv({}, async () => {
      const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
      try {
        const db = runtime.db;
        db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
          .run('p_w169_legacy', runtime.bootstrap.workspaceId, 'W169 Legacy Project', 'greenfield', 'active');

        // Commercial edition: legacy body actor/createdBy is ignored; the
        // service default 'owner' is unchanged.
        const editionRes = await runtime.app.request('http://localhost/api/v1/commercial/editions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: 'w169-legacy-edition', name: 'W169 Legacy Edition', licenseModel: 'free',
            actor: 'spoofed-actor', createdBy: 'spoofed-created-by' }),
        });
        assert.equal(editionRes.status, 201, await editionRes.clone().text());
        const edition = await editionRes.json();
        assert.equal(edition.createdBy, 'owner');
        const event = db.prepare("SELECT * FROM commercial_events WHERE type = 'edition_created' ORDER BY rowid DESC LIMIT 1").get();
        assert.equal(event.actor, 'owner');

        // Design studio: default created_by 'owner' on both rows.
        const systemRes = await runtime.app.request('http://localhost/api/v1/design/systems', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: 'p_w169_legacy', name: 'W169 Legacy System', createdBy: 'spoofed-created-by' }),
        });
        assert.equal(systemRes.status, 201, await systemRes.clone().text());
        const system = await systemRes.json();
        assert.equal(system.createdBy, 'owner');
        const annotationRes = await runtime.app.request(`http://localhost/api/v1/design/systems/${system.id}/annotations`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ comment: 'W169 legacy annotation', createdBy: 'spoofed-created-by' }),
        });
        assert.equal(annotationRes.status, 201, await annotationRes.clone().text());
        const annotation = (await annotationRes.json()).annotations.find((a) => a.comment === 'W169 legacy annotation');
        assert.equal(annotation.createdBy, 'owner');

        // Outcome economics: legacy owner sentinel, body createdBy ignored.
        const outcomeRes = await runtime.app.request('http://localhost/api/v1/outcome-economics/outcomes', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: 'p_w169_legacy', outcomeType: 'verified_feature',
            evidence: 'W169 legacy outcome', verifiedBy: 'W169 legacy verifier', createdBy: 'spoofed-created-by' }),
        });
        assert.equal(outcomeRes.status, 201, await outcomeRes.clone().text());
        const outcome = await outcomeRes.json();
        assert.equal(outcome.createdBy, 'owner');
        const usageRes = await runtime.app.request('http://localhost/api/v1/outcome-economics/usage', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: 'p_w169_legacy', costClass: 'local_estimated', amountUsd: 1,
            evidence: 'W169 legacy usage', createdBy: 'spoofed-created-by' }),
        });
        assert.equal(usageRes.status, 201, await usageRes.clone().text());
        const usage = await usageRes.json();
        assert.equal(usage.createdBy, 'owner');

        // A capture row keeps the 'capture' provenance sentinel; legacy
        // unscoped lists still return all rows (no created_by filter).
        const captureRes = await runtime.app.request('http://localhost/api/v1/outcome-economics/usage/capture', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ projectId: 'p_w169_legacy', sourceKind: 'provider_usage_export',
            sourceReference: 'w169-legacy-capture', evidence: 'W169 legacy capture', currency: 'USD',
            rows: [{ lineRef: 'legacy-line-1', costClass: 'local_estimated', amount: 1, amountUsd: 1,
              evidence: 'W169 legacy captured row' }] }),
        });
        assert.equal(captureRes.status, 201, await captureRes.clone().text());
        const captured = await captureRes.json();
        assert.equal(captured.records[0].createdBy, 'capture');
        const outcomesList = await runtime.app.request('http://localhost/api/v1/outcome-economics/outcomes');
        assert.equal(outcomesList.status, 200);
        assert.ok((await outcomesList.json()).outcomes.some((row) => row.id === outcome.id));
        const usageList = await runtime.app.request('http://localhost/api/v1/outcome-economics/usage');
        assert.equal(usageList.status, 200);
        const usageIds = (await usageList.json()).usage.map((row) => row.id);
        assert.ok(usageIds.includes(usage.id));
        assert.ok(usageIds.includes(captured.records[0].id), 'legacy global usage list still returns capture rows');
      } finally { runtime.db.close(); }
    });
  } finally { temp.cleanup(); }
});

// V6.4 A05 custom startup-template ownership (migration 0066).
//
// Real auth-gated createApp over a temp SQLite file migrated through
// 0066_v64_template_ownership + the real loopback test IdP (imported here only;
// SHALL_TEST_ONLY_IDP=1). Principals:
//   O = instance owner account (tenant T1, org_owner of the bootstrap org)
//   B = org_owner of its own organization in T1 (same-tenant org_owner)
//   C = org_admin in O's organization (same-tenant org_admin)
//   D = org_owner in another tenant T2 (cross-tenant boundary)
//   E = engineer in O's organization, T1 (ordinary creator account)
//   F = engineer in O's organization, T1 (same-tenant non-admin, non-creator)
//
// Covered: additive 0066 columns/triggers + NULL legacy rows that stay
// owner-only even when legacy created_by text equals E's user id; session
// create/import ownership from the verified principal only (body spoof
// ignored); builtins shared unchanged for every signed-in user; creator +
// same-tenant org_owner/org_admin read/manage scope; cross-tenant 404; explicit
// project read/write shares do not grant custom-template access; createVersion
// inherits family ownership; duplicate/import stamp the acting account;
// instantiate uses the verified session actor; legacy unconfigured runtime
// unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { openStore, migrate } from '@shall/shall-store';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = resolve(HERE, '../../../packages/shall-store/migrations');
const MIGRATION_0066 = '0066_v64_template_ownership';
const MIGRATION_0067 = '0067_v66_schedules';
const MIGRATION_0069 = '0071_v8_marketplace_favorites_collections';

const CLIENT_ID = '1234567890-w181test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w181-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43181/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-18101', email: 'w181-owner@example.invalid', email_verified: true, name: 'W181 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-18102', email: 'w181-second@example.invalid', email_verified: true, name: 'W181 Second' });
const ADMIN_USER = Object.freeze({ sub: 'google-sub-admin-18103', email: 'w181-admin@example.invalid', email_verified: true, name: 'W181 Admin' });
const THIRD_USER = Object.freeze({ sub: 'google-sub-third-18104', email: 'w181-third@example.invalid', email_verified: true, name: 'W181 Third' });
const ENGINEER_USER = Object.freeze({ sub: 'google-sub-engineer-18105', email: 'w181-engineer@example.invalid', email_verified: true, name: 'W181 Engineer' });
const ENGINEER2_USER = Object.freeze({ sub: 'google-sub-engineer2-18106', email: 'w181-engineer2@example.invalid', email_verified: true, name: 'W181 Engineer Two' });
const IDP_USERS = [OWNER_USER, SECOND_USER, ADMIN_USER, THIRD_USER, ENGINEER_USER, ENGINEER2_USER];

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
      users: IDP_USERS, issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempDatabase(prefix = 'shall-v64-template-owner-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return { dir, dbPath: join(dir, 'template-owner.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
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
      verifiedAt: new Date().toISOString(), method: 'w181-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w181-test-verified-identity' } });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w181_second';
  const userId = 'u_w181_second_owner';
  const workspaceId = 'w_w181_second';
  const projectId = 'p_w181_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W181 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W181 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W181 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W181 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w181_third_tenant';
  const orgId = 'o_w181_third';
  const userId = 'u_w181_third_owner';
  const workspaceId = 'w_w181_third';
  const projectId = 'p_w181_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(tenantId, 'w181-third', 'W181 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, tenantId, 'W181 Third Tenant Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, tenantId, THIRD_USER.email, 'W181 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W181 Third Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W181 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

function createLegacyOrgOwner(runtime, { userId, email, displayName, orgId, tenantId }) {
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, tenantId, email, displayName, 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
}

// Normalized + legacy role downgrade (same three places the w58 core reads).
function setMembershipRole(runtime, userId, orgId, role) {
  runtime.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, userId);
  runtime.db.prepare('UPDATE org_members SET org_role = ? WHERE org_id = ? AND user_id = ?').run(role, orgId, userId);
  const membership = runtime.db.prepare(`SELECT m.id FROM shall_account_memberships m
    JOIN shall_accounts a ON a.id = m.account_id WHERE a.user_id = ? AND m.organization_id = ?`).get(userId, orgId);
  assert.ok(membership, 'membership normalized by the link');
  runtime.db.prepare('DELETE FROM shall_account_membership_roles WHERE membership_id = ?').run(membership.id);
  runtime.db.prepare('INSERT INTO shall_account_membership_roles (membership_id, role, granted_at) VALUES (?,?,?)')
    .run(membership.id, role, new Date().toISOString());
}

async function prepareAccounts(runtime) {
  const db = runtime.db;
  const ownerLegacy = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;
  await linkIdentity(runtime, { subject: OWNER_USER.sub, key: 'w181-link-owner' });

  const second = createSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w181-link-second' });

  const adminUserId = 'u_w181_admin';
  createLegacyOrgOwner(runtime, { userId: adminUserId, email: ADMIN_USER.email, displayName: 'W181 Admin', orgId: ownerOrgId, tenantId: ownerLegacy.tenant_id });
  await linkIdentity(runtime, { subject: ADMIN_USER.sub, ownerUserId: adminUserId, key: 'w181-link-admin' });
  setMembershipRole(runtime, adminUserId, ownerOrgId, 'org_admin');

  const engineerUserId = 'u_w181_engineer';
  createLegacyOrgOwner(runtime, { userId: engineerUserId, email: ENGINEER_USER.email, displayName: 'W181 Engineer', orgId: ownerOrgId, tenantId: ownerLegacy.tenant_id });
  await linkIdentity(runtime, { subject: ENGINEER_USER.sub, ownerUserId: engineerUserId, key: 'w181-link-engineer' });
  setMembershipRole(runtime, engineerUserId, ownerOrgId, 'engineer');

  const engineer2UserId = 'u_w181_engineer2';
  createLegacyOrgOwner(runtime, { userId: engineer2UserId, email: ENGINEER2_USER.email, displayName: 'W181 Engineer Two', orgId: ownerOrgId, tenantId: ownerLegacy.tenant_id });
  await linkIdentity(runtime, { subject: ENGINEER2_USER.sub, ownerUserId: engineer2UserId, key: 'w181-link-engineer2' });
  setMembershipRole(runtime, engineer2UserId, ownerOrgId, 'engineer');

  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId, key: 'w181-link-third' });

  const signed = {};
  for (let index = 0; index < IDP_USERS.length; index += 1) {
    signed[index] = await signIn(runtime.app, { params: { test_user: String(index) } });
  }
  const me = async (session) => (await getWithCookie(runtime.app, '/api/v1/auth/me', session.cookie)).json();
  const [ownerMe, secondMe, adminMe, thirdMe, engineerMe, engineer2Me] = await Promise.all(
    [0, 1, 2, 3, 4, 5].map((index) => me(signed[index])));
  assert.notEqual(ownerMe.principal.accountId, secondMe.principal.accountId);
  assert.notEqual(ownerMe.principal.tenantId, thirdMe.principal.tenantId);
  assert.equal(ownerMe.principal.tenantId, secondMe.principal.tenantId);
  assert.equal(ownerMe.principal.tenantId, engineerMe.principal.tenantId);
  assert.equal(ownerMe.principal.tenantId, engineer2Me.principal.tenantId);

  return {
    second, third,
    owner: signed[0], other: signed[1], adminSession: signed[2], thirdSession: signed[3],
    engineerSession: signed[4], engineer2Session: signed[5],
    ownerAccountId: ownerMe.principal.accountId,
    secondAccountId: secondMe.principal.accountId,
    adminAccountId: adminMe.principal.accountId,
    thirdAccountId: thirdMe.principal.accountId,
    engineerAccountId: engineerMe.principal.accountId,
    engineer2AccountId: engineer2Me.principal.accountId,
    ownerUserId: ownerMe.principal.userId,
    secondUserId: secondMe.principal.userId,
    adminUserId: adminMe.principal.userId,
    thirdUserId: thirdMe.principal.userId,
    engineerUserId: engineerMe.principal.userId,
    engineer2UserId: engineer2Me.principal.userId,
    ownerTenantId: ownerMe.principal.tenantId,
    thirdTenantId: thirdMe.principal.tenantId,
    ownerOrgId,
  };
}

function seedOwnerProject(runtime) {
  const projectId = 'p_w181_owner_project';
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, runtime.bootstrap.workspaceId, 'W181 Owner Project', 'greenfield', 'active');
  return projectId;
}

function insertLegacyTemplate(db, { id, name, createdBy }) {
  const at = new Date().toISOString();
  db.prepare(`INSERT INTO startup_templates
    (id, name, category, description, version, builtin, config_json, created_by, created_at, updated_at)
    VALUES (?, ?, 'custom', 'legacy pre-0066 custom template', 1, 0, ?, ?, ?, ?)`)
    .run(id, name, JSON.stringify({ productBrief: 'W181 legacy private brief' }), createdBy, at, at);
}

function templateRow(db, id) {
  return db.prepare('SELECT id, name, version, builtin, created_by, account_id, tenant_id FROM startup_templates WHERE id = ?').get(id) ?? null;
}

async function assertAuthzDenied(res, label) {
  const body = await res.json().catch(() => ({}));
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${JSON.stringify(body)}`);
  assert.match(String(body.code ?? ''), /^authz\//, `${label}: expected an authz code, got ${JSON.stringify(body)}`);
  return body;
}

async function listTemplateIds(app, cookie) {
  const res = await getWithCookie(app, '/api/v1/templates', cookie);
  assert.equal(res.status, 200, await res.clone().text());
  const body = await res.json();
  return body.templates.map((template) => template.id);
}

// ---------------------------------------------------------------------------
// 1. Migration 0066 is additive; NULL legacy rows stay owner-only; ownership
//    pair/immutability triggers fail closed.
// ---------------------------------------------------------------------------
function applyMigrationsThrough(db, lastVersionInclusive) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  const files = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql')).sort();
  const ran = [];
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (version > lastVersionInclusive) break;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
      db.prepare('INSERT INTO schema_migrations (version) VALUES (?)').run(version);
      db.exec('COMMIT');
      ran.push(version);
    } catch (error) {
      db.exec('ROLLBACK');
      throw new Error(`synthetic migration ${version} failed: ${error.message}`);
    }
  }
  return ran;
}

test('V6.4 template-owner: migration 0066 is additive, preserves NULL legacy rows and enforces ownership pair/immutability', () => {
  const temp = tempDatabase('shall-v64-template-owner-migration-');
  const db = openStore(temp.dbPath);
  try {
    const pre = applyMigrationsThrough(db, '0065_v64_ownership_columns');
    assert.equal(pre.length, 65);
    assert.equal(pre.at(-1), '0065_v64_ownership_columns');

    const at = '2026-12-22T00:00:00.000Z';
    db.prepare(`INSERT INTO startup_templates
      (id, name, category, description, version, builtin, config_json, created_by, created_at, updated_at)
      VALUES ('tpl_w181_legacy','W181 Legacy Template','custom','legacy row',1,0,'{"productBrief":"legacy"}','u_w181_free_text',?,?)`)
      .run(at, at);
    db.prepare(`INSERT INTO startup_templates
      (id, name, category, description, version, builtin, config_json, created_by, created_at, updated_at)
      VALUES ('tpl_w181_builtin_pre','W181 Builtin Pre','saas','builtin row',1,1,'{"productBrief":"builtin"}','builtin',?,?)`)
      .run(at, at);

    const ran = migrate(db);
    assert.deepEqual(ran, [MIGRATION_0066, MIGRATION_0067, '0069_v10_account_security', '0070_v8_marketplace_assets', MIGRATION_0069]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM startup_templates').get().n, 2, 'migration must not add or delete templates');

    const columns = db.prepare('PRAGMA table_info(startup_templates)').all().map((row) => row.name);
    assert.ok(columns.includes('account_id'), 'startup_templates.account_id');
    assert.ok(columns.includes('tenant_id'), 'startup_templates.tenant_id');
    const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_startup_templates_%'").all().map((row) => row.name));
    assert.ok(indexes.has('idx_startup_templates_account'));
    assert.ok(indexes.has('idx_startup_templates_tenant'));
    const triggers = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'startup_templates_ownership_%'").all().map((row) => row.name));
    assert.ok(triggers.has('startup_templates_ownership_pair_insert'));
    assert.ok(triggers.has('startup_templates_ownership_immutable_update'));

    const legacy = db.prepare('SELECT * FROM startup_templates WHERE id = ?').get('tpl_w181_legacy');
    assert.equal(legacy.created_by, 'u_w181_free_text', 'legacy free-text column untouched');
    assert.equal(legacy.account_id, null, 'legacy custom row stays NULL ownership (owner-only)');
    assert.equal(legacy.tenant_id, null);
    assert.equal(legacy.builtin, 0);
    const builtin = db.prepare('SELECT * FROM startup_templates WHERE id = ?').get('tpl_w181_builtin_pre');
    assert.equal(builtin.builtin, 1);
    assert.equal(builtin.account_id, null);
    assert.equal(builtin.tenant_id, null);

    const insert = (id, accountId, tenantId) => db.prepare(`INSERT INTO startup_templates
      (id, name, category, version, builtin, config_json, created_by, account_id, tenant_id)
      VALUES (?, ?, 'custom', 1, 0, '{}', 'owner', ?, ?)`).run(id, `W181 ${id}`, accountId, tenantId);
    assert.throws(() => insert('tpl_w181_half_account', 'acc_w181', null), /set together/);
    assert.throws(() => insert('tpl_w181_half_tenant', null, 't_w181'), /set together/);
    insert('tpl_w181_owned', 'acc_w181', 't_w181');
    const owned = templateRow(db, 'tpl_w181_owned');
    assert.equal(owned.account_id, 'acc_w181');
    assert.equal(owned.tenant_id, 't_w181');
    insert('tpl_w181_unowned', null, null);
    assert.equal(templateRow(db, 'tpl_w181_unowned').account_id, null);

    assert.throws(() => db.prepare("UPDATE startup_templates SET account_id = 'acc_other', tenant_id = 't_other' WHERE id = 'tpl_w181_legacy'").run(),
      /ownership is immutable/);
    assert.throws(() => db.prepare("UPDATE startup_templates SET account_id = 'acc_other' WHERE id = 'tpl_w181_owned'").run(),
      /ownership is immutable/);
    assert.throws(() => db.prepare("UPDATE startup_templates SET tenant_id = NULL WHERE id = 'tpl_w181_owned'").run(),
      /ownership is immutable/);
    assert.equal(templateRow(db, 'tpl_w181_legacy').account_id, null, 'failed UPDATE leaves the legacy row NULL');
    assert.equal(templateRow(db, 'tpl_w181_owned').account_id, 'acc_w181');
    // Non-ownership columns are still editable (the trigger is ownership-only).
    db.prepare("UPDATE startup_templates SET description = 'renamed' WHERE id = 'tpl_w181_legacy'").run();
    assert.equal(db.prepare('SELECT description FROM startup_templates WHERE id = ?').get('tpl_w181_legacy').description, 'renamed');

    assert.deepEqual(migrate(db), [], 'second migrate() is a no-op');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); temp.cleanup(); }
});

// ---------------------------------------------------------------------------
// 2. Signed-in read scope: creator + same-tenant org_owner/org_admin; builtins
//    shared; cross-tenant 404; read-only/write shares ignored; legacy NULL rows
//    stay instance-owner-only.
// ---------------------------------------------------------------------------
test('V6.4 template-owner: custom templates are creator + same-tenant admin scoped; builtins shared; legacy rows and shares cannot widen access', async () => {
  const idp = await startIdp();
  try {
    await withIsolationRuntime(idp, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const app = runtime.app;
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70, 'all 70 migrations applied');
      assert.equal(db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get().version, MIGRATION_0069);

      const legacyId = 'tpl_w181_legacy';
      insertLegacyTemplate(db, { id: legacyId, name: 'W181 Legacy Template', createdBy: accounts.engineerUserId });

      // Builtins: shared for every signed-in session (list/get/preview/export/scaffold).
      const ownerListBefore = await getWithCookie(app, '/api/v1/templates', accounts.owner.cookie);
      assert.equal(ownerListBefore.status, 200);
      const builtin = (await ownerListBefore.json()).templates.find((template) => template.builtin === true);
      assert.ok(builtin, 'builtin catalogue present');
      for (const session of [accounts.owner, accounts.other, accounts.adminSession, accounts.thirdSession, accounts.engineerSession, accounts.engineer2Session]) {
        const listIds = await listTemplateIds(app, session.cookie);
        assert.ok(listIds.includes(builtin.id), 'builtin is listed for every signed-in session');
        for (const suffix of ['', '/preview', '/export', '/scaffold', '/scaffold/export']) {
          const res = await getWithCookie(app, `/api/v1/templates/${encodeURIComponent(builtin.id)}${suffix}`, session.cookie);
          assert.equal(res.status, 200, `builtin ${suffix || 'get'} must stay shared: ${await res.clone().text()}`);
        }
      }
      // Builtin mutation is unchanged: owner-only.
      const rowsBeforeBuiltinMutation = db.prepare('SELECT COUNT(*) AS n FROM startup_templates').get().n;
      for (const [suffix, body] of [['versions', { config: { productBrief: 'x' } }], ['duplicate', { name: 'W181 Builtin Copy' }], ['instantiate', { name: 'W181 Builtin Project', workspaceId: runtime.bootstrap.workspaceId }]]) {
        const res = await requestWithCookie(app, 'POST', `/api/v1/templates/${encodeURIComponent(builtin.id)}/${suffix}`, { cookie: accounts.engineerSession.cookie, body });
        const denied = await assertAuthzDenied(res, `builtin ${suffix} for engineer`);
        assert.equal(denied.code, 'authz/forbidden');
      }
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM startup_templates').get().n, rowsBeforeBuiltinMutation, 'denied builtin mutations write nothing');

      // Legacy NULL-ownership row: only the instance owner session may read it.
      // The legacy created_by text equals E's verified user id and is ignored.
      for (const [name, session] of [['engineer', accounts.engineerSession], ['engineer2', accounts.engineer2Session], ['same-tenant org_owner', accounts.other], ['same-tenant org_admin', accounts.adminSession], ['cross-tenant', accounts.thirdSession]]) {
        for (const suffix of ['', '/preview', '/export', '/scaffold']) {
          const res = await getWithCookie(app, `/api/v1/templates/${encodeURIComponent(legacyId)}${suffix}`, session.cookie);
          const denied = await assertAuthzDenied(res, `legacy ${suffix || 'get'} for ${name}`);
          assert.equal(denied.code, 'authz/not-found', `legacy NULL row is hidden from ${name} (no existence oracle)`);
        }
        assert.equal((await listTemplateIds(app, session.cookie)).includes(legacyId), false, `legacy row is not listed for ${name}`);
      }
      const ownerLegacyGet = await getWithCookie(app, `/api/v1/templates/${legacyId}`, accounts.owner.cookie);
      assert.equal(ownerLegacyGet.status, 200, 'instance owner session keeps legacy NULL row access');
      assert.ok((await listTemplateIds(app, accounts.owner.cookie)).includes(legacyId));

      // E (engineer, ordinary creator) creates a template; body ownership fields are ignored.
      const spoof = {
        createdBy: 'owner', actor: 'owner', owner: 'owner', ownerId: accounts.ownerUserId,
        tenant: 'spoof-tenant', tenantId: accounts.thirdTenantId, accountId: accounts.ownerAccountId,
      };
      const engineerCreateRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.engineerSession.cookie,
        body: { name: 'W181 Engineer Template', category: 'custom', description: 'engineer-owned', config: { productBrief: 'W181 engineer-owned brief' }, ...spoof },
      });
      assert.equal(engineerCreateRes.status, 201, await engineerCreateRes.clone().text());
      const engineerTemplate = await engineerCreateRes.json();
      assert.equal(engineerTemplate.createdBy, accounts.engineerUserId, 'createdBy is the verified session actor');
      let row = templateRow(db, engineerTemplate.id);
      assert.equal(row.account_id, accounts.engineerAccountId, 'account_id is the verified creator account, not body accountId');
      assert.equal(row.tenant_id, accounts.ownerTenantId, 'tenant_id is the verified session tenant, not body tenantId');
      assert.equal(row.created_by, accounts.engineerUserId);
      assert.equal(row.builtin, 0);

      // O (instance owner session) keeps the 'owner' createdBy sentinel; body spoof ignored.
      const ownerCreateRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.owner.cookie,
        body: { name: 'W181 Owner Template', category: 'custom', config: { productBrief: 'W181 owner brief' },
          createdBy: accounts.secondUserId, actor: accounts.secondUserId, accountId: accounts.secondAccountId, tenantId: accounts.thirdTenantId },
      });
      assert.equal(ownerCreateRes.status, 201, await ownerCreateRes.clone().text());
      const ownerTemplate = await ownerCreateRes.json();
      assert.equal(ownerTemplate.createdBy, 'owner', 'instance owner keeps the legacy owner sentinel');
      row = templateRow(db, ownerTemplate.id);
      assert.equal(row.account_id, accounts.ownerAccountId);
      assert.equal(row.tenant_id, accounts.ownerTenantId);
      assert.equal(row.created_by, 'owner');

      // List matrix.
      const eList = await listTemplateIds(app, accounts.engineerSession.cookie);
      assert.ok(eList.includes(engineerTemplate.id), 'creator sees own custom template');
      assert.ok(eList.includes(builtin.id), 'creator still sees builtins');
      assert.equal(eList.includes(ownerTemplate.id), false, 'engineer does not see another account template');
      assert.equal(eList.includes(legacyId), false, 'engineer does not see legacy NULL row');
      const e2List = await listTemplateIds(app, accounts.engineer2Session.cookie);
      assert.equal(e2List.includes(engineerTemplate.id), false, 'same-tenant non-admin non-creator does not see the template');
      assert.equal(e2List.includes(ownerTemplate.id), false);
      assert.ok(e2List.includes(builtin.id));
      for (const [name, session] of [['same-tenant org_owner', accounts.other], ['same-tenant org_admin', accounts.adminSession], ['instance owner', accounts.owner]]) {
        const ids = await listTemplateIds(app, session.cookie);
        assert.ok(ids.includes(engineerTemplate.id), `${name} sees the tenant custom template`);
        assert.ok(ids.includes(ownerTemplate.id), `${name} sees the tenant owner custom template`);
        assert.ok(ids.includes(builtin.id));
        assert.equal(ids.includes(legacyId), name === 'instance owner', `${name} legacy list scope`);
      }
      const dList = await listTemplateIds(app, accounts.thirdSession.cookie);
      assert.equal(dList.includes(engineerTemplate.id), false, 'cross-tenant list excludes T1 custom template');
      assert.equal(dList.includes(ownerTemplate.id), false);
      assert.equal(dList.includes(legacyId), false);
      assert.ok(dList.includes(builtin.id), 'cross-tenant still sees builtin static guidance');

      // D creates its own T2 custom row: D sees it, but T1 sessions (including
      // the instance-owner session) cannot read it (no cross-tenant wildcard).
      const dCreateRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.thirdSession.cookie,
        body: { name: 'W181 Third Tenant Template', category: 'custom', config: { productBrief: 'T2 brief' },
          createdBy: 'owner', accountId: accounts.ownerAccountId, tenantId: accounts.ownerTenantId },
      });
      assert.equal(dCreateRes.status, 201, await dCreateRes.clone().text());
      const dTemplate = await dCreateRes.json();
      const dTemplateRow = templateRow(db, dTemplate.id);
      assert.equal(dTemplateRow.account_id, accounts.thirdAccountId);
      assert.equal(dTemplateRow.tenant_id, accounts.thirdTenantId);
      assert.equal((await listTemplateIds(app, accounts.thirdSession.cookie)).includes(dTemplate.id), true);
      for (const [name, session] of [['instance owner', accounts.owner], ['same-tenant T1 org_owner', accounts.other], ['T1 engineer', accounts.engineerSession]]) {
        assert.equal((await listTemplateIds(app, session.cookie)).includes(dTemplate.id), false, `${name} does not list a foreign-tenant template`);
        const res = await getWithCookie(app, `/api/v1/templates/${dTemplate.id}`, session.cookie);
        const denied = await assertAuthzDenied(res, `${name} foreign-tenant template`);
        assert.equal(denied.code, 'authz/not-found', `${name} gets 404 for a foreign-tenant template`);
      }

      // Same-name families are independent: F's same-name custom template must
      // not hide E's family from E/admin lists, and a custom template named like
      // a builtin must not hide the builtin from any session.
      const sameName = 'W181 Same Name';
      const eSameRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.engineerSession.cookie,
        body: { name: sameName, category: 'custom', config: { productBrief: 'E same name' } },
      });
      assert.equal(eSameRes.status, 201, await eSameRes.clone().text());
      const eSame = await eSameRes.json();
      const fSameRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.engineer2Session.cookie,
        body: { name: sameName, category: 'custom', config: { productBrief: 'F same name' } },
      });
      assert.equal(fSameRes.status, 201, await fSameRes.clone().text());
      const fSame = await fSameRes.json();
      assert.equal(templateRow(db, eSame.id).account_id, accounts.engineerAccountId);
      assert.equal(templateRow(db, fSame.id).account_id, accounts.engineer2AccountId);
      const eShadowList = await listTemplateIds(app, accounts.engineerSession.cookie);
      assert.ok(eShadowList.includes(eSame.id), 'creator list keeps its same-name family');
      assert.equal(eShadowList.includes(fSame.id), false);
      const fShadowList = await listTemplateIds(app, accounts.engineer2Session.cookie);
      assert.ok(fShadowList.includes(fSame.id));
      assert.equal(fShadowList.includes(eSame.id), false);
      const adminShadowList = await listTemplateIds(app, accounts.other.cookie);
      assert.ok(adminShadowList.includes(eSame.id) && adminShadowList.includes(fSame.id), 'admin list sees both same-name families');

      const namedRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.engineerSession.cookie,
        body: { name: builtin.name, category: 'custom', config: { productBrief: 'custom using builtin name' } },
      });
      assert.equal(namedRes.status, 201, await namedRes.clone().text());
      const builtinNamed = await namedRes.json();
      assert.ok((await listTemplateIds(app, accounts.thirdSession.cookie)).includes(builtin.id),
        'builtin is still listed after a same-name custom template exists');
      assert.equal((await listTemplateIds(app, accounts.thirdSession.cookie)).includes(builtinNamed.id), false,
        'cross-tenant does not see the same-name custom');
      const ownerBoth = await listTemplateIds(app, accounts.owner.cookie);
      assert.ok(ownerBoth.includes(builtin.id) && ownerBoth.includes(builtinNamed.id));

      // Get/preview/export/scaffold matrix for the engineer-owned custom row.
      for (const suffix of ['', '/preview', '/export', '/scaffold', '/scaffold/export']) {
        const own = await getWithCookie(app, `/api/v1/templates/${engineerTemplate.id}${suffix}`, accounts.engineerSession.cookie);
        assert.equal(own.status, 200, `creator read ${suffix || 'get'} allowed: ${await own.clone().text()}`);
        for (const [name, session] of [['same-tenant org_owner', accounts.other], ['same-tenant org_admin', accounts.adminSession], ['instance owner', accounts.owner]]) {
          const res = await getWithCookie(app, `/api/v1/templates/${engineerTemplate.id}${suffix}`, session.cookie);
          assert.equal(res.status, 200, `${name} read ${suffix || 'get'} allowed: ${await res.clone().text()}`);
        }
        const nonAdmin = await getWithCookie(app, `/api/v1/templates/${engineerTemplate.id}${suffix}`, accounts.engineer2Session.cookie);
        const nonAdminDenied = await assertAuthzDenied(nonAdmin, `engineer2 read ${suffix || 'get'}`);
        assert.equal(nonAdminDenied.code, 'authz/forbidden', 'same-tenant non-admin non-creator is forbidden');
        const foreign = await getWithCookie(app, `/api/v1/templates/${engineerTemplate.id}${suffix}`, accounts.thirdSession.cookie);
        const foreignDenied = await assertAuthzDenied(foreign, `cross-tenant read ${suffix || 'get'}`);
        assert.equal(foreignDenied.code, 'authz/not-found', 'cross-tenant gets 404 authz/not-found');
      }

      // Mutators: same scope as manage; body ownership/actor spoof ignored.
      const e2Version = await requestWithCookie(app, 'POST', `/api/v1/templates/${engineerTemplate.id}/versions`, {
        cookie: accounts.engineer2Session.cookie, body: { config: { productBrief: 'nope' } },
      });
      assert.equal((await assertAuthzDenied(e2Version, 'engineer2 version')).code, 'authz/forbidden');
      const dVersion = await requestWithCookie(app, 'POST', `/api/v1/templates/${engineerTemplate.id}/versions`, {
        cookie: accounts.thirdSession.cookie, body: { config: { productBrief: 'nope' } },
      });
      assert.equal((await assertAuthzDenied(dVersion, 'cross-tenant version')).code, 'authz/not-found');
      assert.equal((await listTemplateIds(app, accounts.engineerSession.cookie)).filter((id) => id === engineerTemplate.id).length, 1);

      // Explicit project shares do not grant custom-template access.
      const ownerProject = seedOwnerProject(runtime);
      const shareRead = await requestWithCookie(app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie,
        body: { accountId: accounts.engineerAccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read'] },
      });
      assert.equal(shareRead.status, 201, await shareRead.clone().text());
      const shareWrite = await requestWithCookie(app, 'POST', '/api/v1/shares', {
        cookie: accounts.owner.cookie,
        body: { accountId: accounts.engineer2AccountId, resourceType: 'project', resourceId: ownerProject, actions: ['read', 'write'] },
      });
      assert.equal(shareWrite.status, 201, await shareWrite.clone().text());
      // Prove both grantees really hold the live project share...
      for (const session of [accounts.engineerSession, accounts.engineer2Session]) {
        const projectRes = await getWithCookie(app, `/api/v1/projects/${ownerProject}/context`, session.cookie);
        assert.equal(projectRes.status, 200, `live project share works: ${await projectRes.clone().text()}`);
      }
      // ...yet neither share opens the owner's custom template.
      for (const [name, session] of [['read-share engineer', accounts.engineerSession], ['write-share engineer2', accounts.engineer2Session]]) {
        for (const suffix of ['', '/preview', '/export', '/scaffold']) {
          const res = await getWithCookie(app, `/api/v1/templates/${ownerTemplate.id}${suffix}`, session.cookie);
          const denied = await assertAuthzDenied(res, `${name} custom template ${suffix || 'get'}`);
          assert.equal(denied.code, 'authz/forbidden');
        }
        assert.equal((await listTemplateIds(app, session.cookie)).includes(ownerTemplate.id), false);
        const ver = await requestWithCookie(app, 'POST', `/api/v1/templates/${ownerTemplate.id}/versions`, {
          cookie: session.cookie, body: { config: { productBrief: 'share cannot manage' } },
        });
        assert.equal((await assertAuthzDenied(ver, `${name} custom template version`)).code, 'authz/forbidden');
      }
      assert.equal((await listTemplateIds(app, accounts.engineerSession.cookie)).includes(engineerTemplate.id), true, 'creator access remains after shares');
    });
  } finally { await idp.close(); }
});

// ---------------------------------------------------------------------------
// 3. Version inheritance, duplicate/import stamping and instantiate actor.
// ---------------------------------------------------------------------------
test('V6.4 template-owner: createVersion inherits family ownership; duplicate/import stamp the acting account; instantiate uses the verified actor', async () => {
  const idp = await startIdp();
  try {
    await withIsolationRuntime(idp, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const app = runtime.app;

      const engineerTemplate = await (await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.engineerSession.cookie,
        body: { name: 'W181 Versioned Template', category: 'custom', config: { productBrief: 'v1 brief' } },
      })).json();

      // B (same-tenant org_owner) creates a new version: row actor is B, ownership
      // stays with the source family (E), and body ownership/actor are ignored.
      const v2Res = await requestWithCookie(app, 'POST', `/api/v1/templates/${engineerTemplate.id}/versions`, {
        cookie: accounts.other.cookie,
        body: { config: { productBrief: 'v2 brief' }, createdBy: 'spoof', actor: accounts.thirdUserId,
          accountId: accounts.thirdAccountId, tenantId: accounts.thirdTenantId },
      });
      assert.equal(v2Res.status, 201, await v2Res.clone().text());
      const v2 = await v2Res.json();
      assert.equal(v2.version, 2);
      assert.equal(v2.createdBy, accounts.secondUserId, 'version created_by is the verified actor');
      const v2Row = templateRow(db, v2.id);
      assert.equal(v2Row.account_id, accounts.engineerAccountId, 'version inherits the source account ownership');
      assert.equal(v2Row.tenant_id, accounts.ownerTenantId, 'version inherits the source tenant');
      assert.equal(v2Row.created_by, accounts.secondUserId);
      const eGetV2 = await getWithCookie(app, `/api/v1/templates/${v2.id}`, accounts.engineerSession.cookie);
      assert.equal(eGetV2.status, 200, 'the creator account keeps access to the edited template family');
      const eListAfterV2 = await listTemplateIds(app, accounts.engineerSession.cookie);
      assert.ok(eListAfterV2.includes(v2.id), 'creator list shows the latest version');
      assert.equal(eListAfterV2.includes(engineerTemplate.id), false, 'list shows only the latest version per name');
      assert.equal((await getWithCookie(app, `/api/v1/templates/${v2.id}`, accounts.engineer2Session.cookie)).status, 403);
      assert.equal((await getWithCookie(app, `/api/v1/templates/${v2.id}`, accounts.thirdSession.cookie)).status, 404);

      // E duplicates its own template: new family row is stamped with E's verified
      // account, createdBy is E, body ownership/actor ignored.
      const copyRes = await requestWithCookie(app, 'POST', `/api/v1/templates/${v2.id}/duplicate`, {
        cookie: accounts.engineerSession.cookie,
        body: { name: 'W181 Engineer Copy', createdBy: 'owner', actor: 'owner',
          accountId: accounts.ownerAccountId, tenantId: accounts.thirdTenantId },
      });
      assert.equal(copyRes.status, 201, await copyRes.clone().text());
      const copy = await copyRes.json();
      assert.equal(copy.version, 1);
      assert.equal(copy.createdBy, accounts.engineerUserId);
      const copyRow = templateRow(db, copy.id);
      assert.equal(copyRow.account_id, accounts.engineerAccountId);
      assert.equal(copyRow.tenant_id, accounts.ownerTenantId);
      assert.equal(copyRow.created_by, accounts.engineerUserId);
      assert.equal((await listTemplateIds(app, accounts.engineerSession.cookie)).includes(copy.id), true);

      // Export by E then import by F: F owns the imported row; E cannot see it.
      const exportedRes = await getWithCookie(app, `/api/v1/templates/${copy.id}/export`, accounts.engineerSession.cookie);
      assert.equal(exportedRes.status, 200);
      const exported = await exportedRes.json();
      assert.equal(exported.format, 'shall-template-v1');
      const importedRes = await requestWithCookie(app, 'POST', '/api/v1/templates/import', {
        cookie: accounts.engineer2Session.cookie,
        body: { template: exported, name: 'W181 Imported Template', createdBy: 'owner', actor: 'owner',
          accountId: accounts.ownerAccountId, tenantId: accounts.thirdTenantId },
      });
      assert.equal(importedRes.status, 201, await importedRes.clone().text());
      const imported = await importedRes.json();
      assert.equal(imported.createdBy, accounts.engineer2UserId);
      const importedRow = templateRow(db, imported.id);
      assert.equal(importedRow.account_id, accounts.engineer2AccountId);
      assert.equal(importedRow.tenant_id, accounts.ownerTenantId);
      assert.equal(importedRow.created_by, accounts.engineer2UserId);
      assert.equal((await listTemplateIds(app, accounts.engineer2Session.cookie)).includes(imported.id), true);
      assert.equal((await getWithCookie(app, `/api/v1/templates/${imported.id}`, accounts.engineerSession.cookie)).status, 403,
        'importing does not make F template readable by E');

      // Version of a legacy NULL row inherits NULL ownership (no laundering into
      // a tenant-visible row); only the instance owner may create it.
      const legacyId = 'tpl_w181_legacy_version_source';
      insertLegacyTemplate(db, { id: legacyId, name: 'W181 Legacy Version Source', createdBy: accounts.engineerUserId });
      const eLegacyVersion = await requestWithCookie(app, 'POST', `/api/v1/templates/${legacyId}/versions`, {
        cookie: accounts.engineerSession.cookie, body: { config: { productBrief: 'nope' } },
      });
      assert.equal((await assertAuthzDenied(eLegacyVersion, 'engineer legacy version')).code, 'authz/not-found');
      const ownerVersionRes = await requestWithCookie(app, 'POST', `/api/v1/templates/${legacyId}/versions`, {
        cookie: accounts.owner.cookie, body: { config: { productBrief: 'owner legacy v2' }, accountId: accounts.secondAccountId, tenantId: accounts.ownerTenantId },
      });
      assert.equal(ownerVersionRes.status, 201, await ownerVersionRes.clone().text());
      const legacyV2 = await ownerVersionRes.json();
      assert.equal(legacyV2.createdBy, 'owner');
      const legacyV2Row = templateRow(db, legacyV2.id);
      assert.equal(legacyV2Row.account_id, null, 'legacy family ownership stays NULL (owner-only)');
      assert.equal(legacyV2Row.tenant_id, null, 'body ownership cannot attribute a legacy version');
      assert.equal((await getWithCookie(app, `/api/v1/templates/${legacyV2.id}`, accounts.other.cookie)).status, 404);
      assert.equal((await getWithCookie(app, `/api/v1/templates/${legacyV2.id}`, accounts.owner.cookie)).status, 200);

      // Instantiate: B is org_owner of its own workspace and owns the template.
      // The created project/specification actor is B's verified user id (body
      // actor ignored) and the template ownership is unchanged.
      const bTemplateRes = await requestWithCookie(app, 'POST', '/api/v1/templates', {
        cookie: accounts.other.cookie,
        body: { name: 'W181 B Instantiate Template', category: 'custom', config: { productBrief: 'B instantiate brief' } },
      });
      assert.equal(bTemplateRes.status, 201, await bTemplateRes.clone().text());
      const bTemplate = await bTemplateRes.json();
      const beforeProjects = db.prepare('SELECT COUNT(*) AS n FROM projects').get().n;
      const instRes = await requestWithCookie(app, 'POST', `/api/v1/templates/${bTemplate.id}/instantiate`, {
        cookie: accounts.other.cookie,
        body: { name: 'W181 Instantiated Project', workspaceId: accounts.second.workspaceId, actor: accounts.thirdUserId, createdBy: 'owner' },
      });
      assert.equal(instRes.status, 201, await instRes.clone().text());
      const inst = await instRes.json();
      assert.equal(inst.project.workspace_id, accounts.second.workspaceId);
      assert.equal(inst.project.template_id, bTemplate.id);
      assert.equal(inst.project.template_version, 1);
      assert.equal(inst.specification.createdBy, accounts.secondUserId, 'specification actor is the verified session user');
      assert.equal(db.prepare('SELECT created_by FROM specifications WHERE id = ?').get(inst.specification.id).created_by, accounts.secondUserId);
      assert.ok(db.prepare('SELECT COUNT(*) AS n FROM projects').get().n === beforeProjects + 1);
      const bTemplateAfter = templateRow(db, bTemplate.id);
      assert.equal(bTemplateAfter.account_id, accounts.secondAccountId);
      assert.equal(bTemplateAfter.tenant_id, accounts.ownerTenantId);

      // Cross-tenant + non-admin non-creator cannot instantiate B's template.
      const dInst = await requestWithCookie(app, 'POST', `/api/v1/templates/${bTemplate.id}/instantiate`, {
        cookie: accounts.thirdSession.cookie,
        body: { name: 'W181 Cross Tenant Project', workspaceId: accounts.second.workspaceId },
      });
      assert.equal((await assertAuthzDenied(dInst, 'cross-tenant instantiate')).code, 'authz/not-found');
      const fInst = await requestWithCookie(app, 'POST', `/api/v1/templates/${bTemplate.id}/instantiate`, {
        cookie: accounts.engineer2Session.cookie,
        body: { name: 'W181 Engineer Instantiate', workspaceId: accounts.second.workspaceId },
      });
      assert.equal((await assertAuthzDenied(fInst, 'engineer2 instantiate')).code, 'authz/forbidden');
      // A tenant admin can manage B's template, but instantiating into B's
      // workspace still needs the w58 workspace write action (C only belongs to
      // the bootstrap org).
      const cInst = await requestWithCookie(app, 'POST', `/api/v1/templates/${bTemplate.id}/instantiate`, {
        cookie: accounts.adminSession.cookie,
        body: { name: 'W181 Admin Instantiate', workspaceId: accounts.second.workspaceId },
      });
      const cInstDenied = await assertAuthzDenied(cInst, 'org_admin without workspace write instantiate');
      assert.match(String(cInstDenied.code), /^authz\//);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM projects').get().n, beforeProjects + 1, 'denied instantiations create no project');
    });
  } finally { await idp.close(); }
});

// ---------------------------------------------------------------------------
// 4. Legacy unconfigured runtime: owner sentinel + body createdBy unchanged,
//    ownership ids never accepted from the body, re-migrated head is 66.
// ---------------------------------------------------------------------------
test('V6.4 template-owner: legacy unconfigured template routes keep the owner sentinel and ignore caller-supplied ownership ids', async () => {
  const temp = tempDatabase('shall-v64-template-owner-legacy-');
  try {
    await withAuthEnv({}, async () => {
      const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
      try {
        const db = runtime.db;
        const app = runtime.app;
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70);
        assert.equal(db.prepare('SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1').get().version, MIGRATION_0069);
        const list = await app.request('http://localhost/api/v1/templates');
        assert.equal(list.status, 200);
        const builtins = (await list.json()).templates;
        assert.ok(builtins.length >= 5 && builtins.every((template) => template.builtin === true));

        const createdRes = await app.request('http://localhost/api/v1/templates', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'W181 Legacy Created Template', category: 'custom', config: { productBrief: 'legacy brief' },
            createdBy: 'legacy-body-created-by', accountId: 'spoof-account', tenantId: 'spoof-tenant' }),
        });
        assert.equal(createdRes.status, 201, await createdRes.clone().text());
        const created = await createdRes.json();
        assert.equal(created.createdBy, 'legacy-body-created-by', 'legacy unconfigured create keeps body createdBy behaviour');
        let row = templateRow(db, created.id);
        assert.equal(row.account_id, null, 'legacy path never accepts body accountId');
        assert.equal(row.tenant_id, null, 'legacy path never accepts body tenantId');
        assert.equal(row.created_by, 'legacy-body-created-by');
        const legacyList = await (await app.request('http://localhost/api/v1/templates')).json();
        assert.ok(legacyList.templates.some((template) => template.id === created.id), 'legacy list remains global for the legacy runtime');

        const exported = await (await app.request(`http://localhost/api/v1/templates/${created.id}/export`)).json();
        const importedRes = await app.request('http://localhost/api/v1/templates/import', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ template: exported, name: 'W181 Legacy Imported Template', actor: 'legacy-import-actor',
            accountId: 'spoof-account', tenantId: 'spoof-tenant' }),
        });
        assert.equal(importedRes.status, 201, await importedRes.clone().text());
        const imported = await importedRes.json();
        row = templateRow(db, imported.id);
        assert.equal(row.created_by, 'legacy-import-actor');
        assert.equal(row.account_id, null);
        assert.equal(row.tenant_id, null);

        const dupRes = await app.request(`http://localhost/api/v1/templates/${created.id}/duplicate`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'W181 Legacy Copy Template', actor: 'legacy-dup-actor', accountId: 'spoof-account', tenantId: 'spoof-tenant' }),
        });
        assert.equal(dupRes.status, 201, await dupRes.clone().text());
        const dup = await dupRes.json();
        row = templateRow(db, dup.id);
        assert.equal(row.created_by, 'legacy-dup-actor');
        assert.equal(row.account_id, null);
        assert.equal(row.tenant_id, null);

        const versionRes = await app.request(`http://localhost/api/v1/templates/${created.id}/versions`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ config: { productBrief: 'legacy v2 brief' }, actor: 'legacy-version-actor',
            accountId: 'spoof-account', tenantId: 'spoof-tenant' }),
        });
        assert.equal(versionRes.status, 201, await versionRes.clone().text());
        const version = await versionRes.json();
        row = templateRow(db, version.id);
        assert.equal(row.created_by, 'legacy-version-actor');
        assert.equal(row.account_id, null);
        assert.equal(row.tenant_id, null);

        const instRes = await app.request(`http://localhost/api/v1/templates/${created.id}/instantiate`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'W181 Legacy Instantiated', workspaceId: runtime.bootstrap.workspaceId }),
        });
        assert.equal(instRes.status, 201, await instRes.clone().text());
        const inst = await instRes.json();
        assert.equal(inst.project.workspace_id, runtime.bootstrap.workspaceId);
        assert.equal(inst.project.template_id, created.id);
      } finally { runtime.db.close(); }
    });
  } finally { temp.cleanup(); }
});

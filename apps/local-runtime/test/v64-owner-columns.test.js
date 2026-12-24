// V6.4 A05 follow-up — additive ownership columns for previously owner-only
// event feeds (migration 0065). Real auth-gated createApp on a temp SQLite file
// (real migrations 0001–0065) and the real loopback test IdP (imported here
// only; SHALL_TEST_ONLY_IDP=1):
//   A = instance owner account (linked to bootstrap.owner)
//   B = org_owner of its own organization in the SAME tenant
//   D = org_owner in a DIFFERENT tenant (cross-tenant isolation)
//
// Proves for model-evolution/events, plugins/:id/events and commercial/events:
//   * the verified session actor is stamped into the new ownership columns on
//     event-producing mutations (body-supplied actor text cannot override it);
//   * list filtering happens IN SQL BEFORE the service LIMIT, using only the
//     caller's account / w58-readable projects / w58-readable organizations;
//   * legacy rows with NULL ownership stay visible only on the session-free
//     unconfigured legacy runtime (V6.5 A09 D2: the instance-owner session is
//     filtered by the same account/tenant/project predicate as any session);
//   * only the unconfigured legacy runtime keeps the previous full-feed behaviour;
//   * mutations around these feeds stay owner-only (no privilege escalation)
//     and a cross-tenant scope id is rejected before any event is written.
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
const MIGRATION_0065 = '0065_v64_ownership_columns';
const MIGRATION_0066 = '0066_v64_template_ownership';
const MIGRATION_0067 = '0067_v66_schedules';
const MIGRATION_0069 = '0071_v8_marketplace_favorites_collections';

const CLIENT_ID = '1234567890-w132test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w132-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43106/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-13201', email: 'w132-owner@example.invalid', email_verified: true,
  name: 'W132 Owner', picture: 'https://example.invalid/w132-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-13202', email: 'w132-second@example.invalid', email_verified: true,
  name: 'W132 Second', picture: 'https://example.invalid/w132-second.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-third-13203', email: 'w132-third@example.invalid', email_verified: true,
  name: 'W132 Third', picture: 'https://example.invalid/w132-third.png',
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
      users: [OWNER_USER, SECOND_USER, THIRD_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempDatabase(prefix = 'shall-v64-owner-columns-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return {
    dir,
    dbPath: join(dir, 'owner-columns.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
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
      verifiedAt: new Date().toISOString(), method: 'w132-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w132-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w132-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w132_second';
  const userId = 'u_w132_second_owner';
  const workspaceId = 'w_w132_second';
  const projectId = 'p_w132_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W132 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W132 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W132 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W132 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

function createThirdTenantAccount(runtime) {
  const tenantId = 't_w132_third_tenant';
  const orgId = 'o_w132_third';
  const userId = 'u_w132_third_owner';
  const workspaceId = 'w_w132_third';
  const projectId = 'p_w132_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w132-third', 'W132 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W132 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W132 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W132 Third Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W132 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId });

  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const thirdSession = await signIn(runtime.app, { params: { test_user: '2' } });

  const me = async (session) => (await getWithCookie(runtime.app, '/api/v1/auth/me', session.cookie)).json();
  const [ownerMe, otherMe, thirdMe] = await Promise.all(
    [owner, other, thirdSession].map(me));
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  assert.notEqual(ownerMe.principal.tenantId, thirdMe.principal.tenantId);

  return {
    second, third, owner, other, thirdSession,
    ownerAccountId: ownerMe.principal.accountId,
    ownerTenantId: ownerMe.principal.tenantId,
    secondAccountId: otherMe.principal.accountId,
    thirdAccountId: thirdMe.principal.accountId,
    thirdTenantId: thirdMe.principal.tenantId,
  };
}

function seedOwnerProject(runtime) {
  const projectId = 'p_w132_owner';
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, runtime.bootstrap.workspaceId, 'W132 Owner Project', 'greenfield', 'active');
  const ownerOrgId = runtime.db.prepare('SELECT org_id FROM workspaces WHERE id = ?')
    .get(runtime.bootstrap.workspaceId).org_id;
  return { projectId, ownerOrgId };
}

function insertModelEvent(db, {
  id, createdAt, accountId = null, tenantId = null, projectId = null,
  taskCategory = 'code_generation', type = 'promote',
}) {
  db.prepare(`INSERT INTO model_promotion_events
    (id, task_category, type, from_identifier, to_identifier, actor, evidence, created_at, account_id, tenant_id, project_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, taskCategory, type, 'champ-origin', 'cand-origin', 'synthetic', 'synthetic evidence',
      createdAt, accountId, tenantId, projectId);
}

function insertCommercialEvent(db, {
  id, tenantId, createdAt, accountId = null, organizationId = null, projectId = null,
  type = 'edition_created',
}) {
  db.prepare(`INSERT INTO commercial_events
    (id, tenant_id, type, actor, detail_json, created_at, account_id, organization_id, project_id)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, tenantId, type, 'synthetic', '{}', createdAt, accountId, organizationId, projectId);
}

function insertPluginEvent(db, { id, pluginId, createdAt, accountId = null, tenantId = null, type = 'installed' }) {
  db.prepare(`INSERT INTO plugin_events
    (id, plugin_id, type, details_json, created_at, account_id, tenant_id)
    VALUES (?,?,?,?,?,?,?)`)
    .run(id, pluginId, type, '{}', createdAt, accountId, tenantId);
}

function applyMigrationsThrough(db, lastVersionInclusive) {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))`);
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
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

// ---------------------------------------------------------------------------
// 0. Migration 0065 itself: additive upgrade from 0064, NULL legacy rows are
//    untouched, ownership can be attributed exactly once, payload stays
//    append-only.
// ---------------------------------------------------------------------------

test('V6.4 0065: additive ownership columns upgrade 0064 rows, keep NULL owner-only and allow one-time attribution only', () => {
  const temp = tempDatabase('shall-v64-owner-columns-migration-');
  const db = openStore(temp.dbPath);
  try {
    const pre = applyMigrationsThrough(db, '0064_v64_resource_shares');
    assert.equal(pre.length, 64);
    assert.equal(pre.at(-1), '0064_v64_resource_shares');

    // Legacy rows written before 0065 (by the old services / old database).
    db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t_legacy','legacy','Legacy Tenant')").run();
    db.prepare(`INSERT INTO plugins (id, name, type, installed_version, manifest_json)
      VALUES ('legacy-plugin','Legacy Plugin','tool','1.0.0','{}')`).run();
    db.prepare(`INSERT INTO plugin_events (id, plugin_id, type, details_json)
      VALUES ('pev_legacy','legacy-plugin','installed','{}')`).run();
    db.prepare(`INSERT INTO model_promotion_events (id, task_category, type, to_identifier, actor)
      VALUES ('mpe_legacy','code_generation','promote','legacy-candidate','owner')`).run();
    db.prepare(`INSERT INTO commercial_events (id, tenant_id, type, actor, detail_json)
      VALUES ('cme_legacy','t_legacy','edition_created','owner','{}')`).run();

    const ran = migrate(db);
    assert.deepEqual(ran, [MIGRATION_0065, MIGRATION_0066, MIGRATION_0067, '0069_v10_account_security', '0070_v8_marketplace_assets', MIGRATION_0069]);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n, 70);

    const columnsOf = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((r) => r.name);
    for (const column of ['account_id', 'tenant_id', 'project_id']) {
      assert.ok(columnsOf('model_promotion_events').includes(column), `model_promotion_events.${column}`);
    }
    for (const column of ['account_id', 'tenant_id']) {
      assert.ok(columnsOf('plugin_events').includes(column), `plugin_events.${column}`);
    }
    for (const column of ['account_id', 'organization_id', 'project_id']) {
      assert.ok(columnsOf('commercial_events').includes(column), `commercial_events.${column}`);
    }
    // No other pre-existing column was touched.
    assert.ok(!columnsOf('plugins').includes('account_id') && !columnsOf('plugins').includes('tenant_id'));
    assert.ok(!columnsOf('game_engine_registry').includes('account_id'));
    assert.ok(!columnsOf('game_creative_providers').includes('account_id'));

    // Legacy rows survive untouched with NULL ownership (owner-only marker).
    for (const [table, id] of [['model_promotion_events', 'mpe_legacy'],
      ['plugin_events', 'pev_legacy'], ['commercial_events', 'cme_legacy']]) {
      const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
      assert.ok(row, `${table} legacy row preserved`);
      assert.equal(row.account_id, null, `${table} legacy account_id stays NULL`);
      assert.equal(row.tenant_id, table === 'commercial_events' ? 't_legacy' : null, `${table} tenant stays legacy`);
    }

    const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%_events_%'").all().map((r) => r.name));
    for (const name of ['idx_model_promotion_events_account', 'idx_model_promotion_events_project',
      'idx_plugin_events_account', 'idx_commercial_events_account', 'idx_commercial_events_org',
      'idx_commercial_events_project']) assert.ok(indexes.has(name), `missing index ${name}`);

    // Payload columns stay append-only (existing direct-SQL expectations keep /append-only/).
    assert.throws(() => db.prepare("UPDATE model_promotion_events SET actor = 'tampered' WHERE id = 'mpe_legacy'").run(),
      /append-only/);
    assert.throws(() => db.prepare("UPDATE commercial_events SET actor = 'tampered' WHERE id = 'cme_legacy'").run(),
      /append-only/);
    assert.throws(() => db.prepare("UPDATE plugin_events SET details_json = '{\"x\":1}' WHERE id = 'pev_legacy'").run(),
      /ownership attribution/);

    // One-time NULL -> attributed transition is allowed for the session stamp.
    db.prepare(`UPDATE model_promotion_events SET account_id='acc_legacy', tenant_id='t_legacy', project_id='p_legacy'
      WHERE id='mpe_legacy'`).run();
    assert.equal(db.prepare("SELECT account_id FROM model_promotion_events WHERE id='mpe_legacy'").get().account_id, 'acc_legacy');
    db.prepare(`UPDATE plugin_events SET account_id='acc_legacy', tenant_id='t_legacy' WHERE id='pev_legacy'`).run();
    db.prepare(`UPDATE commercial_events SET account_id='acc_legacy', organization_id='o_legacy', project_id='p_legacy'
      WHERE id='cme_legacy'`).run();

    // A second ownership change (or clearing it) is rejected; attributed rows lock.
    assert.throws(() => db.prepare("UPDATE model_promotion_events SET project_id='p_other' WHERE id='mpe_legacy'").run(),
      /append-only/);
    assert.throws(() => db.prepare("UPDATE model_promotion_events SET account_id=NULL WHERE id='mpe_legacy'").run(),
      /append-only/);
    assert.throws(() => db.prepare("UPDATE plugin_events SET account_id='acc_other' WHERE id='pev_legacy'").run(),
      /ownership attribution/);
    assert.throws(() => db.prepare("UPDATE commercial_events SET organization_id='o_other' WHERE id='cme_legacy'").run(),
      /append-only/);

    // Half an attribution pair is rejected on insert; both-NULL legacy inserts still work.
    assert.throws(() => db.prepare(`INSERT INTO model_promotion_events
      (id, task_category, type, to_identifier, account_id) VALUES ('mpe_bad_pair','general','promote','x','acc_legacy')`).run(),
    /set together/);
    assert.throws(() => db.prepare(`INSERT INTO plugin_events
      (id, plugin_id, type, tenant_id) VALUES ('pev_bad_pair','legacy-plugin','installed','t_legacy')`).run(),
    /set together/);
    db.prepare(`INSERT INTO model_promotion_events (id, task_category, type, to_identifier)
      VALUES ('mpe_null_pair','general','promote','x')`).run();
    db.prepare(`INSERT INTO plugin_events (id, plugin_id, type) VALUES ('pev_null_pair','legacy-plugin','installed')`).run();

    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
    temp.cleanup();
  }
});

// ---------------------------------------------------------------------------
// 1. Model evolution events.
// ---------------------------------------------------------------------------

test('V6.4 0065: model-evolution events carry the session actor and are filtered before LIMIT', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const { projectId: ownerProject, ownerOrgId } = seedOwnerProject(runtime);
      const db = runtime.db;
      const owner = accounts.owner;
      const second = accounts.other;
      const secondProject = accounts.second.projectId;

      // Owner session: create → measure → evaluate → promote → rollback.
      const reviewRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/model-evolution/reviews', {
        cookie: owner.cookie,
        body: {
          taskCategory: 'code_generation', championIdentifier: 'w132-champ', candidateIdentifier: 'w132-cand',
          candidateVersion: '1.0', sourceVerified: true, licenseSuitable: true, compatibility: 'compatible',
          storageVerified: true, licenseName: 'Apache-2.0',
        },
      });
      assert.equal(reviewRes.status, 201, await reviewRes.clone().text());
      const review = await reviewRes.json();
      for (const [metric, championValue, candidateValue] of [
        ['functional_quality', 0.7, 0.9], ['tool_reliability', 0.7, 0.9], ['task_quality', 0.8, 0.8],
        ['latency_ms', 100, 80], ['memory_gb', 8, 8],
      ]) {
        const measured = await requestWithCookie(runtime.app, 'POST',
          `/api/v1/model-evolution/reviews/${review.id}/measurements`, {
            cookie: owner.cookie,
            body: { metric, championValue, candidateValue, evidence: 'w132 synthetic measured evidence' },
          });
        assert.equal(measured.status, 201, await measured.clone().text());
      }
      const evaluated = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/model-evolution/reviews/${review.id}/evaluate`, { cookie: owner.cookie, body: {} });
      assert.equal(evaluated.status, 200, await evaluated.clone().text());
      assert.equal((await evaluated.json()).recommendation, 'promote');

      const promoted = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/model-evolution/reviews/${review.id}/promote`, {
          cookie: owner.cookie, body: { projectId: ownerProject, actor: 'spoofed-actor' },
        });
      assert.equal(promoted.status, 200, await promoted.clone().text());
      const rowsAfterPromote = db.prepare('SELECT * FROM model_promotion_events ORDER BY rowid').all();
      assert.equal(rowsAfterPromote.length, 1);
      assert.equal(rowsAfterPromote[0].type, 'promote');
      assert.equal(rowsAfterPromote[0].account_id, accounts.ownerAccountId);
      assert.equal(rowsAfterPromote[0].tenant_id, accounts.ownerTenantId);
      assert.equal(rowsAfterPromote[0].project_id, ownerProject);
      assert.equal(rowsAfterPromote[0].actor, 'owner', 'instance-owner session keeps the legacy actor sentinel; body actor is ignored');

      const rolledBack = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/model-evolution/champions/code_generation/rollback', {
          cookie: owner.cookie, body: { reason: 'w132 synthetic rollback', projectId: ownerProject, actor: 'spoofed-actor' },
        });
      assert.equal(rolledBack.status, 200, await rolledBack.clone().text());
      const rowsAfterRollback = db.prepare('SELECT * FROM model_promotion_events ORDER BY rowid').all();
      assert.equal(rowsAfterRollback.length, 2);
      assert.equal(rowsAfterRollback[1].type, 'rollback');
      assert.equal(rowsAfterRollback[1].account_id, accounts.ownerAccountId);
      assert.equal(rowsAfterRollback[1].tenant_id, accounts.ownerTenantId);
      assert.equal(rowsAfterRollback[1].project_id, ownerProject);
      assert.equal(rowsAfterRollback[1].actor, 'owner');

      // Scope matrix (direct synthetic rows, since only the owner can promote).
      insertModelEvent(db, { id: 'mpe_legacy_null', createdAt: '2026-02-01T00:00:00.000Z' });
      insertModelEvent(db, { id: 'mpe_b_account', createdAt: '2026-03-01T00:00:01.000Z',
        accountId: accounts.secondAccountId, tenantId: accounts.ownerTenantId, taskCategory: 'testing' });
      insertModelEvent(db, { id: 'mpe_b_project', createdAt: '2026-03-01T00:00:02.000Z',
        accountId: accounts.ownerAccountId, tenantId: accounts.ownerTenantId, projectId: secondProject, taskCategory: 'general' });
      insertModelEvent(db, { id: 'mpe_owner_account', createdAt: '2026-03-01T00:00:03.000Z',
        accountId: accounts.ownerAccountId, tenantId: accounts.ownerTenantId });
      insertModelEvent(db, { id: 'mpe_d_account', createdAt: '2026-03-01T00:00:04.000Z',
        accountId: accounts.thirdAccountId, tenantId: accounts.thirdTenantId, projectId: accounts.third.projectId });

      const ownerScoped = await getWithCookie(runtime.app, '/api/v1/model-evolution/events', owner.cookie);
      assert.equal(ownerScoped.status, 200, await ownerScoped.clone().text());
      const ownerIds = (await ownerScoped.json()).events.map((e) => e.id);
      assert.equal(ownerIds.includes('mpe_legacy_null'), false, 'instance owner no longer sees NULL-ownership legacy rows');
      assert.equal(ownerIds.includes('mpe_d_account'), false, 'instance owner no longer sees another tenant/account rows');
      assert.equal(ownerIds.includes('mpe_b_account'), false, 'instance owner no longer sees another account rows');
      assert.ok(ownerIds.includes('mpe_b_project'), 'rows attributed to the owner own account stay visible');
      assert.ok(ownerIds.includes('mpe_owner_account'), 'rows attributed to the owner own account stay visible');

      const secondEvents = await getWithCookie(runtime.app, '/api/v1/model-evolution/events', second.cookie);
      assert.equal(secondEvents.status, 200, await secondEvents.clone().text());
      const secondIds = (await secondEvents.json()).events.map((e) => e.id).sort();
      assert.deepEqual(secondIds, ['mpe_b_account', 'mpe_b_project']);
      assert.ok(!secondIds.includes('mpe_legacy_null'));
      assert.ok(!secondIds.includes('mpe_owner_account'));
      assert.ok(!secondIds.includes('mpe_d_account'));

      const filtered = await getWithCookie(runtime.app, '/api/v1/model-evolution/events?taskCategory=testing', second.cookie);
      assert.equal(filtered.status, 200, await filtered.clone().text());
      assert.deepEqual((await filtered.json()).events.map((e) => e.id), ['mpe_b_account']);

      const thirdEvents = await getWithCookie(runtime.app, '/api/v1/model-evolution/events', accounts.thirdSession.cookie);
      assert.equal(thirdEvents.status, 200, await thirdEvents.clone().text());
      assert.deepEqual((await thirdEvents.json()).events.map((e) => e.id), ['mpe_d_account']);

      // LIMIT runs AFTER the ownership predicate: 500 newer hidden rows that sort
      // before B's rows must not evict B's rows from the top-500 window.
      const hidden = db.prepare(`INSERT INTO model_promotion_events
        (id, task_category, type, to_identifier, actor, created_at, account_id, tenant_id, project_id)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      db.exec('BEGIN');
      for (let i = 0; i < 500; i += 1) {
        hidden.run(`mpe_hidden_${String(i).padStart(3, '0')}`, 'code_generation', 'promote', 'cand',
          'synthetic', new Date(Date.parse('2026-02-15T00:00:00.000Z') + i * 1000).toISOString(),
          accounts.ownerAccountId, accounts.ownerTenantId, ownerProject);
      }
      db.exec('COMMIT');
      const secondAfterBulk = await getWithCookie(runtime.app, '/api/v1/model-evolution/events', second.cookie);
      assert.equal(secondAfterBulk.status, 200);
      assert.deepEqual((await secondAfterBulk.json()).events.map((e) => e.id).sort(),
        ['mpe_b_account', 'mpe_b_project'], 'filter must run before the SQL LIMIT');

      // Cross-tenant scope injection is rejected before the service writes an event.
      const countBefore = db.prepare('SELECT COUNT(*) AS n FROM model_promotion_events').get().n;
      const crossScope = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/model-evolution/champions/code_generation/rollback', {
          cookie: owner.cookie, body: { reason: 'cross-tenant scope', projectId: accounts.third.projectId },
        });
      assert.equal(crossScope.status, 400, await crossScope.clone().text());
      assert.equal((await crossScope.json()).code, 'authz/invalid-request');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM model_promotion_events').get().n, countBefore);

      // V6.4 A05 last slice: reviews/champions/summary are session-scoped now
      // (created_by + migration-0065 event attribution); promote/rollback stay
      // owner-only because model_champions is a global per-category singleton.
      const bReviews = await getWithCookie(runtime.app, '/api/v1/model-evolution/reviews', second.cookie);
      assert.equal(bReviews.status, 200, await bReviews.clone().text());
      assert.deepEqual((await bReviews.json()).reviews, [], 'the owner review is not visible to B');
      const bReviewById = await getWithCookie(runtime.app,
        `/api/v1/model-evolution/reviews/${review.id}`, second.cookie);
      assert.equal(bReviewById.status, 404, await bReviewById.clone().text());
      assert.equal((await bReviewById.json()).code, 'authz/not-found');
      const bOwnReviewRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/model-evolution/reviews', {
        cookie: second.cookie,
        body: { taskCategory: 'general', championIdentifier: 'w132-b-champ', candidateIdentifier: 'w132-b-cand', createdBy: 'owner' },
      });
      assert.equal(bOwnReviewRes.status, 201, await bOwnReviewRes.clone().text());
      const bOwnReview = await bOwnReviewRes.json();
      assert.equal(bOwnReview.createdBy, accounts.second.userId, 'body createdBy is ignored; session user recorded');
      const bPromote = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/model-evolution/reviews/${review.id}/promote`, { cookie: second.cookie, body: {} });
      assert.equal(bPromote.status, 403, await bPromote.clone().text());
      assert.equal((await bPromote.json()).code, 'authz/route-not-wired');
      const bChampions = await getWithCookie(runtime.app, '/api/v1/model-evolution/champions', second.cookie);
      assert.equal(bChampions.status, 200, await bChampions.clone().text());
      assert.deepEqual((await bChampions.json()).champions, [], 'rolled-back/foreign champions stay hidden');
      const bRollback = await requestWithCookie(runtime.app, 'POST',
        '/api/v1/model-evolution/champions/code_generation/rollback', { cookie: second.cookie, body: { reason: 'not allowed' } });
      assert.equal(bRollback.status, 403, await bRollback.clone().text());
      assert.equal((await bRollback.json()).code, 'authz/route-not-wired');
      const bSummary = await getWithCookie(runtime.app, '/api/v1/model-evolution/summary', second.cookie);
      assert.equal(bSummary.status, 200, await bSummary.clone().text());
      const bSummaryBody = await bSummary.json();
      assert.equal(bSummaryBody.reviews, 1, 'summary counts only B own review');
      assert.equal(bSummaryBody.champions, 0);
      assert.ok(ownerOrgId, 'owner org exists for the commercial test matrix');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Plugin events (ownership attribution only; plugin registry stays global).
// ---------------------------------------------------------------------------

test('V6.4 0065: plugin events attribute the session actor, expose only own-account rows before LIMIT, and keep the registry owner-only', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const db = runtime.db;
      const owner = accounts.owner;
      const second = accounts.other;
      const manifest = { id: 'w132-plugin', name: 'W132 Plugin', version: '1.0.0', apiVersion: '1', type: 'tool' };

      const installed = await requestWithCookie(runtime.app, 'POST', '/api/v1/plugins/install', {
        cookie: owner.cookie, body: { manifest },
      });
      assert.equal(installed.status, 201, await installed.clone().text());
      const ownerEvent = db.prepare("SELECT * FROM plugin_events WHERE plugin_id = 'w132-plugin' ORDER BY rowid").get();
      assert.equal(ownerEvent.type, 'installed');
      assert.equal(ownerEvent.account_id, accounts.ownerAccountId);
      assert.equal(ownerEvent.tenant_id, accounts.ownerTenantId);

      insertPluginEvent(db, { id: 'pev_legacy_null', pluginId: 'w132-plugin', createdAt: '2026-02-01T00:00:00.000Z' });
      insertPluginEvent(db, { id: 'pev_b_old', pluginId: 'w132-plugin', createdAt: '2026-03-01T00:00:01.000Z',
        accountId: accounts.secondAccountId, tenantId: accounts.ownerTenantId });
      insertPluginEvent(db, { id: 'pev_b_wrong_tenant', pluginId: 'w132-plugin', createdAt: '2026-03-01T00:00:02.000Z',
        accountId: accounts.secondAccountId, tenantId: accounts.thirdTenantId });
      insertPluginEvent(db, { id: 'pev_d_own', pluginId: 'w132-plugin', createdAt: '2026-03-01T00:00:03.000Z',
        accountId: accounts.thirdAccountId, tenantId: accounts.thirdTenantId });

      const ownerEvents = await getWithCookie(runtime.app, '/api/v1/plugins/w132-plugin/events', owner.cookie);
      assert.equal(ownerEvents.status, 200, await ownerEvents.clone().text());
      const ownerEventList = (await ownerEvents.json()).events;
      const ownerIds = ownerEventList.map((e) => e.id);
      assert.equal(ownerIds.includes('pev_legacy_null'), false, 'instance owner no longer sees NULL-ownership legacy rows');
      assert.equal(ownerEventList.length, 1, 'instance owner sees only its own-account plugin event');
      assert.equal(ownerEventList[0].type, 'installed');

      const secondEvents = await getWithCookie(runtime.app, '/api/v1/plugins/w132-plugin/events', second.cookie);
      assert.equal(secondEvents.status, 200, await secondEvents.clone().text());
      assert.deepEqual((await secondEvents.json()).events.map((e) => e.id), ['pev_b_old']);
      assert.ok(!(await (await getWithCookie(runtime.app, '/api/v1/plugins/w132-plugin/events', second.cookie)).json())
        .events.some((e) => e.id === 'pev_b_wrong_tenant'));

      const thirdEvents = await getWithCookie(runtime.app, '/api/v1/plugins/w132-plugin/events', accounts.thirdSession.cookie);
      assert.equal(thirdEvents.status, 200, await thirdEvents.clone().text());
      assert.deepEqual((await thirdEvents.json()).events.map((e) => e.id), ['pev_d_own']);

      // A missing plugin is indistinguishable from an existing plugin with no
      // attributed rows for a non-owner session (no existence oracle).
      const missing = await getWithCookie(runtime.app, '/api/v1/plugins/w132-no-such-plugin/events', second.cookie);
      assert.equal(missing.status, 200, await missing.clone().text());
      assert.deepEqual((await missing.json()).events, []);
      const missingOwner = await getWithCookie(runtime.app, '/api/v1/plugins/w132-no-such-plugin/events', owner.cookie);
      assert.equal(missingOwner.status, 200, 'missing plugin is empty for the owner too (no existence oracle)');
      assert.deepEqual((await missingOwner.json()).events, []);

      // LIMIT 100 runs AFTER the own-account predicate: 100 newer owner events
      // must not evict B's older row (ORDER BY created_at DESC).
      const hidden = db.prepare(`INSERT INTO plugin_events
        (id, plugin_id, type, details_json, created_at, account_id, tenant_id)
        VALUES (?,?,?,?,?,?,?)`);
      db.exec('BEGIN');
      for (let i = 0; i < 100; i += 1) {
        hidden.run(`pev_hidden_${String(i).padStart(3, '0')}`, 'w132-plugin', 'configured', '{}',
          new Date(Date.parse('2026-04-01T00:00:00.000Z') + i * 1000).toISOString(),
          accounts.ownerAccountId, accounts.ownerTenantId);
      }
      db.exec('COMMIT');
      const secondAfterBulk = await getWithCookie(runtime.app, '/api/v1/plugins/w132-plugin/events', second.cookie);
      assert.equal(secondAfterBulk.status, 200);
      assert.deepEqual((await secondAfterBulk.json()).events.map((e) => e.id), ['pev_b_old'],
        'filter must run before the SQL LIMIT');

      // No privilege escalation: plugin registry/config/install stay owner-only.
      for (const [method, path, body] of [
        ['GET', '/api/v1/plugins'],
        ['GET', '/api/v1/plugins/w132-plugin'],
        ['POST', '/api/v1/plugins/install', { manifest: { ...manifest, id: 'w132-plugin-2' } }],
        ['PATCH', '/api/v1/plugins/w132-plugin/config', { config: { x: 1 } }],
        ['POST', '/api/v1/plugins/w132-plugin/enable', { acknowledgePermissions: true }],
        ['POST', '/api/v1/plugins/w132-plugin/disable', {}],
        ['POST', '/api/v1/plugins/w132-plugin/suspend', {}],
        ['POST', '/api/v1/plugins/w132-plugin/update', { manifest }],
        ['POST', '/api/v1/plugins/w132-plugin/rollback', { version: '1.0.0' }],
        ['DELETE', '/api/v1/plugins/w132-plugin'],
      ]) {
        const denied = await requestWithCookie(runtime.app, method, path, { cookie: second.cookie, body });
        assert.equal(denied.status, 403, `${method} ${path} must stay owner-only: ${await denied.clone().text()}`);
        assert.equal((await denied.json()).code, 'authz/route-not-wired', `${method} ${path}`);
      }
      assert.ok(db.prepare("SELECT 1 AS ok FROM plugins WHERE id = 'w132-plugin'").get(), 'denied mutations changed nothing');
      assert.equal(db.prepare("SELECT state FROM plugins WHERE id = 'w132-plugin'").get().state, 'disabled');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Commercial events (existing tenant_id + new account/organization/project).
// ---------------------------------------------------------------------------

test('V6.4 0065: commercial events attribute the session actor and filter by tenant+account/org/project before LIMIT', async () => {
  const provider = await startIdp();
  try {
    await withIsolationRuntime(provider, async (runtime) => {
      const accounts = await prepareAccounts(runtime);
      const { projectId: ownerProject, ownerOrgId } = seedOwnerProject(runtime);
      const db = runtime.db;
      const owner = accounts.owner;
      const second = accounts.other;
      const secondOrg = accounts.second.orgId;
      const secondProject = accounts.second.projectId;

      // Owner session: edition (with a project scope) → plan → override set/clear.
      const editionRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: owner.cookie,
        body: { key: 'w132-founders', name: 'W132 Founders', licenseModel: 'free', projectId: ownerProject },
      });
      assert.equal(editionRes.status, 201, await editionRes.clone().text());
      const edition = await editionRes.json();
      let events = db.prepare('SELECT * FROM commercial_events ORDER BY rowid').all();
      assert.equal(events.length, 1);
      assert.equal(events[0].type, 'edition_created');
      assert.equal(events[0].account_id, accounts.ownerAccountId);
      assert.equal(events[0].tenant_id, accounts.ownerTenantId);
      assert.equal(events[0].organization_id, ownerOrgId);
      assert.equal(events[0].project_id, ownerProject);
      assert.equal(events[0].actor, 'owner');

      const planRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/plan', {
        cookie: owner.cookie, body: { editionId: edition.id, note: 'w132 plan', projectId: ownerProject, assignedBy: 'spoofed-actor' },
      });
      assert.equal(planRes.status, 200, await planRes.clone().text());
      events = db.prepare('SELECT * FROM commercial_events ORDER BY rowid').all();
      assert.equal(events.length, 2);
      assert.equal(events[1].type, 'plan_assigned');
      assert.equal(events[1].account_id, accounts.ownerAccountId);
      assert.equal(events[1].actor, 'owner', 'session assignedBy ignores the body spoof');

      const overrideRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/overrides', {
        cookie: owner.cookie, body: { featureKey: 'missions', enabled: true, projectId: ownerProject, actor: 'spoofed-actor' },
      });
      assert.equal(overrideRes.status, 200, await overrideRes.clone().text());
      events = db.prepare('SELECT * FROM commercial_events ORDER BY rowid').all();
      assert.equal(events[2].type, 'override_set');
      assert.equal(events[2].account_id, accounts.ownerAccountId);

      const clearRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/overrides/clear', {
        cookie: owner.cookie, body: { featureKey: 'missions', projectId: ownerProject },
      });
      assert.equal(clearRes.status, 200, await clearRes.clone().text());
      events = db.prepare('SELECT * FROM commercial_events ORDER BY rowid').all();
      assert.equal(events[3].type, 'override_cleared');
      assert.equal(events[3].account_id, accounts.ownerAccountId);

      // Scope matrix.
      insertCommercialEvent(db, { id: 'cme_legacy_null', tenantId: accounts.ownerTenantId, createdAt: '2026-02-01T00:00:00.000Z' });
      insertCommercialEvent(db, { id: 'cme_b_account', tenantId: accounts.ownerTenantId, createdAt: '2026-03-01T00:00:01.000Z',
        accountId: accounts.secondAccountId });
      insertCommercialEvent(db, { id: 'cme_b_org', tenantId: accounts.ownerTenantId, createdAt: '2026-03-01T00:00:02.000Z',
        organizationId: secondOrg });
      insertCommercialEvent(db, { id: 'cme_b_project', tenantId: accounts.ownerTenantId, createdAt: '2026-03-01T00:00:03.000Z',
        projectId: secondProject });
      insertCommercialEvent(db, { id: 'cme_owner_org', tenantId: accounts.ownerTenantId, createdAt: '2026-03-01T00:00:04.000Z',
        organizationId: ownerOrgId });
      insertCommercialEvent(db, { id: 'cme_owner_project', tenantId: accounts.ownerTenantId, createdAt: '2026-03-01T00:00:05.000Z',
        projectId: ownerProject });
      insertCommercialEvent(db, { id: 'cme_d_tenant', tenantId: accounts.thirdTenantId, createdAt: '2026-03-01T06:00:00.000Z',
        accountId: accounts.thirdAccountId, organizationId: accounts.third.orgId, projectId: accounts.third.projectId });

      const ownerList = await getWithCookie(runtime.app, '/api/v1/commercial/events', owner.cookie);
      assert.equal(ownerList.status, 200, await ownerList.clone().text());
      const ownerIds = (await ownerList.json()).events.map((e) => e.id);
      assert.equal(ownerIds.includes('cme_legacy_null'), false, 'instance owner no longer sees NULL-ownership legacy rows');
      assert.ok(!ownerIds.includes('cme_d_tenant'), 'legacy tenant filter still excludes another tenant');
      assert.ok(ownerIds.includes('cme_owner_org'), 'instance owner sees rows from its readable organization');
      assert.ok(ownerIds.includes('cme_owner_project'), 'instance owner sees rows from its readable project');

      const secondList = await getWithCookie(runtime.app, '/api/v1/commercial/events', second.cookie);
      assert.equal(secondList.status, 200, await secondList.clone().text());
      assert.deepEqual((await secondList.json()).events.map((e) => e.id).sort(),
        ['cme_b_account', 'cme_b_org', 'cme_b_project']);
      assert.equal(ownerIds.includes('cme_b_account'), false, 'owner feed excludes another account rows');
      assert.equal(ownerIds.includes('cme_b_org'), false, 'owner feed excludes another account org rows');
      assert.equal(ownerIds.includes('cme_b_project'), false, 'owner feed excludes another account project rows');

      // Query parameters cannot retitle the scope.
      const tampered = await getWithCookie(runtime.app,
        `/api/v1/commercial/events?tenantId=${accounts.thirdTenantId}&accountId=${accounts.thirdAccountId}&projectId=${accounts.third.projectId}`,
        second.cookie);
      assert.equal(tampered.status, 200);
      assert.deepEqual((await tampered.json()).events.map((e) => e.id).sort(),
        ['cme_b_account', 'cme_b_org', 'cme_b_project']);

      const thirdList = await getWithCookie(runtime.app, '/api/v1/commercial/events', accounts.thirdSession.cookie);
      assert.equal(thirdList.status, 200, await thirdList.clone().text());
      assert.deepEqual((await thirdList.json()).events.map((e) => e.id), ['cme_d_tenant']);

      // LIMIT 500 runs AFTER the scope predicate: 500 hidden older rows must not
      // evict B's rows (rows are ordered created_at ASC).
      const hidden = db.prepare(`INSERT INTO commercial_events
        (id, tenant_id, type, actor, detail_json, created_at, account_id, organization_id, project_id)
        VALUES (?,?,?,?,?,?,?,?,?)`);
      db.exec('BEGIN');
      for (let i = 0; i < 500; i += 1) {
        hidden.run(`cme_hidden_${String(i).padStart(3, '0')}`, accounts.ownerTenantId, 'edition_created', 'owner', '{}',
          new Date(Date.parse('2026-02-15T00:00:00.000Z') + i * 1000).toISOString(),
          accounts.ownerAccountId, ownerOrgId, ownerProject);
      }
      db.exec('COMMIT');
      const secondAfterBulk = await getWithCookie(runtime.app, '/api/v1/commercial/events', second.cookie);
      assert.equal(secondAfterBulk.status, 200);
      assert.deepEqual((await secondAfterBulk.json()).events.map((e) => e.id).sort(),
        ['cme_b_account', 'cme_b_org', 'cme_b_project'], 'filter must run before the SQL LIMIT');

      // Cross-tenant scope injection is rejected before the service writes.
      const beforeCount = db.prepare('SELECT COUNT(*) AS n FROM commercial_events').get().n;
      const crossScope = await requestWithCookie(runtime.app, 'POST', '/api/v1/commercial/editions', {
        cookie: owner.cookie,
        body: { key: 'w132-cross-scope', name: 'Cross Scope', licenseModel: 'free', projectId: accounts.third.projectId },
      });
      assert.equal(crossScope.status, 400, await crossScope.clone().text());
      assert.equal((await crossScope.json()).code, 'authz/invalid-request');
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM commercial_events').get().n, beforeCount);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM commercial_editions WHERE key = 'w132-cross-scope'").get().n, 0);

      // V6.4 A05 last slice: commercial entitlement bookkeeping is now scoped to
      // the session tenant and requires the w58 `cost` authority (B is an
      // org_owner in the same tenant). The handler must use B's tenant, never a
      // caller-supplied one; org_admin/lower and shares still get no cost.
      for (const [method, path, body] of [
        ['GET', '/api/v1/commercial/editions'],
        ['GET', '/api/v1/commercial/plan'],
        ['GET', '/api/v1/commercial/overview'],
        ['GET', '/api/v1/commercial/check?featureKey=missions'],
        ['POST', '/api/v1/commercial/editions', { key: 'w132-nope', name: 'Nope', licenseModel: 'free' }],
        ['POST', '/api/v1/commercial/plan', { editionId: edition.id }],
        ['POST', '/api/v1/commercial/overrides', { featureKey: 'missions', enabled: true }],
        ['POST', '/api/v1/commercial/overrides/clear', { featureKey: 'missions' }],
      ]) {
        const allowed = await requestWithCookie(runtime.app, method, path, { cookie: second.cookie, body });
        assert.ok([200, 201].includes(allowed.status),
          `${method} ${path} should be allowed for a same-tenant org_owner: ${await allowed.clone().text()}`);
      }
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Unconfigured (session-free) legacy runtime: gate off, full owner feeds,
//    no ownership stamped (new columns stay NULL = owner-only).
// ---------------------------------------------------------------------------

test('V6.4 0065: unconfigured legacy runtime keeps its owner-only feeds and writes NULL ownership', async () => {
  const temp = tempDatabase('shall-v64-owner-columns-legacy-');
  try {
    await withAuthEnv({}, async () => {
      const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
      try {
        const manifest = { id: 'w132-legacy-plugin', name: 'W132 Legacy Plugin', version: '1.0.0', apiVersion: '1', type: 'tool' };
        const installed = await runtime.app.request('http://localhost/api/v1/plugins/install', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ manifest }),
        });
        assert.equal(installed.status, 201, await installed.clone().text());
        const pluginEvents = runtime.db.prepare("SELECT * FROM plugin_events WHERE plugin_id = 'w132-legacy-plugin'").all();
        assert.equal(pluginEvents.length, 1);
        assert.equal(pluginEvents[0].account_id, null, 'unconfigured legacy runtime stamps no ownership');
        assert.equal(pluginEvents[0].tenant_id, null);
        const legacyPluginEvents = await runtime.app.request('http://localhost/api/v1/plugins/w132-legacy-plugin/events');
        assert.equal(legacyPluginEvents.status, 200, await legacyPluginEvents.clone().text());
        assert.equal((await legacyPluginEvents.json()).events[0].id, pluginEvents[0].id);

        const editionRes = await runtime.app.request('http://localhost/api/v1/commercial/editions', {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: 'w132-legacy-edition', name: 'W132 Legacy Edition', licenseModel: 'free' }),
        });
        assert.equal(editionRes.status, 201, await editionRes.clone().text());
        const commercialEvents = runtime.db.prepare('SELECT * FROM commercial_events').all();
        assert.equal(commercialEvents.length, 1);
        assert.equal(commercialEvents[0].account_id, null);
        assert.equal(commercialEvents[0].organization_id, null);
        assert.equal(commercialEvents[0].project_id, null);
        const legacyCommercial = await runtime.app.request('http://localhost/api/v1/commercial/events');
        assert.equal(legacyCommercial.status, 200, await legacyCommercial.clone().text());
        assert.equal((await legacyCommercial.json()).events.length, 1);

        runtime.db.prepare(`INSERT INTO model_promotion_events (id, task_category, type, to_identifier, actor)
          VALUES ('mpe_legacy_runtime','general','promote','legacy-candidate','owner')`).run();
        const legacyModel = await runtime.app.request('http://localhost/api/v1/model-evolution/events');
        assert.equal(legacyModel.status, 200, await legacyModel.clone().text());
        assert.ok((await legacyModel.json()).events.some((e) => e.id === 'mpe_legacy_runtime'),
          'unconfigured legacy model-evolution feed still returns NULL-ownership rows');
      } finally { runtime.db.close(); }
    });
  } finally { temp.cleanup(); }
});

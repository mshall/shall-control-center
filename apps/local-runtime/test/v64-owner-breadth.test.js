// V6.5 A09 — D2 instance-owner breadth closure (owner is not a w58 wildcard).
//
// Real auth-gated createApp + real temp SQLite (migrations through
// 0065_v64_ownership_columns) + the real loopback test IdP (imported HERE only;
// SHALL_TEST_ONLY_IDP=1 at construction time). No real Google account, vendor
// network, production data or owner environment is used.
//
// Principals:
//   O = instance owner account (linked to bootstrap.owner)
//   A = org_owner of its own org / workspace / projects (same tenant as O)
//   B = org_owner of its own org / workspace / projects (same tenant as O)
//   D = org_owner in a DIFFERENT tenant (cross-tenant isolation control)
//
// D2 closes these auth-mode owner fallthroughs:
//   GET /api/v1/state/summary        -> counts only w58-accessible rows
//   GET /api/v1/progress?projectId=  -> explicit projectId requires w58 project read
//   GET /api/v1/progress             -> union of w58-readable projects only
//   GET /api/v1/model-evolution/events, /commercial/events, /plugins/:id/events
//                                     -> account/tenant/project predicate for O too
// The session-free unconfigured legacy runtime keeps the original global owner
// behaviour (separate test at the end).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w141owner.apps.googleusercontent.com';
const CLIENT_SECRET = 'w141-owner-breadth-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43141/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const TOKEN = 'OWNER-BREADTH-TOKEN-141';
const PLUGIN_ID = 'w141-owner-breadth-plugin';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w141-owner', email: 'w141-platform-owner@example.invalid', email_verified: true,
  name: 'W141 Platform Owner', picture: 'https://example.invalid/w141-owner.png',
});
const USERS = Object.freeze({
  a: Object.freeze({ sub: 'google-sub-w141-a', email: 'w141-a@example.invalid', email_verified: true,
    name: 'W141 Owner A', picture: 'https://example.invalid/w141-a.png' }),
  b: Object.freeze({ sub: 'google-sub-w141-b', email: 'w141-b@example.invalid', email_verified: true,
    name: 'W141 Owner B', picture: 'https://example.invalid/w141-b.png' }),
  d: Object.freeze({ sub: 'google-sub-w141-d', email: 'w141-d@example.invalid', email_verified: true,
    name: 'W141 Other Tenant D', picture: 'https://example.invalid/w141-d.png' }),
});
const IDP_USERS = [OWNER_USER, USERS.a, USERS.b, USERS.d];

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

function tempDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w141-owner-breadth-'));
  return { dir, dbPath: join(dir, 'owner-breadth.sqlite'), cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

async function withRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try { await run(runtime, temp); }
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

async function api(app, method, path, cookie, body) {
  const res = await requestWithCookie(app, method, path, { cookie, body });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, body: json, text, headers: res.headers };
}

const get = (app, path, cookie) => api(app, 'GET', path, cookie);
const post = (app, path, cookie, body) => api(app, 'POST', path, cookie, body ?? {});

async function signIn(app, testUser) {
  const start = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieInfo(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  url.searchParams.set('test_user', String(testUser));
  const idpResponse = await fetch(url, { redirect: 'manual' });
  assert.equal(idpResponse.status, 302, `loopback test IdP authorize status ${idpResponse.status}`);
  const callback = new URL(idpResponse.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieInfo(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}`, token: session.value };
}

async function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w141-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w141-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w141-test-verified-identity' },
  });
}

function assertAuthzDenied(res, label) {
  assert.ok([403, 404].includes(res.status),
    `${label}: expected 403/404, got ${res.status} ${JSON.stringify(res.body ?? res.text)}`);
  assert.match(String(res.body?.code ?? ''), /^authz\//,
    `${label}: expected an authz/* code, got ${JSON.stringify(res.body ?? res.text)}`);
}

function sortedIds(rows) { return (rows ?? []).map((row) => row.id).sort(); }

async function seedPrincipals(runtime) {
  const db = runtime.db;
  const ownerRow = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const tenantId = ownerRow.tenant_id;
  await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id, key: 'w141-link-owner' });

  const createAccount = ({ key, tenant, email, displayName, projectIds }) => {
    const orgId = `o_w141_${key}`;
    const userId = `u_w141_${key}`;
    const workspaceId = `w_w141_${key}`;
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
      .run(orgId, tenant, `W141 Org ${key.toUpperCase()}`);
    db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
      VALUES (?,?,?,?,?,?)`)
      .run(userId, tenant, email, displayName, 'org_owner', 'active');
    db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(orgId, userId, 'org_owner');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
      .run(workspaceId, orgId, `W141 Workspace ${key.toUpperCase()}`);
    for (const projectId of projectIds) {
      db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
        .run(projectId, workspaceId, `W141 Project ${projectId}`, 'greenfield', 'active');
    }
    return { orgId, userId, workspaceId };
  };

  const a = createAccount({ key: 'a', tenant: tenantId, email: USERS.a.email, displayName: USERS.a.name,
    projectIds: ['p_w141_a1', 'p_w141_a2'] });
  const b = createAccount({ key: 'b', tenant: tenantId, email: USERS.b.email, displayName: USERS.b.name,
    projectIds: ['p_w141_b1', 'p_w141_b2', 'p_w141_b3'] });

  // D is a different tenant; the account migration link creates its own
  // normalized account in that tenant.
  const otherTenantId = 't_w141_other_tenant';
  db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(otherTenantId, 'w141-other-tenant', 'W141 Other Tenant');
  const d = createAccount({ key: 'd', tenant: otherTenantId, email: USERS.d.email, displayName: USERS.d.name,
    projectIds: ['p_w141_d1'] });

  // Owner project inside the owner's own bootstrap workspace.
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run('p_w141_owner', runtime.bootstrap.workspaceId, 'W141 Owner Project', 'greenfield', 'active');
  const ownerOrgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(runtime.bootstrap.workspaceId).org_id;

  await linkIdentity(runtime, { subject: USERS.a.sub, ownerUserId: a.userId, key: 'w141-link-a' });
  await linkIdentity(runtime, { subject: USERS.b.sub, ownerUserId: b.userId, key: 'w141-link-b' });
  await linkIdentity(runtime, { subject: USERS.d.sub, ownerUserId: d.userId, key: 'w141-link-d' });

  const sessions = {
    owner: await signIn(runtime.app, 0),
    a: await signIn(runtime.app, 1),
    b: await signIn(runtime.app, 2),
    d: await signIn(runtime.app, 3),
  };
  const meOf = async (session) => {
    const res = await get(runtime.app, '/api/v1/auth/me', session.cookie);
    assert.equal(res.status, 200, `auth/me failed: ${res.text}`);
    return res.body;
  };
  const [ownerBody, aBody, bBody, dBody] = await Promise.all(
    [sessions.owner, sessions.a, sessions.b, sessions.d].map(meOf));
  assert.equal(new Set([ownerBody.principal.accountId, aBody.principal.accountId,
    bBody.principal.accountId, dBody.principal.accountId]).size, 4, 'all four accounts are distinct');
  assert.equal(ownerBody.isInstanceOwner, true, 'O is the instance owner');
  for (const body of [aBody, bBody, dBody]) assert.equal(body.isInstanceOwner, false);
  assert.equal(aBody.principal.tenantId, tenantId, 'A shares O tenant');
  assert.equal(bBody.principal.tenantId, tenantId, 'B shares O tenant');
  assert.notEqual(dBody.principal.tenantId, tenantId, 'D is another tenant');

  const principal = (session, body, key, account, projectIds) => ({
    key, cookie: session.cookie,
    accountId: body.principal.accountId, userId: body.principal.userId,
    tenantId: body.principal.tenantId, email: body.principal.email,
    displayName: body.principal.displayName, isInstanceOwner: body.isInstanceOwner,
    orgId: key === 'owner' ? ownerOrgId : account.orgId,
    workspaceId: key === 'owner' ? runtime.bootstrap.workspaceId : account.workspaceId,
    projectIds,
  });
  return {
    tenantId, otherTenantId,
    ownerTenantId: tenantId,
    ownerOrgId,
    ownerUserId: runtime.bootstrap.owner.id,
    ownerProjectId: 'p_w141_owner',
    owner: principal(sessions.owner, ownerBody, 'owner', {}, ['p_w141_owner']),
    a: { ...principal(sessions.a, aBody, 'a', a, ['p_w141_a1', 'p_w141_a2']), a1: 'p_w141_a1', a2: 'p_w141_a2' },
    b: { ...principal(sessions.b, bBody, 'b', b, ['p_w141_b1', 'p_w141_b2', 'p_w141_b3']), b1: 'p_w141_b1', b2: 'p_w141_b2', b3: 'p_w141_b3' },
    d: { ...principal(sessions.d, dBody, 'd', d, ['p_w141_d1']), d1: 'p_w141_d1' },
  };
}

function insertWorkItem(db, id, projectId, title) {
  db.prepare(`INSERT INTO work_items
    (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, 'task', title, `${TOKEN} work item ${id}`, '[]', 'medium', 'backlog', 'internal');
}

function insertDevice(db, id, userId) {
  db.prepare('INSERT INTO devices (id, user_id, name, state) VALUES (?,?,?,?)')
    .run(id, userId, `W141 device ${id}`, 'online');
}

function insertModelEvent(db, row) {
  db.prepare(`INSERT INTO model_promotion_events
    (id, task_category, type, from_identifier, to_identifier, actor, evidence, created_at,
     account_id, tenant_id, project_id)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(row.id, row.taskCategory ?? 'w141', 'promote', 'w141-champion', 'w141-candidate',
      'synthetic', `${TOKEN} model event ${row.id}`, row.createdAt ?? '2026-12-22T02:00:00.000Z',
      row.accountId ?? null, row.tenantId ?? null, row.projectId ?? null);
}

function insertPluginEvent(db, row) {
  db.prepare(`INSERT INTO plugin_events
    (id, plugin_id, type, details_json, created_at, account_id, tenant_id)
    VALUES (?,?,?,?,?,?,?)`)
    .run(row.id, row.pluginId ?? PLUGIN_ID, row.type ?? 'configured',
      JSON.stringify({ note: `${TOKEN} plugin event ${row.id}` }),
      row.createdAt ?? '2026-12-22T02:00:00.000Z', row.accountId ?? null, row.tenantId ?? null);
}

function insertCommercialEvent(db, row) {
  db.prepare(`INSERT INTO commercial_events
    (id, tenant_id, type, actor, detail_json, created_at, account_id, organization_id, project_id)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(row.id, row.tenantId, 'edition_created', 'synthetic',
      JSON.stringify({ note: `${TOKEN} commercial event ${row.id}` }),
      row.createdAt ?? '2026-12-22T02:00:00.000Z',
      row.accountId ?? null, row.organizationId ?? null, row.projectId ?? null);
}

// Seed distinct per-account counts + attached event feeds through the real API
// (prompts/conversations/backlogs/approvals/shares) and direct canonical rows
// for the tables that only owner-only mutators can produce.
async function seedData(runtime, ctx) {
  const db = runtime.db;
  const promptIds = { owner: [], a: [], b: [], d: [] };
  const promptsByProject = {};
  const addPrompt = async (key, projectId, label, extra = {}) => {
    const res = await post(runtime.app, '/api/v1/prompts', ctx[key].cookie, {
      projectId, title: `${TOKEN} ${label}`,
      promptText: `${TOKEN} prompt ${label} in ${projectId}`, mode: 'ask', ...extra,
    });
    assert.equal(res.status, 201, `prompt create ${label}: ${res.text}`);
    const id = res.body?.id ?? res.body?.run?.id;
    assert.ok(id, `prompt create ${label} returned an id`);
    promptIds[key].push(id);
    (promptsByProject[projectId] ??= []).push(id);
    return id;
  };

  // A's conversation/backlog are only linked to A's own prompts; O and B must
  // not be able to use those filter ids to read the prompt list.
  const aBacklog = await post(runtime.app, '/api/v1/backlogs', ctx.a.cookie, {
    name: `${TOKEN} A backlog`, scopeType: 'project', scopeId: ctx.a.a1,
  });
  assert.equal(aBacklog.status, 201, `A backlog: ${aBacklog.text}`);
  const aBacklogId = aBacklog.body.id;
  const aConversation = await post(runtime.app, '/api/v1/conversations', ctx.a.cookie, {
    projectId: ctx.a.a1, title: `${TOKEN} A conversation`,
  });
  assert.equal(aConversation.status, 201, `A conversation: ${aConversation.text}`);
  const aConversationId = aConversation.body.id;

  await addPrompt('owner', ctx.ownerProjectId, 'owner-1');
  await addPrompt('a', ctx.a.a1, 'a1-1', { backlogId: aBacklogId, conversationId: aConversationId });
  await addPrompt('a', ctx.a.a1, 'a1-2');
  await addPrompt('a', ctx.a.a2, 'a2-1');
  await addPrompt('b', ctx.b.b1, 'b1-1');
  await addPrompt('b', ctx.b.b2, 'b2-1');
  await addPrompt('b', ctx.b.b2, 'b2-2');
  await addPrompt('b', ctx.b.b3, 'b3-1');
  await addPrompt('d', ctx.d.d1, 'd1-1');

  // Work items: distinct totals per account so an unfiltered COUNT(*) is visible.
  insertWorkItem(db, 'wi_w141_owner_1', ctx.ownerProjectId, 'Owner work 1');
  insertWorkItem(db, 'wi_w141_a1_1', ctx.a.a1, 'A work a1-1');
  insertWorkItem(db, 'wi_w141_a1_2', ctx.a.a1, 'A work a1-2');
  insertWorkItem(db, 'wi_w141_a2_1', ctx.a.a2, 'A work a2-1');
  insertWorkItem(db, 'wi_w141_b1_1', ctx.b.b1, 'B work b1-1');
  insertWorkItem(db, 'wi_w141_b2_1', ctx.b.b2, 'B work b2-1');
  insertWorkItem(db, 'wi_w141_b2_2', ctx.b.b2, 'B work b2-2');
  insertWorkItem(db, 'wi_w141_b3_1', ctx.b.b3, 'B work b3-1');
  insertWorkItem(db, 'wi_w141_b3_2', ctx.b.b3, 'B work b3-2');
  insertWorkItem(db, 'wi_w141_b3_3', ctx.b.b3, 'B work b3-3');
  for (let i = 1; i <= 5; i += 1) insertWorkItem(db, `wi_w141_d1_${i}`, ctx.d.d1, `D work ${i}`);

  // Devices: w58 device access is own-user only (plus explicit device shares).
  insertDevice(db, 'dev_w141_owner_1', ctx.owner.userId);
  insertDevice(db, 'dev_w141_a_1', ctx.a.userId);
  insertDevice(db, 'dev_w141_b_1', ctx.b.userId);
  insertDevice(db, 'dev_w141_b_2', ctx.b.userId);
  insertDevice(db, 'dev_w141_d_1', ctx.d.userId);

  // Pending approvals: O=1, A=2 (all on a1), B=3 (on b1), D=4 (on d1).
  const addApproval = async (key, projectId, label) => {
    const res = await post(runtime.app, '/api/v1/approvals', ctx[key].cookie, {
      kind: 'w141-owner-breadth', scope: 'project', scopeId: projectId,
      payload: { note: `${TOKEN} ${label}` },
    });
    assert.equal(res.status, 201, `approval create ${label}: ${res.text}`);
    return res.body.id;
  };
  await addApproval('owner', ctx.ownerProjectId, 'owner-1');
  await addApproval('a', ctx.a.a1, 'a-1');
  await addApproval('a', ctx.a.a1, 'a-2');
  await addApproval('b', ctx.b.b1, 'b-1');
  await addApproval('b', ctx.b.b1, 'b-2');
  await addApproval('b', ctx.b.b1, 'b-3');
  for (let i = 1; i <= 4; i += 1) await addApproval('d', ctx.d.d1, `d-${i}`);

  // A plugin row is needed for the plugin_events FK. Installing it as the owner
  // creates one owner-account 'installed' event.
  const installed = await post(runtime.app, '/api/v1/plugins/install', ctx.owner.cookie, {
    manifest: { id: PLUGIN_ID, name: 'W141 Owner Breadth Plugin', version: '1.0.0', apiVersion: '1', type: 'tool' },
  });
  assert.equal(installed.status, 201, `plugin install: ${installed.text}`);
  const installedEventId = db.prepare(
    "SELECT id FROM plugin_events WHERE plugin_id = ? AND type = 'installed' ORDER BY rowid DESC LIMIT 1",
  ).get(PLUGIN_ID).id;

  // Attributed event rows (migration 0065) per account/project + one legacy
  // NULL-ownership row each. A has events in BOTH a1 and a2 so a share of a1
  // cannot accidentally expose a2.
  insertModelEvent(db, { id: 'mpe_w141_owner', accountId: ctx.owner.accountId, tenantId: ctx.tenantId,
    projectId: ctx.ownerProjectId, taskCategory: 'w141-owner' });
  insertModelEvent(db, { id: 'mpe_w141_a1', accountId: ctx.a.accountId, tenantId: ctx.tenantId,
    projectId: ctx.a.a1, taskCategory: 'w141-a1' });
  insertModelEvent(db, { id: 'mpe_w141_a2', accountId: ctx.a.accountId, tenantId: ctx.tenantId,
    projectId: ctx.a.a2, taskCategory: 'w141-a2' });
  insertModelEvent(db, { id: 'mpe_w141_b1', accountId: ctx.b.accountId, tenantId: ctx.tenantId,
    projectId: ctx.b.b1, taskCategory: 'w141-b1' });
  insertModelEvent(db, { id: 'mpe_w141_d1', accountId: ctx.d.accountId, tenantId: ctx.otherTenantId,
    projectId: ctx.d.d1, taskCategory: 'w141-d1' });
  insertModelEvent(db, { id: 'mpe_w141_legacy', taskCategory: 'w141-legacy' });

  insertPluginEvent(db, { id: 'pev_w141_owner', accountId: ctx.owner.accountId, tenantId: ctx.tenantId });
  insertPluginEvent(db, { id: 'pev_w141_a', accountId: ctx.a.accountId, tenantId: ctx.tenantId });
  insertPluginEvent(db, { id: 'pev_w141_b', accountId: ctx.b.accountId, tenantId: ctx.tenantId });
  insertPluginEvent(db, { id: 'pev_w141_d', accountId: ctx.d.accountId, tenantId: ctx.otherTenantId });
  insertPluginEvent(db, { id: 'pev_w141_legacy' });

  insertCommercialEvent(db, { id: 'ce_w141_owner', tenantId: ctx.tenantId, accountId: ctx.owner.accountId,
    organizationId: ctx.ownerOrgId, projectId: ctx.ownerProjectId });
  insertCommercialEvent(db, { id: 'ce_w141_a1', tenantId: ctx.tenantId, accountId: ctx.a.accountId,
    organizationId: ctx.a.orgId, projectId: ctx.a.a1 });
  insertCommercialEvent(db, { id: 'ce_w141_a2', tenantId: ctx.tenantId, accountId: ctx.a.accountId,
    organizationId: ctx.a.orgId, projectId: ctx.a.a2 });
  insertCommercialEvent(db, { id: 'ce_w141_b1', tenantId: ctx.tenantId, accountId: ctx.b.accountId,
    organizationId: ctx.b.orgId, projectId: ctx.b.b1 });
  insertCommercialEvent(db, { id: 'ce_w141_d1', tenantId: ctx.otherTenantId, accountId: ctx.d.accountId,
    organizationId: ctx.d.orgId, projectId: ctx.d.d1 });
  insertCommercialEvent(db, { id: 'ce_w141_legacy', tenantId: ctx.tenantId });

  return { promptIds, promptsByProject, aBacklogId, aConversationId, installedEventId };
}

const SUMMARY_EXPECTED = Object.freeze({
  owner: { projects: 1, workItems: 1, pendingApprovals: 1, devices: 1 },
  a: { projects: 2, workItems: 3, pendingApprovals: 2, devices: 1 },
  b: { projects: 3, workItems: 6, pendingApprovals: 3, devices: 2 },
  d: { projects: 1, workItems: 5, pendingApprovals: 4, devices: 1 },
});

test('V6.5 A09 D2: auth-mode state/summary and progress are w58-scoped for the instance owner too', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedData(runtime, ctx);
      const db = runtime.db;

      // Temp SQLite really ran all migrations through 0065 (ownership columns).
      assert.ok(db.prepare("SELECT 1 AS ok FROM schema_migrations WHERE version = '0065_v64_ownership_columns'").get(),
        'temp SQLite is migrated through 0065_v64_ownership_columns');
      assert.ok(db.prepare('PRAGMA table_info(model_promotion_events)').all().some((c) => c.name === 'account_id'));
      assert.ok(db.prepare('PRAGMA table_info(plugin_events)').all().some((c) => c.name === 'tenant_id'));
      assert.ok(db.prepare('PRAGMA table_info(commercial_events)').all().some((c) => c.name === 'organization_id'));

      const totalProjects = db.prepare('SELECT COUNT(*) c FROM projects').get().c;
      const totalWorkItems = db.prepare('SELECT COUNT(*) c FROM work_items WHERE deleted_at IS NULL').get().c;
      const totalPendingApprovals = db.prepare("SELECT COUNT(*) c FROM approvals WHERE status='pending'").get().c;
      const totalDevices = db.prepare('SELECT COUNT(*) c FROM devices').get().c;
      assert.equal(totalProjects, 7);
      assert.equal(totalWorkItems, 15);
      assert.equal(totalPendingApprovals, 10);
      assert.equal(totalDevices, 5);

      // Every principal (O included) gets only its own accessible counts.
      for (const key of ['owner', 'a', 'b', 'd']) {
        const summary = await get(runtime.app, '/api/v1/state/summary', ctx[key].cookie);
        assert.equal(summary.status, 200, `${key} summary: ${summary.text}`);
        assert.equal(summary.body.projects, SUMMARY_EXPECTED[key].projects, `${key} projects`);
        assert.equal(summary.body.workItems, SUMMARY_EXPECTED[key].workItems, `${key} workItems`);
        assert.equal(summary.body.pendingApprovals, SUMMARY_EXPECTED[key].pendingApprovals,
          `${key} pendingApprovals`);
        assert.equal(summary.body.devices, SUMMARY_EXPECTED[key].devices, `${key} devices`);
        assert.equal(summary.body.owner.email, ctx[key].email, `${key} summary describes its own principal`);
        assert.ok(summary.body.projects < totalProjects, `${key} summary projects exclude other accounts`);
        assert.ok(summary.body.workItems < totalWorkItems, `${key} summary workItems exclude other accounts`);
        assert.ok(summary.body.pendingApprovals < totalPendingApprovals,
          `${key} summary pendingApprovals exclude other accounts`);
        assert.ok(summary.body.devices < totalDevices, `${key} summary devices exclude other accounts`);
      }

      // Unscoped progress is the union of only the caller's accessible projects.
      for (const key of ['owner', 'a', 'b', 'd']) {
        const own = await get(runtime.app, '/api/v1/progress', ctx[key].cookie);
        assert.equal(own.status, 200, `${key} unscoped progress: ${own.text}`);
        assert.deepEqual(sortedIds(own.body.prompts), [...data.promptIds[key]].sort(),
          `${key} unscoped progress contains only its own prompts`);
        assert.equal(own.body.counts.all, data.promptIds[key].length, `${key} unscoped progress counts`);
      }

      // Explicit projectId follows w58 project read for every principal.
      for (const key of ['owner', 'a', 'b', 'd']) {
        for (const projectId of ctx[key].projectIds) {
          const scoped = await get(runtime.app, `/api/v1/progress?projectId=${projectId}`, ctx[key].cookie);
          assert.equal(scoped.status, 200, `${key} own project ${projectId}: ${scoped.text}`);
          assert.deepEqual(sortedIds(scoped.body.prompts), [...(data.promptsByProject[projectId] ?? [])].sort(),
            `${key} progress lists the project's prompts`);
        }
      }
      for (const projectId of [ctx.a.a1, ctx.a.a2, ctx.b.b1, ctx.d.d1]) {
        assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${projectId}`, ctx.owner.cookie),
          `owner foreign project ${projectId}`);
      }
      assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${ctx.b.b1}`, ctx.a.cookie),
        'A foreign project progress');
      assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${ctx.d.d1}`, ctx.b.cookie),
        'B foreign-tenant project progress');
      assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a1}`, ctx.d.cookie),
        'D foreign-tenant project progress');

      // A's own backlogId / conversationId filters work for A, but cannot be
      // used by O to pull A's prompts through the unscoped list.
      const ownBacklogProgress = await get(runtime.app,
        `/api/v1/progress?backlogId=${data.aBacklogId}`, ctx.a.cookie);
      assert.equal(ownBacklogProgress.status, 200, ownBacklogProgress.text);
      assert.deepEqual(sortedIds(ownBacklogProgress.body.prompts), [data.promptIds.a[0]]);
      const ownerBacklogProgress = await get(runtime.app,
        `/api/v1/progress?backlogId=${data.aBacklogId}`, ctx.owner.cookie);
      assert.equal(ownerBacklogProgress.status, 200, ownerBacklogProgress.text);
      assert.deepEqual(ownerBacklogProgress.body.prompts, [],
        'foreign backlogId cannot leak prompts through the unscoped list');
      const ownConversationProgress = await get(runtime.app,
        `/api/v1/progress?conversationId=${data.aConversationId}`, ctx.a.cookie);
      assert.equal(ownConversationProgress.status, 200, ownConversationProgress.text);
      assert.deepEqual(sortedIds(ownConversationProgress.body.prompts), [data.promptIds.a[0]]);
      const ownerConversationProgress = await get(runtime.app,
        `/api/v1/progress?conversationId=${data.aConversationId}`, ctx.owner.cookie);
      assert.equal(ownerConversationProgress.status, 200, ownerConversationProgress.text);
      assert.deepEqual(ownerConversationProgress.body.prompts, [],
        'foreign conversationId cannot leak prompts through the unscoped list');
    });
  } finally { await provider.close(); }
});

test('V6.5 A09 D2: event feeds use the same account/tenant/project predicate for the instance owner', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedData(runtime, ctx);

      const expected = {
        owner: {
          model: ['mpe_w141_owner'],
          commercial: ['ce_w141_owner'],
          plugin: [data.installedEventId, 'pev_w141_owner'].sort(),
        },
        a: {
          model: ['mpe_w141_a1', 'mpe_w141_a2'],
          commercial: ['ce_w141_a1', 'ce_w141_a2'],
          plugin: ['pev_w141_a'],
        },
        b: { model: ['mpe_w141_b1'], commercial: ['ce_w141_b1'], plugin: ['pev_w141_b'] },
        d: { model: ['mpe_w141_d1'], commercial: ['ce_w141_d1'], plugin: ['pev_w141_d'] },
      };
      const legacyIds = ['mpe_w141_legacy', 'pev_w141_legacy', 'ce_w141_legacy'];
      for (const key of ['owner', 'a', 'b', 'd']) {
        const model = await get(runtime.app, '/api/v1/model-evolution/events', ctx[key].cookie);
        const commercial = await get(runtime.app, '/api/v1/commercial/events', ctx[key].cookie);
        const plugin = await get(runtime.app, `/api/v1/plugins/${PLUGIN_ID}/events`, ctx[key].cookie);
        for (const res of [model, commercial, plugin]) assert.equal(res.status, 200, res.text);
        assert.deepEqual(sortedIds(model.body.events), [...expected[key].model].sort(), `${key} model events`);
        assert.deepEqual(sortedIds(commercial.body.events), [...expected[key].commercial].sort(),
          `${key} commercial events`);
        assert.deepEqual(sortedIds(plugin.body.events), [...expected[key].plugin].sort(), `${key} plugin events`);
        for (const id of legacyIds) {
          assert.equal(model.text.includes(id), false, `${key} model feed hides ${id}`);
          assert.equal(commercial.text.includes(id), false, `${key} commercial feed hides ${id}`);
          assert.equal(plugin.text.includes(id), false, `${key} plugin feed hides ${id}`);
        }
      }
      // The instance owner no longer sees another same-tenant account's rows,
      // another tenant's rows, or legacy NULL-ownership rows.
      const ownerModel = await get(runtime.app, '/api/v1/model-evolution/events', ctx.owner.cookie);
      for (const id of ['mpe_w141_a1', 'mpe_w141_a2', 'mpe_w141_b1', 'mpe_w141_d1', 'mpe_w141_legacy']) {
        assert.equal(ownerModel.text.includes(id), false, `owner model feed excludes ${id}`);
      }
      const ownerCommercial = await get(runtime.app, '/api/v1/commercial/events', ctx.owner.cookie);
      for (const id of ['ce_w141_a1', 'ce_w141_a2', 'ce_w141_b1', 'ce_w141_d1', 'ce_w141_legacy']) {
        assert.equal(ownerCommercial.text.includes(id), false, `owner commercial feed excludes ${id}`);
      }
      const ownerPlugin = await get(runtime.app, `/api/v1/plugins/${PLUGIN_ID}/events`, ctx.owner.cookie);
      for (const id of ['pev_w141_a', 'pev_w141_b', 'pev_w141_d', 'pev_w141_legacy']) {
        assert.equal(ownerPlugin.text.includes(id), false, `owner plugin feed excludes ${id}`);
      }

      // Query-string filters cannot widen the scope.
      const ownerFiltered = await get(runtime.app,
        '/api/v1/model-evolution/events?taskCategory=w141-a1', ctx.owner.cookie);
      assert.equal(ownerFiltered.status, 200, ownerFiltered.text);
      assert.deepEqual(ownerFiltered.body.events, []);
      const aFiltered = await get(runtime.app,
        '/api/v1/model-evolution/events?taskCategory=w141-a1', ctx.a.cookie);
      assert.equal(aFiltered.status, 200, aFiltered.text);
      assert.deepEqual(sortedIds(aFiltered.body.events), ['mpe_w141_a1']);

      // A missing plugin is indistinguishable from an existing plugin with no
      // own-account events for the owner too (no existence oracle).
      const ownerMissing = await get(runtime.app,
        '/api/v1/plugins/w141-no-such-plugin/events', ctx.owner.cookie);
      assert.equal(ownerMissing.status, 200, ownerMissing.text);
      assert.deepEqual(ownerMissing.body.events, []);
    });
  } finally { await provider.close(); }
});

test('V6.5 A09 D2: a project read share opens only that project to O/B; owner is not a wildcard', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      const ctx = await seedPrincipals(runtime);
      const data = await seedData(runtime, ctx);

      // A shares ONE project (a1) with the instance owner O.
      const shareToOwner = await post(runtime.app, '/api/v1/shares', ctx.a.cookie, {
        accountId: ctx.owner.accountId, resourceType: 'project', resourceId: ctx.a.a1, actions: ['read'],
      });
      assert.equal(shareToOwner.status, 201, shareToOwner.text);
      const ownerShareId = shareToOwner.body.share.id;
      assert.equal(shareToOwner.body.share.accountId, ctx.owner.accountId);

      // O's summary now includes exactly the shared project's rows (and still
      // only O's own device). a2 stays excluded.
      const ownerSummary = await get(runtime.app, '/api/v1/state/summary', ctx.owner.cookie);
      assert.equal(ownerSummary.status, 200, ownerSummary.text);
      assert.equal(ownerSummary.body.projects, 2, 'owner sees own + shared project');
      assert.equal(ownerSummary.body.workItems, 3, 'owner sees own + shared project work items');
      assert.equal(ownerSummary.body.pendingApprovals, 3, 'owner sees own + shared project approvals');
      assert.equal(ownerSummary.body.devices, 1, 'project share does not grant another user device');

      // Explicit and unscoped progress get a1 only.
      const ownerA1 = await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a1}`, ctx.owner.cookie);
      assert.equal(ownerA1.status, 200, ownerA1.text);
      assert.deepEqual(sortedIds(ownerA1.body.prompts), [...data.promptsByProject[ctx.a.a1]].sort());
      const ownerA2 = await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a2}`, ctx.owner.cookie);
      assertAuthzDenied(ownerA2, 'owner still denied a2');
      const ownerUnscoped = await get(runtime.app, '/api/v1/progress', ctx.owner.cookie);
      assert.equal(ownerUnscoped.status, 200, ownerUnscoped.text);
      assert.deepEqual(sortedIds(ownerUnscoped.body.prompts),
        [...data.promptIds.owner, ...data.promptsByProject[ctx.a.a1]].sort(),
        'owner unscoped progress = own + shared project only');

      // Project-attributed model/commercial events follow the shared project;
      // plugin events stay account-only and never follow a project share.
      const ownerModel = await get(runtime.app, '/api/v1/model-evolution/events', ctx.owner.cookie);
      assert.deepEqual(sortedIds(ownerModel.body.events), ['mpe_w141_a1', 'mpe_w141_owner'].sort());
      assert.equal(ownerModel.text.includes('mpe_w141_a2'), false);
      const ownerCommercial = await get(runtime.app, '/api/v1/commercial/events', ctx.owner.cookie);
      assert.deepEqual(sortedIds(ownerCommercial.body.events), ['ce_w141_a1', 'ce_w141_owner'].sort());
      assert.equal(ownerCommercial.text.includes('ce_w141_a2'), false);
      const ownerPlugin = await get(runtime.app, `/api/v1/plugins/${PLUGIN_ID}/events`, ctx.owner.cookie);
      assert.equal(ownerPlugin.text.includes('pev_w141_a'), false,
        'plugin events stay account-only after a project read share');
      assert.deepEqual(sortedIds(ownerPlugin.body.events),
        [data.installedEventId, 'pev_w141_owner'].sort());

      // A still owns its two projects and its own counts (share does not move
      // ownership) and B is still excluded from A's projects.
      const aSummary = await get(runtime.app, '/api/v1/state/summary', ctx.a.cookie);
      assert.deepEqual({ projects: aSummary.body.projects, workItems: aSummary.body.workItems,
        pendingApprovals: aSummary.body.pendingApprovals, devices: aSummary.body.devices },
      { projects: 2, workItems: 3, pendingApprovals: 2, devices: 1 });
      assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a1}`, ctx.b.cookie),
        'B still denied A project before its own share');

      // A also shares a2 (read) with B.
      const shareToB = await post(runtime.app, '/api/v1/shares', ctx.a.cookie, {
        accountId: ctx.b.accountId, resourceType: 'project', resourceId: ctx.a.a2, actions: ['read'],
      });
      assert.equal(shareToB.status, 201, shareToB.text);
      const bSummary = await get(runtime.app, '/api/v1/state/summary', ctx.b.cookie);
      assert.equal(bSummary.status, 200, bSummary.text);
      assert.equal(bSummary.body.projects, 4, 'B sees own 3 + shared a2');
      assert.equal(bSummary.body.workItems, 7, 'B sees own + a2 work items');
      assert.equal(bSummary.body.pendingApprovals, 3, 'B has no approval on a2');
      assert.equal(bSummary.body.devices, 2, 'B device count unchanged');
      const bA2 = await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a2}`, ctx.b.cookie);
      assert.equal(bA2.status, 200, bA2.text);
      assert.deepEqual(sortedIds(bA2.body.prompts), [data.promptIds.a[2]]);
      const bModel = await get(runtime.app, '/api/v1/model-evolution/events', ctx.b.cookie);
      assert.deepEqual(sortedIds(bModel.body.events), ['mpe_w141_a2', 'mpe_w141_b1'].sort());
      const bCommercial = await get(runtime.app, '/api/v1/commercial/events', ctx.b.cookie);
      assert.deepEqual(sortedIds(bCommercial.body.events), ['ce_w141_a2', 'ce_w141_b1'].sort());
      const bPlugin = await get(runtime.app, `/api/v1/plugins/${PLUGIN_ID}/events`, ctx.b.cookie);
      assert.equal(bPlugin.text.includes('pev_w141_a'), false);
      // O did not gain a2 through B's share.
      assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a2}`, ctx.owner.cookie),
        'owner still denied a2 after A shares it with B');
      assert.equal((await get(runtime.app, '/api/v1/state/summary', ctx.owner.cookie)).body.projects, 2);

      // Revoking O's share immediately removes the shared project from every
      // scoped surface, restoring O's own-only counts.
      const revoke = await post(runtime.app, `/api/v1/shares/${ownerShareId}/revoke`, ctx.a.cookie,
        { reason: 'w141 owner-breadth test revoke' });
      assert.equal(revoke.status, 200, revoke.text);
      assertAuthzDenied(await get(runtime.app, `/api/v1/progress?projectId=${ctx.a.a1}`, ctx.owner.cookie),
        'owner denied a1 after revoke');
      const afterRevoke = await get(runtime.app, '/api/v1/state/summary', ctx.owner.cookie);
      assert.equal(afterRevoke.body.projects, 1);
      assert.equal(afterRevoke.body.workItems, 1);
      assert.equal(afterRevoke.body.pendingApprovals, 1);
      const ownerModelAfter = await get(runtime.app, '/api/v1/model-evolution/events', ctx.owner.cookie);
      assert.deepEqual(sortedIds(ownerModelAfter.body.events), ['mpe_w141_owner']);
      const ownerCommercialAfter = await get(runtime.app, '/api/v1/commercial/events', ctx.owner.cookie);
      assert.deepEqual(sortedIds(ownerCommercialAfter.body.events), ['ce_w141_owner']);
      const ownerUnscopedAfter = await get(runtime.app, '/api/v1/progress', ctx.owner.cookie);
      assert.deepEqual(sortedIds(ownerUnscopedAfter.body.prompts), [...data.promptIds.owner].sort());
    });
  } finally { await provider.close(); }
});

test('V6.5 A09 D2: unconfigured legacy runtime keeps the original global owner behaviour', async () => {
  await withAuthEnv({}, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
    });
    try {
      const db = runtime.db;
      const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
      // A second same-tenant account/project exists only as data: unconfigured
      // legacy mode has no sessions and the single local owner sees everything.
      db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
        .run('o_w141_legacy_other', owner.tenant_id, 'W141 Legacy Other Org');
      db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`)
        .run('u_w141_legacy_other', owner.tenant_id, 'w141-legacy-other@example.invalid',
          'W141 Legacy Other', 'org_owner', 'active');
      db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run('o_w141_legacy_other', 'u_w141_legacy_other', 'org_owner');
      db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
        .run('w_w141_legacy_other', 'o_w141_legacy_other', 'W141 Legacy Other Workspace');
      db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
        .run('p_w141_legacy_owner', runtime.bootstrap.workspaceId, 'W141 Legacy Owner Project', 'greenfield', 'active');
      db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
        .run('p_w141_legacy_other', 'w_w141_legacy_other', 'W141 Legacy Other Project', 'greenfield', 'active');

      db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
        .run('pr_w141_legacy_owner', 'p_w141_legacy_owner', `${TOKEN} legacy owner prompt`);
      db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
        .run('pr_w141_legacy_other', 'p_w141_legacy_other', `${TOKEN} legacy other prompt`);

      insertWorkItem(db, 'wi_w141_legacy_owner', 'p_w141_legacy_owner', 'Legacy owner work');
      insertWorkItem(db, 'wi_w141_legacy_other', 'p_w141_legacy_other', 'Legacy other work');
      insertDevice(db, 'dev_w141_legacy_owner', runtime.bootstrap.owner.id);
      insertDevice(db, 'dev_w141_legacy_other', 'u_w141_legacy_other');

      for (const [label, projectId] of [['owner', 'p_w141_legacy_owner'], ['other', 'p_w141_legacy_other']]) {
        const res = await post(runtime.app, '/api/v1/approvals', undefined, {
          kind: 'w141-legacy', scope: 'project', scopeId: projectId,
          payload: { note: `${TOKEN} legacy ${label} approval` },
        });
        assert.equal(res.status, 201, `legacy approval ${label}: ${res.text}`);
      }

      // Unconfigured plugin install has no session; its event is NULL-owned
      // legacy data (no principal to stamp).
      const installed = await post(runtime.app, '/api/v1/plugins/install', undefined, {
        manifest: { id: PLUGIN_ID, name: 'W141 Legacy Plugin', version: '1.0.0', apiVersion: '1', type: 'tool' },
      });
      assert.equal(installed.status, 201, `legacy plugin install: ${installed.text}`);

      insertModelEvent(db, { id: 'mpe_w141_legacy_null' });
      insertModelEvent(db, { id: 'mpe_w141_legacy_other', accountId: 'acc_u_w141_legacy_other',
        tenantId: owner.tenant_id, projectId: 'p_w141_legacy_other' });
      insertPluginEvent(db, { id: 'pev_w141_legacy_null' });
      insertPluginEvent(db, { id: 'pev_w141_legacy_other', accountId: 'acc_u_w141_legacy_other',
        tenantId: owner.tenant_id });
      insertCommercialEvent(db, { id: 'ce_w141_legacy_null', tenantId: owner.tenant_id });
      insertCommercialEvent(db, { id: 'ce_w141_legacy_other', tenantId: owner.tenant_id,
        accountId: 'acc_u_w141_legacy_other', organizationId: 'o_w141_legacy_other',
        projectId: 'p_w141_legacy_other' });

      const summary = await get(runtime.app, '/api/v1/state/summary', undefined);
      assert.equal(summary.status, 200, summary.text);
      assert.equal(summary.body.projects, 2, 'legacy owner summary counts every project');
      assert.equal(summary.body.workItems, 2, 'legacy owner summary counts every work item');
      assert.equal(summary.body.pendingApprovals, 2, 'legacy owner summary counts every pending approval');
      assert.equal(summary.body.devices, 2, 'legacy owner summary counts every device');
      assert.equal(summary.body.owner.email, runtime.bootstrap.owner.email);

      const unscoped = await get(runtime.app, '/api/v1/progress', undefined);
      assert.equal(unscoped.status, 200, unscoped.text);
      assert.deepEqual(sortedIds(unscoped.body.prompts), ['pr_w141_legacy_other', 'pr_w141_legacy_owner']);
      const foreign = await get(runtime.app, '/api/v1/progress?projectId=p_w141_legacy_other', undefined);
      assert.equal(foreign.status, 200, foreign.text);
      assert.deepEqual(sortedIds(foreign.body.prompts), ['pr_w141_legacy_other']);

      const model = await get(runtime.app, '/api/v1/model-evolution/events', undefined);
      assert.equal(model.status, 200, model.text);
      assert.ok(model.body.events.some((e) => e.id === 'mpe_w141_legacy_null'), 'legacy NULL model row visible');
      assert.ok(model.body.events.some((e) => e.id === 'mpe_w141_legacy_other'), 'legacy other-account model row visible');
      const commercial = await get(runtime.app, '/api/v1/commercial/events', undefined);
      assert.equal(commercial.status, 200, commercial.text);
      assert.ok(commercial.body.events.some((e) => e.id === 'ce_w141_legacy_null'), 'legacy NULL commercial row visible');
      assert.ok(commercial.body.events.some((e) => e.id === 'ce_w141_legacy_other'),
        'legacy same-tenant other-account commercial row visible');
      const plugin = await get(runtime.app, `/api/v1/plugins/${PLUGIN_ID}/events`, undefined);
      assert.equal(plugin.status, 200, plugin.text);
      assert.ok(plugin.body.events.some((e) => e.id === 'pev_w141_legacy_null'), 'legacy NULL plugin row visible');
      assert.ok(plugin.body.events.some((e) => e.id === 'pev_w141_legacy_other'),
        'legacy other-account plugin row visible');
    } finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
});

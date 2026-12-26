// V6.4 A06 — shared-account (B) write / execute permission boundary tests.
//
// Real auth-gated createApp + real temp SQLite migrations through 0064 + two
// (and, for cross-tenant isolation, three) session principals signed in through
// the multi-signal loopback test IdP. No live Google login, no production
// secrets, no real data.
//
// Share action mapping (AUTHZ_ACTIONS, canonical order):
//   read    = view workspace / project / prompt / conversation / goal
//   write   = create + edit project-scoped prompts, conversations and goals
//   execute = dispatch / claim a shared prompt (send-now + assertExecutionTarget)
//   delete / manage / share / export / cost / approve = NOT implied by write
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

const CLIENT_ID = '1234567890-w98test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w98-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43198/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-9801', email: 'w98-owner@example.invalid', email_verified: true,
  name: 'W98 Owner', picture: 'https://example.invalid/w98-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-9802', email: 'w98-second@example.invalid', email_verified: true,
  name: 'W98 Second', picture: 'https://example.invalid/w98-second.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-third-9803', email: 'w98-third@example.invalid', email_verified: true,
  name: 'W98 Third', picture: 'https://example.invalid/w98-third.png',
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

function tempShareDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-shares-shared-write-'));
  return {
    dir,
    dbPath: join(dir, 'shares-write.sqlite'),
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
  return withAuthEnv({ SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET, SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
    const temp = tempShareDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      localAIAdmissionMode: 'off', // W876: queue/claim test with a stubbed worker; local-AI admission out of scope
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
      verifiedAt: new Date().toISOString(), method: 'w98-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w98-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w98-test-verified-identity' },
  });
}

// A second org owner in the same tenant but its own organization. w58 grants it
// only its own org/workspace/project unless an explicit share names an owner resource.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w98_second';
  const userId = 'u_w98_second_owner';
  const workspaceId = 'w_w98_second';
  const projectId = 'p_w98_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W98 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W98 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W98 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W98 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// A third owner account in a DIFFERENT tenant: cross-tenant id guesses must be
// indistinguishable from missing rows and can never be grant targets.
function createThirdTenantAccount(runtime) {
  const tenantId = 't_w98_third_tenant';
  const orgId = 'o_w98_third';
  const userId = 'u_w98_third_owner';
  const workspaceId = 'w_w98_third';
  const projectId = 'p_w98_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w98-third', 'W98 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W98 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W98 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W98 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W98 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

// Owner-owned resources: workspace w1 has projects p1/p2, workspace w2 has p3.
// Each project carries one prompt and one conversation.
function seedOwnerResources(runtime) {
  const db = runtime.db;
  const w1 = runtime.bootstrap.workspaceId;
  const orgId = runtime.bootstrap.orgId
    ?? db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(w1).org_id;
  const w2 = 'w_w98_unshared';
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(w2, orgId, 'W98 Unshared Workspace');
  const p1 = 'p_w98_one';
  const p2 = 'p_w98_two';
  const p3 = 'p_w98_other';
  for (const [id, workspaceId, name] of [
    [p1, w1, 'W98 One'], [p2, w1, 'W98 Two'], [p3, w2, 'W98 Other'],
  ]) {
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(id, workspaceId, name, 'greenfield', 'active');
    db.prepare('INSERT INTO conversations (id, project_id, title) VALUES (?,?,?)')
      .run(`c_${id}`, id, `W98 chat ${id}`);
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, conversation_id) VALUES (?,?,?,?)')
      .run(`pr_${id}`, id, `W98 prompt ${id}`, `c_${id}`);
  }
  return {
    orgId, w1, w2, p1, p2, p3,
    c1: `c_${p1}`, c2: `c_${p2}`, c3: `c_${p3}`,
    prompt1: `pr_${p1}`, prompt2: `pr_${p2}`, prompt3: `pr_${p3}`,
  };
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

async function createShare(runtime, cookie, body) {
  return requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
}

// No in-place edit exists: change actions/expiry by revoke + create (a fresh row).
async function replaceShare(runtime, ownerCookie, oldShare, { accountId, resourceType, resourceId, actions, expiresAt }) {
  const revoked = await requestWithCookie(runtime.app, 'POST',
    `/api/v1/shares/${encodeURIComponent(oldShare.id)}/revoke`, { cookie: ownerCookie, body: { reason: 'w98 replace for action change' } });
  assert.equal(revoked.status, 200, await revoked.clone().text());
  const created = await createShare(runtime, ownerCookie, {
    accountId, resourceType, resourceId, actions,
    ...(expiresAt ? { expiresAt } : {}),
  });
  assert.equal(created.status, 201, await created.clone().text());
  return (await created.json()).share;
}

// The w58 anti-oracle rule: a same-org role denial is 403 authz/forbidden, while
// an account with no membership in the resource's org gets 404 authz/not-found.
// Both are denials; the share test asserts one of these two, never a 2xx/4xx app error.
async function assertAuthzDenied(res, label) {
  const body = await res.json().catch(() => ({}));
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${JSON.stringify(body)}`);
  assert.match(String(body.code ?? ''), /^authz\//, `${label}: expected an authz code, got ${JSON.stringify(body)}`);
  return body;
}

function assertNoSecretMaterial(value, forbiddenTexts = []) {
  const text = JSON.stringify(value);
  for (const forbidden of forbiddenTexts) {
    assert.equal(typeof forbidden === 'string' && forbidden.length > 0 && text.includes(forbidden), false,
      'response must not echo session tokens or secrets');
  }
}

async function createOwnerGoal(runtime, ownerCookie, projectId, title) {
  const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
    cookie: ownerCookie, body: { projectId, title, objective: `${title} objective` },
  });
  assert.equal(res.status, 201, await res.clone().text());
  return (await res.json()).goal;
}

function makeControlledWorker() {
  const gates = new Map();
  const worker = async (run, ctx) => {
    await new Promise((resolve) => {
      gates.set(run.id, () => resolve());
      ctx?.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    return { status: ctx?.signal?.aborted ? 'cancelled' : 'completed', output: 'w98 synthetic completion' };
  };
  return {
    worker,
    gates,
    releaseAll() { for (const release of gates.values()) release(); gates.clear(); },
  };
}

// ---------------------------------------------------------------------------
// 1. Read-only (view) share: B can read the shared workspace subtree (workspace,
//    project, prompt, conversation, goal) but every write/execute is denied and
//    creates or changes nothing. (No action is implied by `read`.)
// ---------------------------------------------------------------------------

test('V6.4 A06 shared write: read-only share lets B read the shared subtree but denies all writes, execute, delete, manage and share', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);
      const goalP1 = await createOwnerGoal(runtime, accounts.owner.cookie, data.p1, 'W98 visible goal');

      const createdRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId,
        resourceType: 'workspace',
        resourceId: data.w1,
        actions: ['read'],
      });
      assert.equal(createdRes.status, 201, await createdRes.clone().text());
      const share = (await createdRes.json()).share;
      assert.deepEqual(share.actions, ['read'], 'share view uses the canonical authz action names');

      // ---- allowed reads through the shared workspace subtree ----
      const ws = await getWithCookie(runtime.app, `/api/v1/workspaces/${data.w1}`, accounts.other.cookie);
      assert.equal(ws.status, 200, await ws.clone().text());
      assert.equal((await ws.json()).workspace.id, data.w1);
      const projects = await getWithCookie(runtime.app, `/api/v1/projects?workspaceId=${data.w1}`, accounts.other.cookie);
      assert.equal(projects.status, 200, await projects.clone().text());
      assert.deepEqual((await projects.json()).projects.map((project) => project.id).sort(), [data.p1, data.p2].sort());
      const context = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(context.status, 200, await context.clone().text());
      const prompts = await getWithCookie(runtime.app, `/api/v1/prompts?projectId=${data.p1}`, accounts.other.cookie);
      assert.equal(prompts.status, 200, await prompts.clone().text());
      assert.ok((await prompts.json()).runs.some((run) => run.id === data.prompt1));
      const prompt = await getWithCookie(runtime.app, `/api/v1/prompts/${data.prompt1}`, accounts.other.cookie);
      assert.equal(prompt.status, 200, await prompt.clone().text());
      const convs = await getWithCookie(runtime.app, `/api/v1/conversations?projectId=${data.p1}`, accounts.other.cookie);
      assert.equal(convs.status, 200, await convs.clone().text());
      assert.ok((await convs.json()).conversations.some((conversation) => conversation.id === data.c1), 'shared project conversation is readable');
      const messages = await getWithCookie(runtime.app, `/api/v1/conversations/${data.c1}/messages?projectId=${data.p1}`, accounts.other.cookie);
      assert.equal(messages.status, 200, await messages.clone().text());
      const goals = await getWithCookie(runtime.app, `/api/v1/goals?projectId=${data.p1}`, accounts.other.cookie);
      assert.equal(goals.status, 200, await goals.clone().text());
      assert.ok((await goals.json()).items.some((goal) => goal.id === goalP1.id), 'shared project goal is readable');
      const goal = await getWithCookie(runtime.app, `/api/v1/goals/${goalP1.id}`, accounts.other.cookie);
      assert.equal(goal.status, 200, await goal.clone().text());

      // ---- unshared workspace/sibling project remain invisible ----
      for (const path of [
        `/api/v1/workspaces/${data.w2}`,
        `/api/v1/projects/${data.p3}/context`,
        `/api/v1/prompts/${data.prompt3}`,
        `/api/v1/conversations?projectId=${data.p3}`,
        `/api/v1/conversations/${data.c3}/messages?projectId=${data.p3}`,
      ]) {
        await assertAuthzDenied(await getWithCookie(runtime.app, path, accounts.other.cookie), `GET ${path}`);
      }

      // ---- every write / execute / delete / manage is denied with authz/* ----
      const before = {
        prompts: runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(data.p1).n,
        conversations: runtime.db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE project_id = ?').get(data.p1).n,
        goals: runtime.db.prepare('SELECT COUNT(*) AS n FROM goals WHERE project_id = ?').get(data.p1).n,
        workspaceName: runtime.db.prepare('SELECT name FROM workspaces WHERE id = ?').get(data.w1).name,
      };
      const attempts = [
        ['POST', '/api/v1/prompts', { projectId: data.p1, promptText: 'read-only write' }],
        ['PATCH', `/api/v1/prompts/${data.prompt1}`, { projectId: data.p1, promptText: 'read-only edit' }],
        ['POST', `/api/v1/prompts/${data.prompt1}/send-now`, { projectId: data.p1 }],
        ['POST', '/api/v1/conversations', { projectId: data.p1, title: 'read-only conversation' }],
        ['PATCH', `/api/v1/conversations/${data.c1}`, { projectId: data.p1, title: 'read-only rename' }],
        ['POST', `/api/v1/conversations/${data.c1}/archive`, { projectId: data.p1 }],
        ['DELETE', `/api/v1/conversations/${data.c1}`, { projectId: data.p1 }],
        ['POST', '/api/v1/goals', { projectId: data.p1, title: 'read-only goal', objective: 'no' }],
        ['POST', `/api/v1/goals/${goalP1.id}/revise`, { expectedRevision: 1, changes: { title: 'read-only renamed goal' } }],
        ['DELETE', `/api/v1/projects/${data.p1}`, undefined],
        ['PATCH', `/api/v1/workspaces/${data.w1}`, { name: 'read-only workspace rename' }],
      ];
      for (const [method, path, body] of attempts) {
        const res = await requestWithCookie(runtime.app, method, path, { cookie: accounts.other.cookie, body });
        await assertAuthzDenied(res, `${method} ${path}`);
      }
      // Share management has its own service envelope (not authz/*): a read-only
      // grantee without the `share` action gets shares/forbidden 403.
      const deniedShare = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['write'],
      });
      assert.equal(deniedShare.status, 403);
      const deniedShareBody = await deniedShare.json();
      assert.equal(deniedShareBody.code, 'shares/forbidden');
      assert.equal(deniedShare.headers.get('cache-control'), 'no-store');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(data.p1).n, before.prompts, 'no prompt row was created by the read-only grant');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM conversations WHERE project_id = ?').get(data.p1).n, before.conversations, 'no conversation row was created');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM goals WHERE project_id = ?').get(data.p1).n, before.goals, 'no goal row was created');
      assert.equal(runtime.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(data.prompt1).prompt_text, `W98 prompt ${data.p1}`);
      assert.equal(runtime.db.prepare('SELECT title FROM goals WHERE id = ?').get(goalP1.id).title, 'W98 visible goal');
      assert.equal(runtime.db.prepare('SELECT name FROM workspaces WHERE id = ?').get(data.w1).name, before.workspaceName, 'the shared workspace was not renamed');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, 1, 'B could not create a share row');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Recreate the share with `write`: B can create/edit prompts, conversations
//    and goals inside the shared project; delete/manage/share and unshared
//    parents stay denied; body actor/role fields grant nothing; no implicit
//    owner/membership escalation.
// ---------------------------------------------------------------------------

test('V6.4 A06 shared write: write share allows project-scoped prompt/conversation/goal create+edit, denies delete/manage/share and unshared parents, and ignores body actors', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);
      const goalP3 = await createOwnerGoal(runtime, accounts.owner.cookie, data.p3, 'W98 unshared goal');

      const initial = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId,
        resourceType: 'workspace',
        resourceId: data.w1,
        actions: ['read'],
      });
      assert.equal(initial.status, 201, await initial.clone().text());
      const viewShare = (await initial.json()).share;

      const writeShare = await replaceShare(runtime, accounts.owner.cookie, viewShare, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write'],
      });
      assert.deepEqual(writeShare.actions, ['read', 'write'], 'write is the share action covering create/edit; there is no edit action');
      assert.notEqual(writeShare.id, viewShare.id);

      // ---- allowed writes ----
      const promptRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, promptText: 'B wrote this prompt',
          // Forged identity/ownership fields must be ignored, never used as the actor.
          actorId: accounts.ownerUserId, ownerUserId: accounts.ownerUserId,
          actorAccountId: accounts.ownerAccountId, createdBy: accounts.ownerAccountId,
          roles: ['org_owner'], isOwner: true,
        },
      });
      assert.equal(promptRes.status, 201, await promptRes.clone().text());
      const prompt = await promptRes.json();
      assert.equal(prompt.projectId, data.p1);
      const promptRow = runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.ok(promptRow, 'B-created prompt row exists');
      assert.equal(promptRow.project_id, data.p1);
      // V6.4 A09 (intentional limitation → fixed): B's shared-project prompt is
      // attributed to the authenticated principal B, never the owner A / body.
      assert.equal(JSON.parse(promptRow.context_json).initiatingUserId, accounts.secondUserId,
        'the B-created prompt is attributed to the authenticated principal B');
      assert.notEqual(JSON.parse(promptRow.context_json).initiatingUserId, accounts.ownerUserId,
        'body actor fields did not change the server-derived initiating user');

      const editRes = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/prompts/${prompt.id}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1, promptText: 'B edited this prompt' },
      });
      assert.equal(editRes.status, 200, await editRes.clone().text());
      assert.equal((await editRes.json()).changed, true);
      assert.equal(runtime.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(prompt.id).prompt_text, 'B edited this prompt');
      const priorityRes = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/prompts/${prompt.id}/priority`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1, priority: 'high' },
      });
      assert.equal(priorityRes.status, 200, await priorityRes.clone().text());
      assert.equal(runtime.db.prepare('SELECT priority FROM prompt_runs WHERE id = ?').get(prompt.id).priority, 'high');

      const convRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/conversations', {
        cookie: accounts.other.cookie, body: { projectId: data.p1, title: 'B thread' },
      });
      assert.equal(convRes.status, 201, await convRes.clone().text());
      const conv = await convRes.json();
      assert.equal(conv.projectId, data.p1);
      const convEdit = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/conversations/${conv.id}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1, title: 'B renamed thread' },
      });
      assert.equal(convEdit.status, 200, await convEdit.clone().text());
      assert.equal((await convEdit.json()).title, 'B renamed thread');
      const convArchive = await requestWithCookie(runtime.app, 'POST', `/api/v1/conversations/${conv.id}/archive`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      assert.equal(convArchive.status, 200, await convArchive.clone().text());
      assert.equal(runtime.db.prepare('SELECT archived FROM conversations WHERE id = ?').get(conv.id).archived, 1);

      const goalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, title: 'B goal', objective: 'goal written through shared project write',
          actorId: accounts.ownerUserId, ownerUserId: accounts.ownerUserId, createdBy: accounts.ownerUserId,
        },
      });
      assert.equal(goalRes.status, 201, await goalRes.clone().text());
      const goal = (await goalRes.json()).goal;
      assert.equal(goal.projectId, data.p1);
      // V6.4 A09 (intentional limitation → fixed): the goal belongs to the
      // authenticated shared principal B, not the bootstrap owner A.
      assert.equal(goal.ownerUserId, accounts.secondUserId,
        'the goal route owns goals as the authenticated session principal B');
      assert.notEqual(goal.ownerUserId, accounts.ownerUserId,
        'body actor fields cannot assign ownership to the owner A');
      const reviseRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/goals/${goal.id}/revise`, {
        cookie: accounts.other.cookie, body: { expectedRevision: 1, changes: { title: 'B goal revised' }, summary: 'w98' },
      });
      assert.equal(reviseRes.status, 200, await reviseRes.clone().text());
      assert.equal((await reviseRes.json()).goal.title, 'B goal revised');

      // ---- denied: unshared project / unshared parent / sibling workspace ----
      const deniedWrites = [
        ['POST', '/api/v1/prompts', { projectId: data.p3, promptText: 'unshared project prompt' }],
        ['POST', '/api/v1/conversations', { projectId: data.p3, title: 'unshared project chat' }],
        ['POST', '/api/v1/goals', { projectId: data.p3, title: 'unshared goal', objective: 'no' }],
        ['POST', '/api/v1/goals', { projectId: data.p1, workspaceId: data.w2, title: 'mismatch', objective: 'no' }],
        ['POST', '/api/v1/prompts', { projectId: data.p1, goalId: goalP3.id, promptText: 'unshared goal parent' }],
        ['PATCH', `/api/v1/prompts/${data.prompt3}`, { projectId: data.p3, promptText: 'unshared prompt edit' }],
        ['PATCH', `/api/v1/conversations/${data.c3}`, { projectId: data.p3, title: 'unshared chat edit' }],
        ['DELETE', `/api/v1/projects/${data.p1}`, undefined],
        ['PATCH', `/api/v1/workspaces/${data.w1}`, { name: 'B renames shared workspace' }],
      ];
      const countsBeforeDenied = {
        prompts: runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n,
        conversations: runtime.db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n,
        goals: runtime.db.prepare('SELECT COUNT(*) AS n FROM goals').get().n,
      };
      for (const [method, path, body] of deniedWrites) {
        const res = await requestWithCookie(runtime.app, method, path, { cookie: accounts.other.cookie, body });
        await assertAuthzDenied(res, `${method} ${path}`);
      }
      // write does not imply share: B (no `share` action) cannot create or elevate a share.
      const shareRowsBeforeDeniedCreate = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n;
      const deniedShare = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['write', 'execute'],
      });
      assert.equal(deniedShare.status, 403, await deniedShare.clone().text());
      assert.equal((await deniedShare.json()).code, 'shares/forbidden');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, shareRowsBeforeDeniedCreate, 'B could not create a share row');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n, countsBeforeDenied.prompts, 'denied writes created no prompt rows');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM conversations').get().n, countsBeforeDenied.conversations, 'denied writes created no conversation rows');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM goals').get().n, countsBeforeDenied.goals, 'denied writes created no goal rows');
      assert.equal(runtime.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(data.prompt3).prompt_text, `W98 prompt ${data.p3}`);

      // Same-project parents that belong to ANOTHER project are refused by the handler.
      for (const body of [
        { projectId: data.p1, promptText: 'wrong-project parent prompt', parentPromptId: data.prompt3 },
        { projectId: data.p1, promptText: 'wrong-project conversation', conversationId: data.c3 },
      ]) {
        const res = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', { cookie: accounts.other.cookie, body });
        assert.equal(res.status, 400, `cross-project child ${JSON.stringify(body)} → ${res.status}: ${await res.clone().text()}`);
      }
      assert.equal(runtime.db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(data.prompt1).prompt_text, `W98 prompt ${data.p1}`);

      // ---- write does NOT imply delete: delete-capable conversation action is denied ----
      const convDelete = await requestWithCookie(runtime.app, 'POST', `/api/v1/conversations/${conv.id}/delete`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      await assertAuthzDenied(convDelete, 'POST /api/v1/conversations/:id/delete');

      // ---- no implicit ownership/membership escalation ----
      const projectsBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE workspace_id = ?').get(data.w1).n;
      const createProject = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
        cookie: accounts.other.cookie, body: { name: 'B tries to create in shared workspace', workspaceId: data.w1 },
      });
      assert.ok([403, 404].includes(createProject.status), `shared workspace project create should be denied by the owner-scoped lifecycle service, got ${createProject.status}`);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE workspace_id = ?').get(data.w1).n, projectsBefore,
        'write share did not let B create a project in the owner organization');
      const moveProject = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/projects/${data.p1}/workspace`, {
        cookie: accounts.other.cookie, body: { workspaceId: accounts.second.workspaceId },
      });
      assert.ok([403, 404, 409].includes(moveProject.status), `cross-org project move must be refused, got ${moveProject.status}`);
      assert.equal(runtime.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(data.p1).workspace_id, data.w1,
        'project was not moved out of the shared workspace');
      const moveProjectOther = await requestWithCookie(runtime.app, 'PATCH', `/api/v1/projects/${data.p1}/workspace`, {
        cookie: accounts.other.cookie, body: { workspaceId: data.w2 },
      });
      await assertAuthzDenied(moveProjectOther, 'PATCH /api/v1/projects/:id/workspace → unshared target');
      assert.equal(runtime.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(data.p1).workspace_id, data.w1);

      // B's own organization membership/rows are unchanged by the share: its
      // own project stays readable and its own conversation write path works.
      const ownContext = await getWithCookie(runtime.app, `/api/v1/projects/${accounts.second.projectId}/context`, accounts.other.cookie);
      assert.equal(ownContext.status, 200, await ownContext.clone().text());
      const ownConversation = await requestWithCookie(runtime.app, 'POST', '/api/v1/conversations', {
        cookie: accounts.other.cookie, body: { projectId: accounts.second.projectId, title: 'B own project conversation' },
      });
      assert.equal(ownConversation.status, 201, await ownConversation.clone().text());
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. `execute` share + real claim dispatch: assertExecutionTarget and the
//    send-now claim require `execute` (not write), the project must match the
//    workspace, and unshared/mismatched targets are denied. Revoke and expiry
//    block the very next write/execute.
// ---------------------------------------------------------------------------

test('V6.4 A06 shared execute: execute share enables assertExecutionTarget + a real send-now claim; write alone does not; mismatches, unshared targets, revoke and expiry deny immediately', async () => {
  const provider = await startIdp();
  let clockOffset = 0;
  const control = makeControlledWorker();
  try {
    await withShareRuntime(provider, async (runtime) => {
      try {
        const accounts = await prepareTwoAccounts(runtime);
        const data = seedOwnerResources(runtime);
        const ctxB = runtime.principalAuthz.resolveSession(accounts.other.token);
        const expectTargetDenied = (options, code, status) => {
          assert.throws(
            () => runtime.principalAuthz.assertExecutionTarget(ctxB, options),
            (error) => error?.code === code && (status === undefined || error?.status === status),
            `assertExecutionTarget ${JSON.stringify(options)} should fail ${code}`,
          );
        };

        let share = (await (await createShare(runtime, accounts.owner.cookie, {
          accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'write'],
        })).json()).share;

        // write alone cannot execute: both the service target check and the HTTP claim path deny.
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p1 }, 'authz/not-found', 404);
        const writeOnlySend = await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt1}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p1 },
        });
        await assertAuthzDenied(writeOnlySend, 'send-now with read+write only');
        assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(data.prompt1).status, 'queued',
          'a denied send-now did not claim the prompt');

        // Add execute (revoke + create; the old row stays as inactive history).
        share = await replaceShare(runtime, accounts.owner.cookie, share, {
          accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
          actions: ['read', 'write', 'execute'],
        });
        assert.deepEqual(share.actions, ['read', 'write', 'execute']);

        // ---- assertExecutionTarget: allowed only with execute + exact parent chain ----
        assert.equal(runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }).allowed, true);
        assert.equal(runtime.principalAuthz.assertExecutionTarget(ctxB, {
          workspaceId: data.w1, projectId: data.p1, promptId: data.prompt1, conversationId: data.c1,
        }).allowed, true);
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p3 }, 'authz/project-workspace-mismatch', 409);
        expectTargetDenied({ workspaceId: data.w2, projectId: data.p1 }, 'authz/project-workspace-mismatch', 409);
        expectTargetDenied({ workspaceId: data.w2, projectId: data.p3 }, 'authz/not-found', 404);
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p1, promptId: data.prompt2 }, 'authz/execution-target-mismatch', 409);
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p1, conversationId: data.c2 }, 'authz/execution-target-mismatch', 409);
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p1, promptId: data.prompt2, conversationId: data.c1 }, 'authz/execution-target-mismatch', 409);
        // B's own org still authorizes its own workspace/project (membership untouched).
        assert.equal(runtime.principalAuthz.assertExecutionTarget(ctxB, {
          workspaceId: accounts.second.workspaceId, projectId: accounts.second.projectId,
        }).allowed, true);

        // ---- HTTP: mismatched / unshared claims are denied before any claim ----
        const crossProjectSend = await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt1}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p2 },
        });
        assert.equal(crossProjectSend.status, 404, 'promptId from another project cannot be claimed through projectId p2');
        assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(data.prompt1).status, 'queued');
        const unsharedSend = await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt3}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p3 },
        });
        await assertAuthzDenied(unsharedSend, 'send-now on unshared project prompt');
        assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(data.prompt3).status, 'queued');

        // ---- allowed: real claim through the durable prompt scheduler ----
        runtime.scheduler.started = true;
        const claimed = await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt1}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p1 },
        });
        assert.equal(claimed.status, 200, await claimed.clone().text());
        const claimedBody = await claimed.json();
        assert.equal(claimedBody.action, 'claimed');
        assert.equal(claimedBody.sent, true);
        assert.equal(claimedBody.status, 'running');
        const claimedRow = runtime.db.prepare('SELECT status, lease_owner FROM prompt_runs WHERE id = ?').get(data.prompt1);
        assert.equal(claimedRow.status, 'running');
        assert.ok(claimedRow.lease_owner, 'the scheduler owns the lease after the allowed execute claim');
        const secondSend = await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt1}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p1 },
        });
        assert.equal(secondSend.status, 409, 'a claimed/running prompt is not claimable again');
        assert.equal((await secondSend.json()).code, 'queue/claimed');

        // ---- revoke: the very next write / execute / target check is denied ----
        const revoked = await requestWithCookie(runtime.app, 'POST', `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, {
          cookie: accounts.owner.cookie, body: { reason: 'w98 revoke before next request' },
        });
        assert.equal(revoked.status, 200, await revoked.clone().text());
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
          cookie: accounts.other.cookie, body: { projectId: data.p1, promptText: 'after revoke' },
        }), 'prompt create after revoke');
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt2}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p2 },
        }), 'send-now after revoke');
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p1 }, 'authz/not-found', 404);
        await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie), 'project read after revoke');
        assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ? AND prompt_text = 'after revoke'").get(data.p1).n, 0);

        // ---- recreate with execute + expiry: works, then expiry denies next request ----
        const expiresAt = new Date(Date.now() + 60_000).toISOString();
        share = await createShare(runtime, accounts.owner.cookie, {
          accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
          actions: ['read', 'write', 'execute'], expiresAt,
        });
        assert.equal(share.status, 201, await share.clone().text());
        const expiring = (await share.json()).share;
        assert.equal(expiring.expiresAt, expiresAt);
        const beforeExpiry = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
          cookie: accounts.other.cookie, body: { projectId: data.p1, promptText: 'before expiry' },
        });
        assert.equal(beforeExpiry.status, 201, await beforeExpiry.clone().text());
        assert.equal(runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }).allowed, true);

        clockOffset = 65_000; // past expiresAt; well inside the 30m session idle TTL
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
          cookie: accounts.other.cookie, body: { projectId: data.p1, promptText: 'after expiry' },
        }), 'prompt create after expiry');
        await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', `/api/v1/prompts/${data.prompt2}/send-now`, {
          cookie: accounts.other.cookie, body: { projectId: data.p2 },
        }), 'send-now after expiry');
        expectTargetDenied({ workspaceId: data.w1, projectId: data.p1 }, 'authz/not-found', 404);
        await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie), 'project read after expiry');
        assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ? AND prompt_text = 'after expiry'").get(data.p1).n, 0);
        // The expired row is not silently revoked; it is query-time inactive.
        const inactive = runtime.db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(expiring.id);
        assert.equal(inactive.revoked_at, null);
      } finally {
        control.releaseAll();
        try { await runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* test cleanup */ }
      }
    }, {
      autoStartScheduler: false,
      authNow: () => Date.now() + clockOffset,
      scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10, worker: control.worker },
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Cross-tenant C, `share` action is not write/execute, and body actor fields
//    cannot escalate. A `share` grant may manage shares on that resource only.
// ---------------------------------------------------------------------------

test('V6.4 A06 shared write: cross-tenant account is denied 403/404, a share action alone grants no write/execute, and body actor fields cannot elevate', async () => {
  const provider = await startIdp();
  try {
    await withShareRuntime(provider, async (runtime) => {
      const accounts = await prepareTwoAccounts(runtime);
      const data = seedOwnerResources(runtime);
      const third = createThirdTenantAccount(runtime);
      await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId });
      const thirdSession = await signIn(runtime.app, { params: { test_user: '2' } });
      const thirdMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', thirdSession.cookie)).json();
      assert.equal(thirdMe.principal.tenantId, third.tenantId);
      assert.notEqual(thirdMe.principal.accountId, accounts.secondAccountId);

      // Owner grants B read+write+execute on w1 (C gets nothing).
      const shareRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write', 'execute'],
      });
      assert.equal(shareRes.status, 201, await shareRes.clone().text());
      let share = (await shareRes.json()).share;

      // ---- cross-tenant C: denied like a missing row (no existence oracle) ----
      const cContext = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, thirdSession.cookie);
      const cBody = await assertAuthzDenied(cContext, 'C reads owner project');
      assert.equal(cBody.code, 'authz/not-found');
      assert.equal(cContext.status, 404);
      for (const [method, path, body] of [
        ['GET', `/api/v1/workspaces/${data.w1}`, undefined],
        ['GET', `/api/v1/prompts/${data.prompt1}`, undefined],
        ['GET', `/api/v1/conversations/${data.c1}/messages?projectId=${data.p1}`, undefined],
        ['POST', '/api/v1/prompts', { projectId: data.p1, promptText: 'C cross-tenant prompt' }],
        ['POST', '/api/v1/conversations', { projectId: data.p1, title: 'C cross-tenant chat' }],
        ['POST', '/api/v1/goals', { projectId: data.p1, title: 'C cross-tenant goal', objective: 'no' }],
        ['POST', `/api/v1/prompts/${data.prompt1}/send-now`, { projectId: data.p1 }],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, method, path, { cookie: thirdSession.cookie, body }), `C ${method} ${path}`);
      }
      const cCtx = runtime.principalAuthz.resolveSession(thirdSession.token);
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(cCtx, { workspaceId: data.w1, projectId: data.p1 }),
        (error) => error?.code === 'authz/not-found' && error?.status === 404);
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE prompt_text = 'C cross-tenant prompt'").get().n, 0);

      // Share targeting a different-tenant account is refused; nothing is written.
      const crossTenantShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: thirdMe.principal.accountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read'],
      });
      assert.equal(crossTenantShare.status, 403, await crossTenantShare.clone().text());
      assert.equal(crossTenantShare.headers.get('cache-control'), 'no-store');
      const crossTenantBody = await crossTenantShare.json();
      assert.equal(crossTenantBody.code, 'shares/cross-tenant');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, 1);

      // B (no share action) cannot create/elevate shares with spoofed actor fields.
      const selfElevate = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write', 'execute', 'share'],
        actorAccountId: accounts.ownerAccountId, createdBy: accounts.ownerAccountId, actorId: accounts.ownerUserId,
      });
      assert.equal(selfElevate.status, 403, await selfElevate.clone().text());
      assert.equal((await selfElevate.json()).code, 'shares/forbidden');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, 1, 'B did not create a share row');

      // ---- recreate with `share` only (plus read): share ≠ write / execute ----
      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'share'],
      });
      const shareOnlyList = await getWithCookie(runtime.app,
        `/api/v1/shares?resourceType=workspace&resourceId=${encodeURIComponent(data.w1)}`, accounts.other.cookie);
      assert.equal(shareOnlyList.status, 200, await shareOnlyList.clone().text());
      assert.ok((await shareOnlyList.json()).shares.some((row) => row.id === share.id));

      // ... but `share` alone does not imply write or execute.
      for (const [method, path, body] of [
        ['POST', '/api/v1/prompts', { projectId: data.p1, promptText: 'share-only write attempt' }],
        ['POST', '/api/v1/conversations', { projectId: data.p1, title: 'share-only chat' }],
        ['POST', '/api/v1/goals', { projectId: data.p1, title: 'share-only goal', objective: 'no' }],
        ['POST', `/api/v1/prompts/${data.prompt1}/send-now`, { projectId: data.p1 }],
      ]) {
        await assertAuthzDenied(await requestWithCookie(runtime.app, method, path, { cookie: accounts.other.cookie, body }), `share-only ${method} ${path}`);
      }
      const shareOnlyCtx = runtime.principalAuthz.resolveSession(accounts.other.token);
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(shareOnlyCtx, { workspaceId: data.w1, projectId: data.p1 }),
        (error) => error?.code === 'authz/not-found');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE prompt_text = 'share-only write attempt'").get().n, 0);

      // Sharing authority is scoped to the granted resource: an unrelated owner
      // workspace stays forbidden, and a spoofed actor cannot create there.
      const unrelatedShare = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w2,
        actions: ['read'], actorAccountId: accounts.ownerAccountId,
      });
      assert.equal(unrelatedShare.status, 403, await unrelatedShare.clone().text());
      assert.equal((await unrelatedShare.json()).code, 'shares/forbidden');

      // `share` alone cannot escalate: a delegate may only grant actions it
      // itself holds on that resource. B holds read+share (not write/execute),
      // so a create naming write/execute is refused and writes no share row.
      const shareRowsBeforeEscalation = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n;
      for (const actions of [['write'], ['execute'], ['read', 'write']]) {
        const escalation = await createShare(runtime, accounts.other.cookie, {
          accountId: accounts.ownerAccountId, resourceType: 'project', resourceId: data.p1, actions,
        });
        assert.equal(escalation.status, 403, `${JSON.stringify(actions)} → ${escalation.status}`);
        assert.equal((await escalation.json()).code, 'shares/forbidden');
      }
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, shareRowsBeforeEscalation,
        'no share row exceeding the delegate\'s own actions was created');

      // The share authority can manage a share inside the granted subtree, and
      // the created row records the SESSION account as actor, not body input.
      const redelegated = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.ownerAccountId, resourceType: 'project', resourceId: data.p1, actions: ['read'],
        actorAccountId: accounts.ownerAccountId, createdBy: accounts.ownerAccountId,
      });
      assert.equal(redelegated.status, 201, await redelegated.clone().text());
      assert.equal((await redelegated.json()).share.createdBy, accounts.secondAccountId);

      // ---- body actor/role fields on a share-only principal cannot elevate ----
      const forgedPrompt = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, promptText: 'forged actor share-only prompt',
          actorAccountId: accounts.ownerAccountId, actorId: accounts.ownerUserId,
          ownerUserId: accounts.ownerUserId, createdBy: accounts.ownerAccountId,
          roles: ['org_owner'], platformRole: 'owner', isOwner: true,
        },
        headers: {
          'x-shall-user-id': accounts.ownerUserId,
          'x-shall-account-id': accounts.ownerAccountId,
          'x-shall-role': 'org_owner',
        },
      });
      assert.equal(forgedPrompt.status, 400, 'self-asserted identity headers are rejected globally');
      assert.equal((await forgedPrompt.json()).code, 'principal/self-asserted-identity');
      const forgedAfterHeaders = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, promptText: 'forged actor fields prompt',
          actorAccountId: accounts.ownerAccountId, actorId: accounts.ownerUserId,
          ownerUserId: accounts.ownerUserId, createdBy: accounts.ownerAccountId,
          roles: ['org_owner'], platformRole: 'owner', isOwner: true,
        },
      });
      await assertAuthzDenied(forgedAfterHeaders, 'share-only prompt create with forged body actor fields');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE prompt_text = 'forged actor fields prompt'").get().n, 0);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 5. Legacy unconfigured runtime is unaffected: no session/cookie is required,
//    the bootstrap-owner routes behave as before, and the share CRUD still uses
//    the built-in owner check.
// ---------------------------------------------------------------------------

test('V6.4 A06 shared write: legacy unconfigured runtime still writes/createApp routes without a session and keeps the built-in share owner check', async () => {
  await withAuthEnv({}, async () => {
    const temp = tempShareDatabase();
    const runtime = createApp({ dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false });
    try {
      assertShareSchema(runtime);
      const w1 = runtime.bootstrap.workspaceId;
      const projects = await requestWithCookie(runtime.app, 'GET', '/api/v1/projects');
      assert.equal(projects.status, 200, await projects.clone().text());
      const created = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
        body: { name: 'W98 legacy project', workspaceId: w1 },
      });
      assert.equal(created.status, 201, await created.clone().text());
      const projectId = (await created.json()).project.id;

      const prompt = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        body: { projectId, promptText: 'legacy prompt' },
      });
      assert.equal(prompt.status, 201, await prompt.clone().text());
      const promptId = (await prompt.json()).id;
      const conv = await requestWithCookie(runtime.app, 'POST', '/api/v1/conversations', {
        body: { projectId, title: 'legacy conversation' },
      });
      assert.equal(conv.status, 201, await conv.clone().text());
      const goal = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
        body: { projectId, title: 'legacy goal', objective: 'legacy objective' },
      });
      assert.equal(goal.status, 201, await goal.clone().text());

      // Legacy no-cookie share create/list/revoke still uses the built-in owner check.
      const secondUserId = 'u_w98_legacy_second';
      const tenantId = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id).tenant_id;
      runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(secondUserId, tenantId, 'w98-legacy-second@example.invalid', 'W98 Legacy Second', 'engineer', 'active');
      const secondAccount = runtime.accountMigration.ensureAccountForUser(secondUserId);
      const shareRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/shares', {
        body: { accountId: secondAccount.id, resourceType: 'workspace', resourceId: w1, actions: ['read', 'write'] },
      });
      assert.equal(shareRes.status, 201, await shareRes.clone().text());
      const share = (await shareRes.json()).share;
      const listRes = await getWithCookie(runtime.app, `/api/v1/shares?resourceType=workspace&resourceId=${w1}`);
      assert.equal(listRes.status, 200);
      assert.ok((await listRes.json()).shares.some((row) => row.id === share.id));
      const revoke = await requestWithCookie(runtime.app, 'POST', `/api/v1/shares/${share.id}/revoke`, { body: {} });
      assert.equal(revoke.status, 200, await revoke.clone().text());
      assert.equal((await revoke.json()).share.active, false);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0, 'legacy share flow never mints a session');
      assert.ok(runtime.db.prepare('SELECT 1 AS ok FROM prompt_runs WHERE id = ?').get(promptId));
    } finally {
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
});

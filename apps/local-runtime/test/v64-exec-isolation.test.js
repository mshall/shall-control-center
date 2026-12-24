// V6.4 A09 — per-execution isolation for a shared account.
//
// Real auth-gated createApp + temp SQLite (migrations through 0064) + loopback
// test IdP sessions for A (instance owner), B (second org owner, same tenant,
// own organization, no membership in A's org) and C (different tenant).
// No live Google login, no production data, no real provider/model/network:
// the executionRunner is a deterministic stub.
//
// Covers: shared-account execute is attributed to the authenticated principal
// B (execution context + persisted row), child prompts/goals are owned by B,
// execute/autonomous prompt creation requires the explicit execute action,
// revoked/expired grants fail closed at dispatch AND at scheduler claim time
// (safe blocked state, no owner fallback), body cannot escalate permission
// profile / execution policy / category budget, and legacy auth-unconfigured
// owner behaviour is unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w116test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w116-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43116/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-11601', email: 'w116-owner@example.invalid', email_verified: true,
  name: 'W116 Owner', picture: 'https://example.invalid/w116-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-11602', email: 'w116-second@example.invalid', email_verified: true,
  name: 'W116 Second', picture: 'https://example.invalid/w116-second.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-third-11603', email: 'w116-third@example.invalid', email_verified: true,
  name: 'W116 Third', picture: 'https://example.invalid/w116-third.png',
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

function tempDatabase() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-exec-isolation-'));
  return {
    dir,
    dbPath: join(dir, 'exec-isolation.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function assertShareSchema(runtime) {
  const migrations = runtime.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
  assert.equal(migrations.at(-1), '0071_v8_marketplace_favorites_collections', '0067 must be the applied head migration');
  assert.ok(migrations.includes('0062_v64_accounts_identity'), 'account/session migrations must be applied');
}

async function withAuthRuntime(provider, run, extraOptions = {}) {
  return withAuthEnv({ SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET, SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      ...extraOptions,
    });
    try {
      assertShareSchema(runtime);
      await run(runtime, temp.dir);
    } finally {
      try { await runtime.scheduler.stop(); } catch { /* never started */ }
      try { runtime.db.close(); } finally { temp.cleanup(); }
    }
  });
}

async function withLegacyRuntime(run, extraOptions = {}) {
  return withAuthEnv({}, async () => {
    const temp = tempDatabase();
    const runtime = createApp({
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      ...extraOptions,
    });
    try {
      assertShareSchema(runtime);
      await run(runtime, temp.dir);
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
      verifiedAt: new Date().toISOString(), method: 'w116-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w116-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w116-test-verified-identity' },
  });
}

// A second org owner in the SAME tenant but its OWN organization: it has no
// membership in the owner's organization, so any shared access must come from
// an explicit share, not from an org role.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w116_second';
  const userId = 'u_w116_second_owner';
  const workspaceId = 'w_w116_second';
  const projectId = 'p_w116_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W116 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W116 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W116 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W116 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// A third owner account in a DIFFERENT tenant: cross-tenant guesses must be
// indistinguishable from missing rows.
function createThirdTenantAccount(runtime) {
  const tenantId = 't_w116_third_tenant';
  const orgId = 'o_w116_third';
  const userId = 'u_w116_third_owner';
  const workspaceId = 'w_w116_third';
  const projectId = 'p_w116_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w116-third', 'W116 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W116 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W116 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W116 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W116 Third Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function prepareAccounts(runtime) {
  await linkIdentity(runtime, { subject: OWNER_USER.sub });
  const second = createSecondAccount(runtime);
  await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
  const third = createThirdTenantAccount(runtime);
  await linkIdentity(runtime, { subject: THIRD_USER.sub, ownerUserId: third.userId });
  const owner = await signIn(runtime.app);
  const other = await signIn(runtime.app, { params: { test_user: '1' } });
  const otherThird = await signIn(runtime.app, { params: { test_user: '2' } });
  const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
  const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', other.cookie)).json();
  const thirdMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', otherThird.cookie)).json();
  assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);
  assert.notEqual(ownerMe.principal.accountId, thirdMe.principal.accountId);
  assert.equal(otherMe.principal.tenantId, ownerMe.principal.tenantId);
  assert.equal(thirdMe.principal.tenantId, third.tenantId);
  return {
    second, third, owner, other, thirdSession: otherThird,
    ownerAccountId: ownerMe.principal.accountId,
    ownerUserId: ownerMe.principal.userId,
    secondAccountId: otherMe.principal.accountId,
    secondUserId: otherMe.principal.userId,
    thirdAccountId: thirdMe.principal.accountId,
    thirdUserId: thirdMe.principal.userId,
    tenantId: ownerMe.principal.tenantId,
  };
}

function makeTempGitRepo(baseDir, label, content = '# w116 fixture\n') {
  const dir = join(baseDir, label);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shall.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Shall Test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), content);
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'initial'], { cwd: dir });
  return realpathSync(dir);
}

// Owner resources: workspace w1 has p1/p2; unshared workspace w2 has p3. Each
// project carries one work item. p1 owns the authorized repo fixture, p2 owns a
// SECOND repository (must never be usable from a p1 context).
function seedIsolationResources(runtime, baseDir) {
  const db = runtime.db;
  const w1 = runtime.bootstrap.workspaceId;
  const orgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(w1).org_id;
  const w2 = 'w_w116_unshared';
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(w2, orgId, 'W116 Unshared Workspace');
  const projects = [
    ['p_w116_one', w1, 'W116 One'], ['p_w116_two', w1, 'W116 Two'], ['p_w116_other', w2, 'W116 Other'],
  ];
  for (const [id, workspaceId, name] of projects) {
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(id, workspaceId, name, 'greenfield', 'active');
  }
  const items = [
    ['wi_w116_one', 'p_w116_one', 'W116 one work item'],
    ['wi_w116_two', 'p_w116_two', 'W116 two work item'],
    ['wi_w116_other', 'p_w116_other', 'W116 other work item'],
  ];
  for (const [id, projectId, title] of items) {
    db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, projectId, 'task', title, 'W116 shared execute fixture', '[]', 'medium', 'backlog', 'internal');
  }
  const repoDir = makeTempGitRepo(baseDir, 'shared-repo');
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
    VALUES (?,?,?,?,?,?,?)`).run('repo_w116_one', 'p_w116_one', 'local', 'w116 fixture', 'local://w116', 'main', repoDir);
  const repo2Dir = makeTempGitRepo(baseDir, 'other-repo');
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
    VALUES (?,?,?,?,?,?,?)`).run('repo_w116_two', 'p_w116_two', 'local', 'w116 other project fixture', 'local://w116-two', 'main', repo2Dir);
  // The catalog row exists on a fresh DB; make codex authenticated+unattended
  // eligible so dispatch reaches the injected runner (no real provider call).
  db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
  return {
    w1, w2, orgId, p1: 'p_w116_one', p2: 'p_w116_two', p3: 'p_w116_other',
    wi1: 'wi_w116_one', wi2: 'wi_w116_two', wi3: 'wi_w116_other',
    repoDir, repo2Dir, repo2Id: 'repo_w116_two',
  };
}

// Deterministic provider runner: records the authorized cwd/context and never
// spawns a provider CLI, model or network call.
function makeExecutionProbe() {
  const calls = [];
  return {
    calls,
    runner: async ({ provider, prompt, cwd, context }) => {
      calls.push({ provider, prompt, cwd, context });
      return { output: 'w116 synthetic shared provider output', exitCode: 0, durationMs: 7 };
    },
  };
}

function executionCounts(db) {
  return {
    contexts: db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n,
    checkpoints: db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n,
    audits: db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'execution.dispatched'").get().n,
  };
}

function assertNoExecution(db, probe, baseline, label) {
  assert.deepEqual(executionCounts(db), baseline, `${label}: no execution rows may be written`);
  assert.equal(probe.calls.length, baseline.contexts, `${label}: provider runner must not be called`);
}

async function createShare(runtime, cookie, body) {
  return requestWithCookie(runtime.app, 'POST', '/api/v1/shares', { cookie, body });
}

// No in-place edit exists: change actions/expiry by revoke + create (fresh row).
async function replaceShare(runtime, ownerCookie, oldShare, { accountId, resourceType, resourceId, actions, expiresAt }) {
  const revoked = await requestWithCookie(runtime.app, 'POST',
    `/api/v1/shares/${encodeURIComponent(oldShare.id)}/revoke`, { cookie: ownerCookie, body: { reason: 'w116 replace for action change' } });
  assert.equal(revoked.status, 200, await revoked.clone().text());
  const created = await createShare(runtime, ownerCookie, {
    accountId, resourceType, resourceId, actions,
    ...(expiresAt ? { expiresAt } : {}),
  });
  assert.equal(created.status, 201, await created.clone().text());
  return (await created.json()).share;
}

async function assertAuthzDenied(res, label) {
  const body = await res.json().catch(() => ({}));
  assert.ok([403, 404].includes(res.status), `${label}: expected 403/404, got ${res.status} ${JSON.stringify(body)}`);
  assert.match(String(body.code ?? ''), /^authz\//, `${label}: expected an authz code, got ${JSON.stringify(body)}`);
  return body;
}

function spoofedActorBody(accounts, projectId) {
  return {
    projectId,
    actorId: accounts.ownerUserId, actorAccountId: accounts.ownerAccountId,
    ownerId: accounts.ownerUserId, ownerUserId: accounts.ownerUserId,
    initiatingUserId: accounts.ownerUserId, userId: accounts.ownerUserId, accountId: accounts.ownerAccountId,
    role: 'org_owner', roles: ['org_owner'], platformRole: 'owner', isOwner: true,
    createdBy: accounts.ownerAccountId,
  };
}

// The scheduler got an explicit tick() (autoStartScheduler is false). Its
// poll timer is deliberately long in these fixtures, so keep ticking while a
// prior prompt in the same project still holds the per-project lane.
async function tickUntilPromptSettled(runtime, id, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    runtime.scheduler.started = true;
    runtime.scheduler.tick();
    const row = runtime.db.prepare('SELECT status, error, work_item_id, steps_json FROM prompt_runs WHERE id = ?').get(id);
    if (row && !['queued', 'running'].includes(row.status)) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`prompt ${id} did not settle within ${timeoutMs}ms: ${JSON.stringify(runtime.db.prepare('SELECT id,status,error,lease_owner FROM prompt_runs ORDER BY rowid').all())}`);
}

// ---------------------------------------------------------------------------
// 1. Direct execution dispatch: explicit execute share attributes the context
//    and persisted row to B, rejects read/write-only + cross-tenant/unshared,
//    rejects body escalation and paid-category owner-budget inheritance, and
//    fails closed on revoked/expired grants. Legacy owner attribution stays A.
// ---------------------------------------------------------------------------
test('V6.4 A09 execution isolation: shared execute is attributed to B, needs explicit execute, rejects body/policy/budget escalation and revoked/expired grants; owner attribution unchanged', async () => {
  const provider = await startIdp();
  const probe = makeExecutionProbe();
  let clockOffset = 0;
  try {
    await withAuthRuntime(provider, async (runtime, baseDir) => {
      const accounts = await prepareAccounts(runtime);
      const data = seedIsolationResources(runtime, baseDir);

      // Owner A baseline still works and its context is attributed to A.
      const ownerRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.owner.cookie, body: { projectId: data.p1 },
      });
      assert.equal(ownerRun.status, 200, await ownerRun.clone().text());
      assert.equal(probe.calls.length, 1);
      assert.equal(probe.calls[0].context.initiatingUserId, accounts.ownerUserId,
        'authenticated instance owner execution keeps owner attribution (unchanged)');
      assert.equal(runtime.db.prepare('SELECT initiating_user_id FROM execution_contexts ORDER BY rowid DESC LIMIT 1').get().initiating_user_id,
        accounts.ownerUserId);
      assert.deepEqual(executionCounts(runtime.db), { contexts: 1, checkpoints: 1, audits: 1 });

      // No share at all: 404 (no oracle), no dispatch.
      const noShare = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      await assertAuthzDenied(noShare, 'B execute without a share');
      assert.equal(noShare.status, 404);
      assertNoExecution(runtime.db, probe, { contexts: 1, checkpoints: 1, audits: 1 }, 'no-share');

      // Read-only then read+write shares: the work item is visible, but execute
      // is refused 403 (write never implies execute).
      let share = (await (await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read'],
      })).json()).share;
      const readable = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(readable.status, 200, await readable.clone().text());
      const readOnlyRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      assert.equal(readOnlyRun.status, 403, await readOnlyRun.clone().text());
      assert.equal((await readOnlyRun.json()).code, 'authz/forbidden');
      assertNoExecution(runtime.db, probe, { contexts: 1, checkpoints: 1, audits: 1 }, 'read-only execute');

      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'write'],
      });
      const writeOnlyRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      assert.equal(writeOnlyRun.status, 403, await writeOnlyRun.clone().text());
      assert.equal((await writeOnlyRun.json()).code, 'authz/forbidden');
      assertNoExecution(runtime.db, probe, { contexts: 1, checkpoints: 1, audits: 1 }, 'write-only execute');

      // Explicit execute share (read+write+execute): B dispatches; the record is
      // attributed to B, never A and never any body identity field.
      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'write', 'execute'],
      });
      const allowed = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie,
        body: {
          ...spoofedActorBody(accounts, data.p1),
          initiatingUserId: accounts.ownerUserId, actorId: accounts.ownerAccountId,
          provider: 'codex', category: 'B',
        },
      });
      assert.equal(allowed.status, 200, await allowed.clone().text());
      const allowedBody = await allowed.json();
      assert.equal(allowedBody.status, 'completed');
      assert.equal(allowedBody.verified, false);
      assert.equal(probe.calls.length, 2, 'the stub runner was called for the owner baseline and the allowed shared execute');
      const call = probe.calls[1];
      assert.equal(call.cwd, data.repoDir);
      assert.equal(call.context.projectId, data.p1);
      assert.equal(call.context.workspaceId, data.w1);
      assert.equal(call.context.organizationId, data.orgId);
      assert.equal(call.context.initiatingUserId, accounts.secondUserId,
        'the shared execution context is attributed to the authenticated principal B');
      assert.notEqual(call.context.initiatingUserId, accounts.ownerUserId);
      const contextRow = runtime.db.prepare('SELECT * FROM execution_contexts ORDER BY rowid DESC LIMIT 1').get();
      assert.equal(contextRow.initiating_user_id, accounts.secondUserId,
        'persisted execution_contexts.initiating_user_id is B, not instance owner A');
      assert.equal(contextRow.project_id, data.p1);
      assert.equal(contextRow.workspace_id, data.w1);
      assert.equal(contextRow.work_item_id, data.wi1);
      assert.equal(contextRow.tenant_id, accounts.tenantId);
      const afterAllowed = executionCounts(runtime.db);
      assert.deepEqual(afterAllowed, { contexts: 2, checkpoints: 2, audits: 2 });

      // Body cannot escalate the permission profile / execution policy / paid
      // category (owner budget authorization is not inherited).
      const escalations = [
        [{ projectId: data.p1, permissionProfile: 'owner-authorized' }, 403, 'execution/permission-escalation'],
        [{ projectId: data.p1, executionPolicy: { selfModification: true } }, 403, 'execution/policy-escalation'],
        [{ projectId: data.p1, executionPolicy: { network: 'allow-explicit' } }, 403, 'execution/policy-escalation'],
        [{ projectId: data.p1, executionPolicy: { allowFallback: true } }, 403, 'execution/policy-escalation'],
        [{ projectId: data.p1, category: 'C' }, 403, 'execution/budget-not-inherited'],
      ];
      for (const [body, status, code] of escalations) {
        const res = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
          cookie: accounts.other.cookie, body,
        });
        assert.equal(res.status, status, `${JSON.stringify(body)} → ${res.status}: ${await res.clone().text()}`);
        assert.equal((await res.json()).code, code);
      }
      // A repository from another project cannot be borrowed into B's context.
      const otherRepo = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1, repositoryId: data.repo2Id },
      });
      assert.equal(otherRepo.status, 400, await otherRepo.clone().text());
      assert.equal((await otherRepo.json()).code, 'context/repository-outside-project');
      assert.deepEqual(executionCounts(runtime.db), afterAllowed, 'refused escalations created no execution rows');
      assert.equal(probe.calls.length, 2, 'refused escalations never reached the runner');

      // Spend policy is honoured for the shared principal too: disabling the
      // free/subscription category B blocks before any runner call.
      runtime.policy.getPolicy('tenant', 'personal');
      const originalCategories = runtime.db.prepare("SELECT categories_enabled_json FROM spending_policies WHERE scope='tenant' AND scope_id='personal'").get().categories_enabled_json;
      runtime.db.prepare("UPDATE spending_policies SET categories_enabled_json = ? WHERE scope='tenant' AND scope_id='personal'").run('["A"]');
      const policyBlocked = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      assert.equal(policyBlocked.status, 403, await policyBlocked.clone().text());
      const policyBody = await policyBlocked.json();
      assert.equal(policyBody.status, 'blocked');
      assert.match(policyBody.reason, /disabled by policy/);
      assert.deepEqual(executionCounts(runtime.db), afterAllowed);
      assert.equal(probe.calls.length, 2);
      runtime.db.prepare("UPDATE spending_policies SET categories_enabled_json = ? WHERE scope='tenant' AND scope_id='personal'").run(originalCategories);

      // Cross-tenant C and unshared target stay 404; a target-mismatch is 409.
      const crossTenant = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.thirdSession.cookie, body: { projectId: data.p1 },
      });
      await assertAuthzDenied(crossTenant, 'cross-tenant execute');
      assert.equal(crossTenant.status, 404);
      const unshared = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi3}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      await assertAuthzDenied(unshared, 'unshared work item execute');
      assert.equal(unshared.status, 404);
      const mismatch = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p2 },
      });
      assert.equal(mismatch.status, 409, await mismatch.clone().text());
      assert.equal((await mismatch.json()).code, 'authz/execution-target-mismatch');
      assert.deepEqual(executionCounts(runtime.db), afterAllowed, 'denied targets created no rows');
      assert.equal(probe.calls.length, 2);

      // Revoke: the very next execute is denied (404) and dispatches nothing.
      const revoked = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, {
          cookie: accounts.owner.cookie, body: { reason: 'w116 revoke before next execute' },
        });
      assert.equal(revoked.status, 200, await revoked.clone().text());
      const afterRevoke = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      await assertAuthzDenied(afterRevoke, 'execute after revoke');
      assert.equal(afterRevoke.status, 404);
      assert.deepEqual(executionCounts(runtime.db), afterAllowed);
      assert.equal(probe.calls.length, 2);

      // Expiry (query-time, no sweeper): allowed before expiry, 404 after it.
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const expiringRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'execute'], expiresAt,
      });
      assert.equal(expiringRes.status, 201, await expiringRes.clone().text());
      const expiring = (await expiringRes.json()).share;
      const beforeExpiry = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      assert.equal(beforeExpiry.status, 200, await beforeExpiry.clone().text());
      assert.equal(runtime.db.prepare('SELECT initiating_user_id FROM execution_contexts ORDER BY rowid DESC LIMIT 1').get().initiating_user_id,
        accounts.secondUserId);
      const afterExpiryCounts = executionCounts(runtime.db);
      assert.deepEqual(afterExpiryCounts, { contexts: 3, checkpoints: 3, audits: 3 });
      clockOffset = 65_000; // past expiresAt; well inside the 30m session idle TTL
      const afterExpiry = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      await assertAuthzDenied(afterExpiry, 'execute after expiry');
      assert.equal(afterExpiry.status, 404);
      assert.deepEqual(executionCounts(runtime.db), afterExpiryCounts);
      assert.equal(probe.calls.length, 3);
      assert.equal(runtime.db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(expiring.id).revoked_at, null,
        'expiry is query-time; the historical row is not rewritten');
    }, { executionRunner: probe.runner, authNow: () => Date.now() + clockOffset });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Child records + scheduler: B-created prompt/goal are attributed to B;
//    execute-mode prompt needs the explicit execute action; after the grant is
//    revoked/expired the claimed run blocks safely before any work item,
//    checkpoint or provider call (no owner fallback).
// ---------------------------------------------------------------------------
test('V6.4 A09 child attribution + safe blocked state: B owns its shared prompts/goals, execute mode needs explicit execute, revoked/expired share blocks the claimed run before side effects', async () => {
  const provider = await startIdp();
  const probe = makeExecutionProbe();
  let clockOffset = 0;
  try {
    await withAuthRuntime(provider, async (runtime, baseDir) => {
      const accounts = await prepareAccounts(runtime);
      const data = seedIsolationResources(runtime, baseDir);
      let share = (await (await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'write'],
      })).json()).share;

      // B-created prompt (conversational): context initiator is B, not owner A.
      const promptRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, promptText: 'w116 B-authored prompt',
          actorId: accounts.ownerUserId, ownerUserId: accounts.ownerUserId,
          actorAccountId: accounts.ownerAccountId, initiatingUserId: accounts.ownerUserId,
          createdBy: accounts.ownerAccountId, roles: ['org_owner'], isOwner: true,
        },
      });
      assert.equal(promptRes.status, 201, await promptRes.clone().text());
      const promptCreated = await promptRes.json();
      const promptRow = runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptCreated.id);
      const promptContext = JSON.parse(promptRow.context_json);
      assert.equal(promptContext.initiatingUserId, accounts.secondUserId,
        'B-created prompt context is attributed to the authenticated principal B');
      assert.notEqual(promptContext.initiatingUserId, accounts.ownerUserId);
      assert.equal(promptContext.projectId, data.p1);
      assert.equal(promptContext.workspaceId, data.w1);
      const promptCtxRow = runtime.db.prepare('SELECT * FROM execution_contexts WHERE prompt_run_id = ?').get(promptCreated.id);
      assert.equal(promptCtxRow.initiating_user_id, accounts.secondUserId);
      assert.equal(promptCtxRow.project_id, data.p1);

      // The prompt body cannot escalate the execution policy either.
      const promptEscalation = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: { projectId: data.p1, promptText: 'w116 B policy escalation prompt', executionPolicy: { selfModification: true } },
      });
      assert.equal(promptEscalation.status, 403, await promptEscalation.clone().text());
      assert.equal((await promptEscalation.json()).code, 'execution/policy-escalation');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE prompt_text = 'w116 B policy escalation prompt'").get().n, 0);

      // The owner's Full Admin Access grant cannot be used by B via the body.
      const ownerGrant = runtime.permissions.createGrant({
        userId: accounts.ownerUserId, projectId: data.p1, mode: 'full_admin', ttlSeconds: 600,
      });
      const badGrantRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, promptText: 'B tries the owner full-admin grant', mode: 'execute',
          permissionMode: 'full_admin', permissionGrantId: ownerGrant.id,
        },
      });
      assert.equal(badGrantRes.status, 400, await badGrantRes.clone().text());
      assert.equal((await badGrantRes.json()).code, 'permission/grant-invalid');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE prompt_text = 'B tries the owner full-admin grant'").get().n, 0);

      // Write share alone cannot create an execute-mode prompt (403/404 authz).
      const writeOnlyExec = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: { projectId: data.p1, promptText: 'w116 write-only execute attempt', mode: 'execute' },
      });
      await assertAuthzDenied(writeOnlyExec, 'write-only execute-mode prompt create');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM prompt_runs WHERE prompt_text = 'w116 write-only execute attempt'").get().n, 0,
        'denied execute-mode prompt created no row');

      // B-created goal is owned by B (owner_user_id + created_by + created event).
      const goalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1, title: 'w116 B goal', objective: 'goal owned by the authenticated shared principal',
          actorId: accounts.ownerUserId, ownerUserId: accounts.ownerUserId, createdBy: accounts.ownerUserId,
        },
      });
      assert.equal(goalRes.status, 201, await goalRes.clone().text());
      const goal = (await goalRes.json()).goal;
      assert.equal(goal.ownerUserId, accounts.secondUserId, 'goal ownership is the authenticated principal B');
      assert.notEqual(goal.ownerUserId, accounts.ownerUserId);
      const goalRow = runtime.db.prepare('SELECT * FROM goals WHERE id = ?').get(goal.id);
      assert.equal(goalRow.owner_user_id, accounts.secondUserId);
      assert.equal(goalRow.created_by, accounts.secondUserId);
      assert.equal(runtime.db.prepare("SELECT actor_user_id FROM goal_events WHERE goal_id = ? AND type = 'created'").get(goal.id).actor_user_id,
        accounts.secondUserId);
      const reviseRes = await requestWithCookie(runtime.app, 'POST', `/api/v1/goals/${goal.id}/revise`, {
        cookie: accounts.other.cookie,
        body: { expectedRevision: 1, changes: { title: 'w116 B goal revised' }, summary: 'w116' },
      });
      assert.equal(reviseRes.status, 200, await reviseRes.clone().text());
      assert.equal((await reviseRes.json()).goal.title, 'w116 B goal revised');
      assert.equal(runtime.db.prepare('SELECT created_by FROM goal_revisions WHERE goal_id = ? ORDER BY version DESC LIMIT 1').get(goal.id).created_by,
        accounts.secondUserId);

      // B is denied goal reads/writes outside the shared workspace (no membership).
      const ownerGoalP3 = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
        cookie: accounts.owner.cookie, body: { projectId: data.p3, title: 'w116 owner private goal', objective: 'private' },
      });
      assert.equal(ownerGoalP3.status, 201, await ownerGoalP3.clone().text());
      const privateGoal = (await ownerGoalP3.json()).goal;
      await assertAuthzDenied(await getWithCookie(runtime.app, `/api/v1/goals/${privateGoal.id}`, accounts.other.cookie), 'unshared goal read');
      await assertAuthzDenied(await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
        cookie: accounts.other.cookie, body: { projectId: data.p3, title: 'w116 B unshared goal', objective: 'no' },
      }), 'unshared goal create');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM goals WHERE title = 'w116 B unshared goal'").get().n, 0);

      // Upgrade to explicit execute: B can now create an execute-mode prompt
      // (attributed to B). Then revoke the share and claim it: the scheduler
      // worker must stop at its execution-principal gate before side effects.
      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'write', 'execute'],
      });
      const executePromptRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: { projectId: data.p1, promptText: 'w116 B shared execute prompt', mode: 'execute' },
      });
      assert.equal(executePromptRes.status, 201, await executePromptRes.clone().text());
      const executePrompt = await executePromptRes.json();
      const executeRow = runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(executePrompt.id);
      const executeContext = JSON.parse(executeRow.context_json);
      assert.equal(executeContext.initiatingUserId, accounts.secondUserId);
      assert.equal(executeContext.mode, 'execute');
      assert.equal(runtime.db.prepare('SELECT initiating_user_id FROM execution_contexts WHERE prompt_run_id = ?').get(executePrompt.id).initiating_user_id,
        accounts.secondUserId);

      const workItemsBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM work_items').get().n;
      const checkpointsBefore = runtime.db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n;

      const revoked = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, {
          cookie: accounts.owner.cookie, body: { reason: 'w116 revoke before scheduled claim' },
        });
      assert.equal(revoked.status, 200, await revoked.clone().text());

      runtime.scheduler.started = true;
      runtime.scheduler.tick();
      const settled = await tickUntilPromptSettled(runtime, executePrompt.id);
      assert.equal(settled.status, 'blocked', `revoked shared principal must block, got ${JSON.stringify(settled)}`);
      assert.match(String(settled.error ?? ''), /initiating principal is no longer authorized/);
      assert.equal(settled.work_item_id, null, 'blocked run created no child work item');
      const blockedSteps = JSON.parse(settled.steps_json || '[]');
      assert.ok(blockedSteps.some((step) => step.label === 'Execution principal' && /authz\/execute-share-required/.test(step.detail ?? '')),
        'the blocked state records the missing execute grant');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM work_items').get().n, workItemsBefore,
        'no work item was created by the blocked shared execution');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n, checkpointsBefore);
      assert.equal(probe.calls.length, 0, 'no provider runner call for the blocked execution');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'execution.dispatched'").get().n, 0);

      // Expiry: recreate with execute + expiry, allow creation, expire before
      // the claim; the claimed run is safely blocked with no fallback to owner.
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      const expiringRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write', 'execute'], expiresAt,
      });
      assert.equal(expiringRes.status, 201, await expiringRes.clone().text());
      const expiringShare = (await expiringRes.json()).share;
      const executePrompt2Res = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
        cookie: accounts.other.cookie,
        body: { projectId: data.p1, promptText: 'w116 B expiring execute prompt', mode: 'execute' },
      });
      assert.equal(executePrompt2Res.status, 201, await executePrompt2Res.clone().text());
      const executePrompt2 = await executePrompt2Res.json();
      clockOffset = 65_000;
      runtime.scheduler.tick();
      const settled2 = await tickUntilPromptSettled(runtime, executePrompt2.id);
      assert.equal(settled2.status, 'blocked', 'expired shared grant blocks the claimed run');
      assert.match(String(settled2.error ?? ''), /initiating principal is no longer authorized/);
      assert.equal(settled2.work_item_id, null);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM work_items').get().n, workItemsBefore);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM checkpoints').get().n, checkpointsBefore);
      assert.equal(probe.calls.length, 0);
      assert.equal(runtime.db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(expiringShare.id).revoked_at, null);
    }, {
      executionRunner: probe.runner,
      codingModelCall: async () => { throw new Error('w116: unexpected local model call'); },
      authNow: () => Date.now() + clockOffset,
      scheduler: { pollMs: 60_000 },
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Legacy auth-unconfigured runtime: owner attribution and owner-only
//    prompt/goal/execute behaviour is unchanged and creates no sessions.
// ---------------------------------------------------------------------------
test('V6.4 A09 legacy unconfigured runtime keeps owner attribution for execute/prompt/goal and creates no sessions', async () => {
  const probe = makeExecutionProbe();
  await withLegacyRuntime(async (runtime, baseDir) => {
    const projectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
      body: { workspaceId: runtime.bootstrap.workspaceId, name: 'W116 Legacy Project' },
    });
    assert.equal(projectRes.status, 201, await projectRes.clone().text());
    const project = (await projectRes.json()).project;
    const initiativeRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/initiatives', {
      body: { projectId: project.id, promptText: 'W116 legacy execute fixture' },
    });
    assert.equal(initiativeRes.status, 201, await initiativeRes.clone().text());
    const item = await initiativeRes.json();
    const repoDir = makeTempGitRepo(baseDir, 'legacy-repo');
    runtime.db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
      VALUES (?,?,?,?,?,?,?)`).run('repo_w116_legacy', project.id, 'local', 'w116 legacy fixture', 'local://w116-legacy', 'main', repoDir);
    runtime.db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();

    const res = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${item.id}`, { body: { projectId: project.id } });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal((await res.json()).status, 'completed');
    assert.equal(probe.calls.length, 1);
    assert.equal(probe.calls[0].context.initiatingUserId, runtime.bootstrap.owner.id);
    const execRow = runtime.db.prepare('SELECT * FROM execution_contexts').get();
    assert.equal(execRow.initiating_user_id, runtime.bootstrap.owner.id);
    assert.equal(execRow.project_id, project.id);

    // Legacy prompt + goal remain owned/attributed by the bootstrap owner.
    const promptRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
      body: { projectId: project.id, promptText: 'W116 legacy prompt', mode: 'ask' },
    });
    assert.equal(promptRes.status, 201, await promptRes.clone().text());
    const prompt = await promptRes.json();
    assert.equal(JSON.parse(runtime.db.prepare('SELECT context_json FROM prompt_runs WHERE id = ?').get(prompt.id).context_json).initiatingUserId,
      runtime.bootstrap.owner.id);
    const goalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
      body: { projectId: project.id, title: 'W116 legacy goal', objective: 'legacy attribution unchanged' },
    });
    assert.equal(goalRes.status, 201, await goalRes.clone().text());
    assert.equal((await goalRes.json()).goal.ownerUserId, runtime.bootstrap.owner.id);
    assert.equal(runtime.db.prepare('SELECT created_by FROM goals WHERE project_id = ?').get(project.id).created_by, runtime.bootstrap.owner.id);

    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0,
      'unauthenticated legacy requests create no session rows');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n, 2,
      'one context for the execute route and one persisted with the legacy prompt');
  }, { executionRunner: probe.runner });
});

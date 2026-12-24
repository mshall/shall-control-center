// V6.4 A07 — shared-account execute authorization for POST /api/v1/execute/:workItemId.
//
// Real auth-gated createApp + temp SQLite migrations through 0064 + loopback
// test IdP sessions for three principals (instance owner A, same-tenant second
// org owner B, different-tenant C). No live Google login, no production data,
// no real provider process: the executionRunner is a deterministic stub.
//
// This route runs ExecutionService directly (not the durable prompt scheduler).
// A shared account may dispatch only with the explicit `execute` share action
// on the work item's workspace AND project, and only for a work item that
// actually belongs to that shared project. Body projectId/actor fields cannot
// choose the target or the principal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w103test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w103-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43103/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-10301', email: 'w103-owner@example.invalid', email_verified: true,
  name: 'W103 Owner', picture: 'https://example.invalid/w103-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-10302', email: 'w103-second@example.invalid', email_verified: true,
  name: 'W103 Second', picture: 'https://example.invalid/w103-second.png',
});
const THIRD_USER = Object.freeze({
  sub: 'google-sub-third-10303', email: 'w103-third@example.invalid', email_verified: true,
  name: 'W103 Third', picture: 'https://example.invalid/w103-third.png',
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-execute-share-'));
  return {
    dir,
    dbPath: join(dir, 'execute-share.sqlite'),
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
      verifiedAt: new Date().toISOString(), method: 'w103-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w103-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w103-test-verified-identity' },
  });
}

// A second org owner in the SAME tenant but its OWN organization: it has no
// membership in the owner's organization, so execute access must come from an
// explicit share, not from an org role.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w103_second';
  const userId = 'u_w103_second_owner';
  const workspaceId = 'w_w103_second';
  const projectId = 'p_w103_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W103 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, SECOND_USER.email, 'W103 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W103 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W103 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

// A third owner account in a DIFFERENT tenant: cross-tenant guesses must be
// indistinguishable from missing rows.
function createThirdTenantAccount(runtime) {
  const tenantId = 't_w103_third_tenant';
  const orgId = 'o_w103_third';
  const userId = 'u_w103_third_owner';
  const workspaceId = 'w_w103_third';
  const projectId = 'p_w103_third';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w103-third', 'W103 Third Tenant');
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W103 Third Tenant Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, THIRD_USER.email, 'W103 Third Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W103 Third Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W103 Third Project', 'greenfield', 'active');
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

function makeTempGitRepo(baseDir, label) {
  const dir = join(baseDir, label);
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'test@shall.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Shall Test'], { cwd: dir });
  writeFileSync(join(dir, 'README.md'), '# w103 fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd: dir });
  execFileSync('git', ['commit', '-qm', 'initial'], { cwd: dir });
  return realpathSync(dir);
}

// Owner resources: workspace w1 has p1/p2; unshared workspace w2 has p3. Each
// project carries one work item. Only p1 has an authorized repository fixture
// (the only project a successful dispatch should ever use).
function seedWorkItems(runtime, baseDir) {
  const db = runtime.db;
  const w1 = runtime.bootstrap.workspaceId;
  const orgId = db.prepare('SELECT org_id FROM workspaces WHERE id = ?').get(w1).org_id;
  const w2 = 'w_w103_unshared';
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(w2, orgId, 'W103 Unshared Workspace');
  const projects = [
    ['p_w103_one', w1, 'W103 One'], ['p_w103_two', w1, 'W103 Two'], ['p_w103_other', w2, 'W103 Other'],
  ];
  for (const [id, workspaceId, name] of projects) {
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
      .run(id, workspaceId, name, 'greenfield', 'active');
  }
  const items = [
    ['wi_w103_one', 'p_w103_one', 'W103 one work item'],
    ['wi_w103_two', 'p_w103_two', 'W103 two work item'],
    ['wi_w103_other', 'p_w103_other', 'W103 other work item'],
  ];
  for (const [id, projectId, title] of items) {
    db.prepare(`INSERT INTO work_items (id, project_id, kind, title, description, acceptance_json, priority, stage, classification)
      VALUES (?,?,?,?,?,?,?,?,?)`).run(id, projectId, 'task', title, 'W103 shared execute fixture', '[]', 'medium', 'backlog', 'internal');
  }
  const repoDir = makeTempGitRepo(baseDir, 'shared-repo');
  db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
    VALUES (?,?,?,?,?,?,?)`).run('repo_w103_one', 'p_w103_one', 'local', 'w103 fixture', 'local://w103', 'main', repoDir);
  // The catalog row exists on a fresh DB; make codex authenticated+unattended
  // eligible so dispatch reaches the injected runner (no real provider call).
  db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
  return {
    w1, w2, orgId, p1: 'p_w103_one', p2: 'p_w103_two', p3: 'p_w103_other',
    wi1: 'wi_w103_one', wi2: 'wi_w103_two', wi3: 'wi_w103_other', repoDir,
  };
}

// Deterministic provider runner: records the real authorized cwd/context and
// never spawns a provider CLI, model or network call.
function makeExecutionProbe() {
  const calls = [];
  return {
    calls,
    runner: async ({ provider, prompt, cwd, context }) => {
      calls.push({ provider, prompt, cwd, context });
      return { output: 'w103 synthetic shared provider output', exitCode: 0, durationMs: 7 };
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
    `/api/v1/shares/${encodeURIComponent(oldShare.id)}/revoke`, { cookie: ownerCookie, body: { reason: 'w103 replace for action change' } });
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

// ---------------------------------------------------------------------------
// 1. Read / read+write / read+share shares grant no execute. Spoofed actor
//    fields and forged identity headers grant nothing. Unshared targets and
//    cross-tenant accounts get 404. No execution rows or provider calls occur.
// ---------------------------------------------------------------------------
test('V6.4 A07 execute share: read/write/share-only shares and spoofed actor bodies cannot dispatch; unshared and cross-tenant targets are 404', async () => {
  const provider = await startIdp();
  const probe = makeExecutionProbe();
  try {
    await withAuthRuntime(provider, async (runtime, baseDir) => {
      const accounts = await prepareAccounts(runtime);
      const data = seedWorkItems(runtime, baseDir);

      // Baseline: the DB instance owner (org_owner) still executes after the
      // w67 auth gate is enabled — the owner path is not lost by this wiring.
      const ownerRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.owner.cookie, body: { projectId: data.p1 },
      });
      assert.equal(ownerRun.status, 200, await ownerRun.clone().text());
      assert.equal((await ownerRun.json()).status, 'completed');
      assert.equal(probe.calls.length, 1);
      let baseline = executionCounts(runtime.db);

      // No share at all: B cannot see or execute the item (404, no oracle).
      const noShare = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      const noShareBody = await assertAuthzDenied(noShare, 'execute without any share');
      assert.equal(noShare.status, 404);
      assert.equal(noShareBody.code, 'authz/not-found');
      assertNoExecution(runtime.db, probe, baseline, 'no-share execute');

      // read-only share: read works, every execute attempt is denied 403.
      let share = (await (await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read'],
      })).json()).share;
      assert.deepEqual(share.actions, ['read']);
      const readable = await getWithCookie(runtime.app, `/api/v1/projects/${data.p1}/context`, accounts.other.cookie);
      assert.equal(readable.status, 200, await readable.clone().text());

      const readOnlyRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      const readOnlyBody = await assertAuthzDenied(readOnlyRun, 'execute with read-only share');
      assert.equal(readOnlyRun.status, 403, 'a visible shared resource without the execute action is a 403, not an existence oracle');
      assert.equal(readOnlyBody.code, 'authz/forbidden');
      assertNoExecution(runtime.db, probe, baseline, 'read-only share execute');

      // sibling project in the shared workspace is also read-only: execute denied.
      const siblingRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi2}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p2 },
      });
      assert.equal(siblingRun.status, 403, await siblingRun.clone().text());
      assert.equal((await siblingRun.json()).code, 'authz/forbidden');

      // Unshared work item: even with a shared projectId in the body, the gate
      // authorizes the work item's OWN project (p3), so the answer is 404.
      const unsharedRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi3}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      const unsharedBody = await assertAuthzDenied(unsharedRun, 'execute on unshared work item with body p1');
      assert.equal(unsharedRun.status, 404);
      assert.equal(unsharedBody.code, 'authz/not-found');

      const missingRun = await requestWithCookie(runtime.app, 'POST', '/api/v1/execute/wi_w103_missing', {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      const missingBody = await assertAuthzDenied(missingRun, 'execute a missing work item');
      assert.equal(missingRun.status, 404);
      assert.equal(missingBody.code, 'authz/not-found');

      // Self-asserted identity headers are rejected by the global w67 fence.
      const forgedHeader = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
        headers: {
          'x-shall-user-id': accounts.ownerUserId,
          'x-shall-account-id': accounts.ownerAccountId,
          'x-shall-role': 'org_owner',
        },
      });
      assert.equal(forgedHeader.status, 400, await forgedHeader.clone().text());
      assert.equal((await forgedHeader.json()).code, 'principal/self-asserted-identity');
      assertNoExecution(runtime.db, probe, baseline, 'read-only spoof/forged attempts');

      // read+write share: execute is still not implied by write.
      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'write'],
      });
      const writeRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      assert.equal(writeRun.status, 403, await writeRun.clone().text());
      assert.equal((await writeRun.json()).code, 'authz/forbidden');
      assertNoExecution(runtime.db, probe, baseline, 'read+write share execute');

      // read+share: sharing authority is not execute, and a delegate cannot
      // mint itself an execute grant it does not hold.
      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['read', 'share'],
      });
      const rowsBeforeEscalation = runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n;
      const escalation = await createShare(runtime, accounts.other.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['execute'],
      });
      assert.equal(escalation.status, 403, await escalation.clone().text());
      assert.equal((await escalation.json()).code, 'shares/forbidden');
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_resource_shares').get().n, rowsBeforeEscalation,
        'a share-only principal cannot create an execute grant');
      const shareRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      assert.equal(shareRun.status, 403, await shareRun.clone().text());
      assert.equal((await shareRun.json()).code, 'authz/forbidden');

      // Cross-tenant C (no share) is denied like a missing row; sharing to a
      // different-tenant account is refused and grants nothing.
      const crossTenantShare = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.thirdAccountId, resourceType: 'workspace', resourceId: data.w1, actions: ['execute'],
      });
      assert.equal(crossTenantShare.status, 403, await crossTenantShare.clone().text());
      assert.equal((await crossTenantShare.json()).code, 'shares/cross-tenant');
      const thirdRun = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.thirdSession.cookie, body: spoofedActorBody(accounts, data.p1),
      });
      const thirdBody = await assertAuthzDenied(thirdRun, 'cross-tenant execute');
      assert.equal(thirdRun.status, 404);
      assert.equal(thirdBody.code, 'authz/not-found');
      const thirdCtx = runtime.principalAuthz.resolveSession(accounts.thirdSession.token);
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(thirdCtx, { workspaceId: data.w1, projectId: data.p1 }),
        (error) => error?.code === 'authz/not-found' && error?.status === 404);

      // Final invariant: across all denied attempts the single owner dispatch
      // is still the only execution ever created, and no share was minted by B.
      assertNoExecution(runtime.db, probe, baseline, 'all denied shared-account attempts');
    }, { executionRunner: probe.runner });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 2. Explicit execute share: B dispatches a real work item through the real
//    route using the real ExecutionService; target mismatches are 409; body
//    actor fields never choose the initiator; revoke and clock expiry deny the
//    very next request.
// ---------------------------------------------------------------------------
test('V6.4 A07 execute share: explicit execute share dispatches the shared work item; mismatches are 409; revoke and expiry deny the very next call', async () => {
  const provider = await startIdp();
  const probe = makeExecutionProbe();
  let clockOffset = 0;
  try {
    await withAuthRuntime(provider, async (runtime, baseDir) => {
      const accounts = await prepareAccounts(runtime);
      const data = seedWorkItems(runtime, baseDir);
      const ctxB = runtime.principalAuthz.resolveSession(accounts.other.token);

      // Signed-out requests are stopped by the w67 session gate.
      const signedOut = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, { body: { projectId: data.p1 } });
      assert.equal(signedOut.status, 401, await signedOut.clone().text());
      assert.equal((await signedOut.json()).code, 'auth/not-signed-in');

      // Before any share: no target authorization.
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }),
        (error) => error?.code === 'authz/not-found' && error?.status === 404);

      const createRes = await createShare(runtime, accounts.owner.cookie, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'write', 'execute'],
      });
      assert.equal(createRes.status, 201, await createRes.clone().text());
      let share = (await createRes.json()).share;
      assert.deepEqual(share.actions, ['read', 'write', 'execute']);

      // PrincipalAuthorizationService: execute target + concrete work item.
      assert.equal(runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }).allowed, true);
      assert.equal(runtime.principalAuthz.authorize(ctxB, { type: 'work_item', id: data.wi1, action: 'execute' }).allowed, true);
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w2, projectId: data.p1 }),
        (error) => error?.code === 'authz/project-workspace-mismatch' && error?.status === 409);
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p3 }),
        (error) => error?.code === 'authz/project-workspace-mismatch' && error?.status === 409);
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w2, projectId: data.p3 }),
        (error) => error?.code === 'authz/not-found' && error?.status === 404);
      assert.throws(() => runtime.principalAuthz.authorize(ctxB, { type: 'work_item', id: data.wi3, action: 'execute' }),
        (error) => error?.code === 'authz/not-found');

      // Body projectId that disagrees with the actual work item's project is a
      // 409 mismatch, before any context/dispatch is created.
      const mismatch = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p2 },
      });
      assert.equal(mismatch.status, 409, await mismatch.clone().text());
      assert.equal((await mismatch.json()).code, 'authz/execution-target-mismatch');

      // The same mismatch supplied only as a query projectId is refused too;
      // a forged workspaceId that contradicts the item's real workspace is a
      // 409 project/workspace mismatch (workspaceId is not an execution input).
      const queryMismatch = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/execute/${data.wi1}?projectId=${encodeURIComponent(data.p2)}`, {
          cookie: accounts.other.cookie, body: {},
        });
      assert.equal(queryMismatch.status, 409, await queryMismatch.clone().text());
      assert.equal((await queryMismatch.json()).code, 'authz/execution-target-mismatch');
      const workspaceMismatch = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1, workspaceId: data.w2 },
      });
      assert.equal(workspaceMismatch.status, 409, await workspaceMismatch.clone().text());
      assert.equal((await workspaceMismatch.json()).code, 'authz/project-workspace-mismatch');

      // Unshared work item, even with a shared body projectId: 404.
      const unshared = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi3}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      const unsharedBody = await assertAuthzDenied(unshared, 'execute unshared work item');
      assert.equal(unshared.status, 404);
      assert.equal(unsharedBody.code, 'authz/not-found');

      // Missing explicit projectId keeps the handler's existing 400 (no
      // active-project fallback) and dispatches nothing.
      const missingProject = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { actorId: accounts.ownerUserId, ownerUserId: accounts.ownerUserId },
      });
      assert.equal(missingProject.status, 400, await missingProject.clone().text());
      assert.match((await missingProject.json()).error, /projectId/);
      assert.deepEqual(executionCounts(runtime.db), { contexts: 0, checkpoints: 0, audits: 0 });
      assert.equal(probe.calls.length, 0);

      // Allowed: explicit execute share dispatches the shared item. Body actor
      // fields are ignored (the target comes from the session + item row).
      const allowed = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie,
        body: {
          projectId: data.p1,
          actorId: accounts.ownerUserId, actorAccountId: accounts.ownerAccountId,
          ownerUserId: accounts.ownerUserId, initiatingUserId: accounts.ownerUserId,
          accountId: accounts.ownerAccountId, userId: accounts.ownerUserId,
          role: 'org_owner', roles: ['org_owner'], isOwner: true, createdBy: accounts.ownerAccountId,
          provider: 'codex', category: 'B',
        },
      });
      assert.equal(allowed.status, 200, await allowed.clone().text());
      const allowedBody = await allowed.json();
      assert.equal(allowedBody.status, 'completed');
      assert.equal(allowedBody.verified, false, 'a provider zero exit is never verification');
      assert.equal(allowedBody.projectId, data.p1);
      assert.equal(probe.calls.length, 1, 'the injected provider runner was called exactly once');
      const call = probe.calls[0];
      assert.equal(call.cwd, data.repoDir, 'runner receives the project-owned repository, never process.cwd()');
      assert.equal(call.context.projectId, data.p1);
      assert.equal(call.context.workspaceId, data.w1);
      assert.equal(call.context.organizationId, data.orgId);
      // V6.4 A09 (intentional limitation → fixed): a shared-account execute is
      // now attributed to the authenticated initiating principal B, never the
      // instance owner A and never a body-supplied identity field.
      assert.equal(call.context.initiatingUserId, accounts.secondUserId,
        'shared execution is attributed to the authenticated initiating principal B');
      assert.notEqual(call.context.initiatingUserId, runtime.bootstrap.owner.id,
        'the instance owner A is not the initiator of B\'s shared execution');
      const contextRow = runtime.db.prepare('SELECT * FROM execution_contexts').get();
      assert.equal(contextRow.project_id, data.p1);
      assert.equal(contextRow.workspace_id, data.w1);
      assert.equal(contextRow.initiating_user_id, accounts.secondUserId);
      assert.equal(contextRow.work_item_id, data.wi1);
      const checkpoint = runtime.db.prepare('SELECT * FROM checkpoints').get();
      assert.equal(checkpoint.work_item_id, data.wi1);
      assert.equal(checkpoint.status, 'unverified');
      assert.equal(runtime.db.prepare('SELECT stage FROM work_items WHERE id = ?').get(data.wi1).stage, 'backlog',
        'the direct execute route never advances or verifies the work item');
      const afterAllowed = executionCounts(runtime.db);
      assert.deepEqual(afterAllowed, { contexts: 1, checkpoints: 1, audits: 1 });

      // Revoke: the very next execute is denied immediately (B can no longer
      // read the resource, so the anti-oracle 404 applies). No new rows/calls.
      const revoked = await requestWithCookie(runtime.app, 'POST',
        `/api/v1/shares/${encodeURIComponent(share.id)}/revoke`, {
          cookie: accounts.owner.cookie, body: { reason: 'w103 revoke before the next execute' },
        });
      assert.equal(revoked.status, 200, await revoked.clone().text());
      const afterRevoke = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      const afterRevokeBody = await assertAuthzDenied(afterRevoke, 'execute after revoke');
      assert.equal(afterRevoke.status, 404);
      assert.equal(afterRevokeBody.code, 'authz/not-found');
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }),
        (error) => error?.code === 'authz/not-found');
      assert.equal(probe.calls.length, 1, 'revoked execute never reaches the runner');
      assert.deepEqual(executionCounts(runtime.db), afterAllowed);

      // Recreate with execute + a query-time expiry: works before expiry, then
      // the very next call after the clock advances is denied.
      const expiresAt = new Date(Date.now() + 60_000).toISOString();
      share = await replaceShare(runtime, accounts.owner.cookie, share, {
        accountId: accounts.secondAccountId, resourceType: 'workspace', resourceId: data.w1,
        actions: ['read', 'execute'], expiresAt,
      });
      assert.equal(share.expiresAt, expiresAt);
      assert.equal(runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }).allowed, true);
      const beforeExpiry = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      assert.equal(beforeExpiry.status, 200, await beforeExpiry.clone().text());
      assert.equal((await beforeExpiry.json()).status, 'completed');
      assert.equal(probe.calls.length, 2);
      const afterBeforeExpiry = executionCounts(runtime.db);

      clockOffset = 65_000; // past expiresAt; well inside the 30m session idle TTL
      const afterExpiry = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${data.wi1}`, {
        cookie: accounts.other.cookie, body: { projectId: data.p1 },
      });
      const afterExpiryBody = await assertAuthzDenied(afterExpiry, 'execute after expiry');
      assert.equal(afterExpiry.status, 404);
      assert.equal(afterExpiryBody.code, 'authz/not-found');
      // Reusing the earlier DB-derived context is still refused: no cached grant.
      assert.throws(() => runtime.principalAuthz.assertExecutionTarget(ctxB, { workspaceId: data.w1, projectId: data.p1 }),
        (error) => error?.code === 'authz/not-found');
      assert.equal(probe.calls.length, 2, 'expired execute never reaches the runner');
      assert.deepEqual(executionCounts(runtime.db), afterBeforeExpiry);
      const expiredRow = runtime.db.prepare('SELECT revoked_at FROM shall_resource_shares WHERE id = ?').get(share.id);
      assert.equal(expiredRow.revoked_at, null, 'expiry is query-time; no sweeper rewrote history');
    }, { executionRunner: probe.runner, authNow: () => Date.now() + clockOffset });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. Legacy auth-unconfigured runtime: the route keeps its original no-cookie
//    owner-only behaviour (no auth gate, owner execution still works).
// ---------------------------------------------------------------------------
test('V6.4 A07 execute share: auth-unconfigured legacy owner execute route is unchanged and creates no sessions', async () => {
  const probe = makeExecutionProbe();
  await withLegacyRuntime(async (runtime, baseDir) => {
    const projectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
      body: { workspaceId: runtime.bootstrap.workspaceId, name: 'W103 Legacy Project' },
    });
    assert.equal(projectRes.status, 201, await projectRes.clone().text());
    const project = (await projectRes.json()).project;
    const initiativeRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/initiatives', {
      body: { projectId: project.id, promptText: 'W103 legacy execute fixture' },
    });
    assert.equal(initiativeRes.status, 201, await initiativeRes.clone().text());
    const item = await initiativeRes.json();
    const repoDir = makeTempGitRepo(baseDir, 'legacy-repo');
    runtime.db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
      VALUES (?,?,?,?,?,?,?)`).run('repo_w103_legacy', project.id, 'local', 'w103 legacy fixture', 'local://w103-legacy', 'main', repoDir);
    runtime.db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();

    const res = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${item.id}`, { body: { projectId: project.id } });
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    assert.equal(body.status, 'completed');
    assert.equal(body.verified, false);
    assert.equal(probe.calls.length, 1);
    assert.equal(probe.calls[0].cwd, repoDir);
    const row = runtime.db.prepare('SELECT * FROM execution_contexts').get();
    assert.equal(row.initiating_user_id, runtime.bootstrap.owner.id);
    assert.equal(row.project_id, project.id);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM shall_account_sessions').get().n, 0,
      'unauthenticated legacy requests create no session rows');

    // Existing handler contract preserved: no explicit projectId is a 400 and
    // creates no additional execution.
    const noProject = await requestWithCookie(runtime.app, 'POST', `/api/v1/execute/${item.id}`, { body: {} });
    assert.equal(noProject.status, 400);
    assert.equal(probe.calls.length, 1);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM execution_contexts').get().n, 1);
  }, { executionRunner: probe.runner });
});

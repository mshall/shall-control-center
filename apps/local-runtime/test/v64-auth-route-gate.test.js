// V6.4 §5 — auth data-route gate tests.
//
// When Google auth is configured (or the multi-signal loopback test mode is on)
// every protected /api/v1 data route requires a first-party session cookie and a
// DB-derived principal. Workspace/project/prompt/goal routes use w58's
// PrincipalAuthorizationService for the session principal; not-yet-wired routes
// fail closed for non-owner accounts.
//
// The loopback test IdP is imported HERE only (never by runtime/release code)
// and requires SHALL_TEST_ONLY_IDP=1 at call time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w67test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w67-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-6701', email: 'w67-owner@example.invalid', email_verified: true,
  name: 'W67 Owner', picture: 'https://example.invalid/w67-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-6702', email: 'w67-second@example.invalid', email_verified: true,
  name: 'W67 Second', picture: 'https://example.invalid/w67-second.png',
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

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

// Configured, loopback-IdP-gated, isolated in-memory runtime.
async function withRuntime(provider, run, extraOptions = {}) {
  return withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
    const runtime = createApp({
      dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0,
      ...extraOptions,
    });
    try { await run(runtime); } finally { runtime.db.close(); }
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

function getWithCookie(app, path, cookie) {
  return app.request(`http://localhost${path}`, cookie ? { headers: { cookie } } : undefined);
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
      verifiedAt: new Date().toISOString(), method: 'w67-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w67-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w67-test-verified-identity' },
  });
}

// A second legacy organization owner in its own organization (same tenant) with
// its own workspace/project. w58 authorizes only that org for this account, so
// the owner-org fixtures must be denied.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w67_second';
  const userId = 'u_w67_second_owner';
  const workspaceId = 'w_w67_second';
  const projectId = 'p_w67_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W67 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w67-second@example.invalid', 'W67 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W67 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W67 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

async function createOwnerData(runtime, ownerCookie) {
  const projectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
    cookie: ownerCookie, body: { name: 'W67 Owner Project', workspaceId: runtime.bootstrap.workspaceId },
  });
  assert.equal(projectRes.status, 201, `project create failed: ${await projectRes.clone().text()}`);
  const projectId = (await projectRes.json()).project.id;

  const promptRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/prompts', {
    cookie: ownerCookie, body: { projectId, promptText: 'W67 owner-only prompt text' },
  });
  assert.equal(promptRes.status, 201, `prompt create failed: ${await promptRes.clone().text()}`);
  const promptId = (await promptRes.json()).id;

  const goalRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/goals', {
    cookie: ownerCookie, body: { projectId, title: 'W67 Owner Goal', objective: 'An owner-only goal' },
  });
  assert.equal(goalRes.status, 201, `goal create failed: ${await goalRes.clone().text()}`);
  const goalId = (await goalRes.json()).goal.id;
  return { projectId, promptId, goalId };
}

// ---------------------------------------------------------------------------
// 1. Signed-out data is 401; public surfaces stay open; unconfigured stays legacy.
// ---------------------------------------------------------------------------

test('V6.4 route gate: configured auth requires a session for data routes; public routes and unconfigured legacy stay open', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      // Public API surfaces and the static shell never need a session.
      for (const path of ['/api/v1/health', '/api/v1/readiness', '/api/v1/brand', '/api/v1/classification/classes', '/api/v1/auth/status']) {
        assert.equal((await runtime.app.request(`http://localhost${path}`)).status, 200, path);
      }
      assert.equal((await runtime.app.request('http://localhost/v3')).status, 200);
      assert.equal((await runtime.app.request('http://localhost/manifest.webmanifest')).status, 200);
      assert.equal((await runtime.app.request('http://localhost/icon.svg')).status, 200);

      // Protected data routes: no cookie → 401 auth/not-signed-in.
      for (const path of [
        '/api/v1/state/summary', '/api/v1/projects', '/api/v1/workspaces',
        '/api/v1/prompts?projectId=p_missing', '/api/v1/goals',
        '/api/v1/plugins', '/api/v1/plugins/catalog', '/api/v1/plugins/adapters/status',
        '/api/v1/updates/status', '/reports/owner',
      ]) {
        const res = await runtime.app.request(`http://localhost${path}`);
        assert.equal(res.status, 401, path);
        const body = await res.json();
        assert.equal(body.code, 'auth/not-signed-in', path);
      }
      for (const [method, path] of [['POST', '/api/v1/projects'], ['POST', '/api/v1/prompts'], ['POST', '/api/v1/goals'], ['PATCH', '/api/v1/workspaces/w_missing']]) {
        const res = await runtime.app.request(`http://localhost${path}`, {
          method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({}),
        });
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
      }

      // An unknown/invalid cookie is not a session and is cleared.
      const invalid = await getWithCookie(runtime.app, '/api/v1/projects', 'shall_web_session=not-a-real-session-token');
      assert.equal(invalid.status, 401);
      assert.equal((await invalid.json()).code, 'session/invalid');
      assert.equal(setCookieInfo(invalid, 'shall_web_session')?.value, '');

      // Forged identity headers are still rejected before the session gate.
      const forged = await getWithCookie(runtime.app, '/api/v1/projects', 'shall_web_session=x');
      const forgedHeader = await runtime.app.request('http://localhost/api/v1/projects', {
        headers: { 'x-shall-owner-id': 'acc_victim' },
      });
      assert.equal(forgedHeader.status, 400);
      assert.equal((await forgedHeader.json()).code, 'principal/self-asserted-identity');
      assert.equal(forged.status, 401);

      // Configured (not testMode) is sufficient to enable the gate. The IdP
      // object is still ignored without the full loopback test-mode gate.
      await withAuthEnv(googleEnv(provider), async () => {
        const configuredOnly = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
        try {
          const status = await (await configuredOnly.app.request('http://localhost/api/v1/auth/status')).json();
          assert.equal(status.configured, true);
          assert.equal(status.testMode, false);
          const gated = await configuredOnly.app.request('http://localhost/api/v1/projects');
          assert.equal(gated.status, 401);
          assert.equal((await gated.json()).code, 'auth/not-signed-in');
        } finally { configuredOnly.db.close(); }
      });
    });
  } finally { await provider.close(); }

  // Unconfigured runtime keeps the legacy bootstrap-owner behavior.
  await withAuthEnv({}, async () => {
    const legacy = createApp({ dbPath: ':memory:', autoStartScheduler: false });
    try {
      assert.equal((await legacy.app.request('http://localhost/api/v1/state/summary')).status, 200);
      assert.equal((await legacy.app.request('http://localhost/api/v1/projects')).status, 200);
      assert.equal((await legacy.app.request('http://localhost/api/v1/workspaces')).status, 200);
      assert.equal((await legacy.app.request('http://localhost/api/v1/goals')).status, 200);
    } finally { legacy.db.close(); }
  });
});

// ---------------------------------------------------------------------------
// 2. Owner session reads its own data (and mutations still work as before).
// ---------------------------------------------------------------------------

test('V6.4 route gate: the owner session reads and writes its own workspaces/projects/prompts/goals; plugin state is owned', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const owner = await signIn(runtime.app);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).status, 200);

      const { projectId, promptId, goalId } = await createOwnerData(runtime, owner.cookie);

      const projects = await getWithCookie(runtime.app, '/api/v1/projects', owner.cookie);
      assert.equal(projects.status, 200);
      const projectBody = await projects.json();
      assert.ok(projectBody.projects.some((p) => p.id === projectId), 'owner sees own project');
      assert.ok(projectBody.projects.every((p) => p.workspace_id === runtime.bootstrap.workspaceId));

      const workspaces = await getWithCookie(runtime.app, '/api/v1/workspaces', owner.cookie);
      assert.equal(workspaces.status, 200);
      const ws = (await workspaces.json()).workspaces.find((w) => w.id === runtime.bootstrap.workspaceId);
      assert.ok(ws, 'owner sees own workspace');
      assert.equal(ws.projectCount, 1, 'projectCount is the filtered owner project count');

      const prompts = await getWithCookie(runtime.app, `/api/v1/prompts?projectId=${projectId}`, owner.cookie);
      assert.equal(prompts.status, 200);
      const promptBody = await prompts.json();
      assert.equal(promptBody.total, 1);
      assert.equal(promptBody.runs[0].id, promptId);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/prompts/${promptId}`, owner.cookie)).status, 200);

      const goals = await getWithCookie(runtime.app, `/api/v1/goals?projectId=${projectId}`, owner.cookie);
      assert.equal(goals.status, 200);
      const goalBody = await goals.json();
      assert.equal(goalBody.total, 1);
      assert.equal(goalBody.items[0].id, goalId);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/goals/${goalId}`, owner.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app, `/api/v1/goals/${goalId}/progress`, owner.cookie)).status, 200);

      assert.equal((await getWithCookie(runtime.app, `/api/v1/projects/${projectId}/context`, owner.cookie)).status, 200);
      const summary = await getWithCookie(runtime.app, '/api/v1/state/summary', owner.cookie);
      assert.equal(summary.status, 200);
      assert.equal((await summary.json()).owner.email, runtime.bootstrap.owner.email);

      // Static catalog is shared metadata (any signed-in principal); installed
      // adapter/plugin state stays with the DB instance owner account.
      const catalog = await getWithCookie(runtime.app, '/api/v1/plugins/catalog', owner.cookie);
      assert.equal(catalog.status, 200);
      assert.ok((await catalog.json()).entries.length > 0);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/plugins/adapters/status', owner.cookie)).status, 200);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/plugins', owner.cookie)).status, 200);
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 3. A second account (different organization) cannot read or mutate owner data.
// ---------------------------------------------------------------------------

test('V6.4 route gate: a second account is denied owner workspace/project/prompt/goal/plugin state; lists are w58-filtered', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const second = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });

      const owner = await signIn(runtime.app);
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const ownerData = await createOwnerData(runtime, owner.cookie);
      const { projectId, promptId, goalId } = ownerData;
      const ownerWorkspaceId = runtime.bootstrap.workspaceId;

      const ownerMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', owner.cookie)).json();
      const otherMe = await (await getWithCookie(runtime.app, '/api/v1/auth/me', other.cookie)).json();
      assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);

      // ---- w58-filtered project list: own project only, never the owner's ----
      const otherProjects = await getWithCookie(runtime.app, '/api/v1/projects', other.cookie);
      assert.equal(otherProjects.status, 200);
      const otherProjectIds = (await otherProjects.json()).projects.map((p) => p.id);
      assert.equal(otherProjectIds.includes(projectId), false, 'owner project hidden from second account');
      assert.equal(otherProjectIds.includes(second.projectId), true, 'second account sees its own accessible project');
      // The owner workspace filter is rejected, never silently borrowed.
      const ownerWorkspaceProjects = await getWithCookie(runtime.app, `/api/v1/projects?workspaceId=${ownerWorkspaceId}`, other.cookie);
      assert.equal(ownerWorkspaceProjects.status, 404);
      assert.equal((await ownerWorkspaceProjects.json()).code, 'authz/not-found');

      // ---- w58-filtered workspace list: own workspace only ----
      const otherWorkspaces = await getWithCookie(runtime.app, '/api/v1/workspaces', other.cookie);
      assert.equal(otherWorkspaces.status, 200);
      const otherWorkspaceIds = (await otherWorkspaces.json()).workspaces.map((w) => w.id);
      assert.equal(otherWorkspaceIds.includes(ownerWorkspaceId), false, 'owner workspace hidden from second account');
      assert.equal(otherWorkspaceIds.includes(second.workspaceId), true, 'second account sees its own accessible workspace');

      // Positive control for the prompt filter: a prompt in the second account's
      // own project is visible to it (total is computed after the w58 filter).
      runtime.db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text) VALUES (?,?,?)')
        .run('pr_w67_second', second.projectId, 'second account prompt');
      const ownPrompts = await getWithCookie(runtime.app, `/api/v1/prompts?projectId=${second.projectId}`, other.cookie);
      assert.equal(ownPrompts.status, 200);
      const ownPromptBody = await ownPrompts.json();
      assert.equal(ownPromptBody.total, 1);
      assert.equal(ownPromptBody.runs[0].id, 'pr_w67_second');
      const ownerOnSecondProject = await getWithCookie(runtime.app, `/api/v1/prompts?projectId=${second.projectId}`, owner.cookie);
      assert.equal(ownerOnSecondProject.status, 404);
      assert.equal((await ownerOnSecondProject.json()).code, 'authz/not-found');

      // ---- workspace reads/mutations on the owner's id are denied by authz ----
      for (const [method, path, body] of [
        ['GET', `/api/v1/workspaces/${ownerWorkspaceId}`, undefined],
        ['PATCH', `/api/v1/workspaces/${ownerWorkspaceId}`, { name: 'stolen workspace' }],
        ['POST', `/api/v1/workspaces/${ownerWorkspaceId}/archive`, {}],
        ['POST', `/api/v1/workspaces/${ownerWorkspaceId}/default`, {}],
        ['DELETE', `/api/v1/workspaces/${ownerWorkspaceId}`, { confirmName: 'Default' }],
        ['GET', `/api/v1/projects/${projectId}/context`, undefined],
        ['PATCH', `/api/v1/projects/${projectId}/workspace`, { workspaceId: second.workspaceId }],
        ['DELETE', `/api/v1/projects/${projectId}`, undefined],
        ['POST', `/api/v1/projects/${projectId}/activate`, {}],
        ['GET', `/api/v1/prompts?projectId=${projectId}`, undefined],
        ['GET', `/api/v1/prompts/${promptId}`, undefined],
        ['POST', `/api/v1/prompts/${promptId}/cancel`, {}],
        ['GET', `/api/v1/goals?projectId=${projectId}`, undefined],
        ['GET', `/api/v1/goals/${goalId}`, undefined],
        ['GET', `/api/v1/goals/${goalId}/progress`, undefined],
        ['POST', `/api/v1/goals/${goalId}/pause`, { reason: 'stolen' }],
        ['POST', `/api/v1/goals/${goalId}/delete`, { reason: 'stolen' }],
      ]) {
        const res = await requestWithCookie(runtime.app, method, path, { cookie: other.cookie, body });
        assert.ok([403, 404].includes(res.status), `${method} ${path} → ${res.status}`);
        const denied = await res.json();
        assert.match(String(denied.code), /^authz\//, `${method} ${path} code ${denied.code}`);
      }

      // ---- create attempts that name the owner's project/workspace are denied ----
      for (const [path, body] of [
        ['/api/v1/prompts', { projectId, promptText: 'injected prompt' }],
        ['/api/v1/goals', { projectId, title: 'Injected Goal', objective: 'nope' }],
        ['/api/v1/projects', { name: 'Injected Project', workspaceId: ownerWorkspaceId }],
        ['/api/v1/goals', { workspaceId: ownerWorkspaceId, title: 'Injected Goal', objective: 'nope' }],
      ]) {
        const res = await requestWithCookie(runtime.app, 'POST', path, { cookie: other.cookie, body });
        assert.ok([403, 404].includes(res.status), `POST ${path} → ${res.status}`);
        assert.match(String((await res.json()).code), /^authz\//);
      }
      assert.equal(
        runtime.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs WHERE project_id = ?').get(projectId).n, 1,
        'no injected prompt row was created',
      );
      assert.equal(
        runtime.db.prepare('SELECT COUNT(*) AS n FROM goals WHERE project_id = ?').get(projectId).n, 1,
        'no injected goal row was created',
      );
      assert.equal(
        runtime.db.prepare('SELECT COUNT(*) AS n FROM projects WHERE workspace_id = ?').get(ownerWorkspaceId).n, 1,
        'no injected project row was created',
      );

      // ---- unfiltered goal list never leaks the owner's goal ----
      const allGoals = await getWithCookie(runtime.app, '/api/v1/goals', other.cookie);
      assert.equal(allGoals.status, 200);
      const goalList = await allGoals.json();
      assert.equal(goalList.items.some((goal) => goal.id === goalId), false);
      assert.equal(goalList.total, goalList.items.length);

      // ---- plugin state: catalog is static/shared but still needs a session; all
      // installed-plugin/update state remains instance-owner only ----
      const otherCatalog = await getWithCookie(runtime.app, '/api/v1/plugins/catalog', other.cookie);
      assert.equal(otherCatalog.status, 200);
      const otherCatalogBody = await otherCatalog.json();
      const ownerCatalogBody = await (await getWithCookie(runtime.app, '/api/v1/plugins/catalog', owner.cookie)).json();
      assert.equal(otherCatalogBody.count, ownerCatalogBody.count);
      assert.deepEqual(otherCatalogBody.entries, ownerCatalogBody.entries, 'catalog is shared static metadata');
      for (const [method, path] of [
        ['GET', '/api/v1/plugins/adapters/status'],
        ['GET', '/api/v1/plugins'],
        ['POST', '/api/v1/plugins/anything/action'],
        ['GET', '/api/v1/updates/status'],
      ]) {
        const res = await requestWithCookie(runtime.app, method, path, { cookie: other.cookie, body: method === 'POST' ? {} : undefined });
        assert.equal(res.status, 403, `${method} ${path} → ${res.status}`);
        assert.equal((await res.json()).code, 'authz/route-not-wired');
      }
      // V6.5 A09 D2: state/summary is now a w58-scoped read for any session;
      // the second account sees only its own accessible project(s), not the
      // owner's globally counted row.
      const otherSummary = await getWithCookie(runtime.app, '/api/v1/state/summary', other.cookie);
      assert.equal(otherSummary.status, 200);
      const otherSummaryBody = await otherSummary.json();
      assert.equal(otherSummaryBody.projects, 1, 'state summary counts only the second account\'s own project');
      assert.equal(otherSummaryBody.pendingApprovals, 0, 'state summary excludes the owner\'s approvals');
      // A wired resource route with an unknown id answers with the authz
      // not-found denial (no existence oracle beyond the 404 code).
      const missingProject = await getWithCookie(runtime.app, '/api/v1/projects/p_missing/context', other.cookie);
      assert.equal(missingProject.status, 404);
      assert.equal((await missingProject.json()).code, 'authz/not-found');

      // ---- the owner's rows are unchanged after every denied attempt ----
      const ownerProject = await getWithCookie(runtime.app, `/api/v1/projects/${projectId}/context`, owner.cookie);
      assert.equal(ownerProject.status, 200);
      assert.equal((await ownerProject.json()).project.name, 'W67 Owner Project');
      const ownerGoal = await getWithCookie(runtime.app, `/api/v1/goals/${goalId}`, owner.cookie);
      assert.equal(ownerGoal.status, 200);
      assert.equal((await ownerGoal.json()).goal.state, 'draft');
      const ownerPrompts = await (await getWithCookie(runtime.app, `/api/v1/prompts?projectId=${projectId}`, owner.cookie)).json();
      assert.equal(ownerPrompts.total, 1);
      assert.equal(ownerPrompts.runs[0].status, 'queued');
      const ownerWs = await getWithCookie(runtime.app, `/api/v1/workspaces/${ownerWorkspaceId}`, owner.cookie);
      assert.equal(ownerWs.status, 200);
      const ownerWsBody = await ownerWs.json();
      assert.equal(ownerWsBody.workspace.name, 'Default');
      assert.equal(ownerWsBody.workspace.status, 'active');
    });
  } finally { await provider.close(); }
});

// ---------------------------------------------------------------------------
// 4. Locked (423), signed-out (401), revoked and idle-expired sessions are denied.
// ---------------------------------------------------------------------------

test('V6.4 route gate: locked sessions get 423; revoked and expired sessions get 401 on data routes', async () => {
  const provider = await startIdp();
  let clockOffset = 0;
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const first = await signIn(runtime.app);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/projects', first.cookie)).status, 200);

      // Server-side lock: the old cookie can no longer read data (423 Locked).
      const lock = await requestWithCookie(runtime.app, 'POST', '/api/v1/auth/lock', {
        cookie: first.cookie, body: { reason: 'inactivity' },
      });
      assert.equal(lock.status, 200);
      assert.equal((await lock.json()).locked, true);
      for (const [method, path] of [
        ['GET', '/api/v1/projects'], ['GET', '/api/v1/workspaces'], ['GET', '/api/v1/goals'],
        ['GET', '/api/v1/plugins/catalog'], ['POST', '/api/v1/projects'],
      ]) {
        const res = await requestWithCookie(runtime.app, method, path, {
          cookie: first.cookie, body: method === 'POST' ? { name: 'x', workspaceId: runtime.bootstrap.workspaceId } : undefined,
        });
        assert.equal(res.status, 423, `${method} ${path}`);
        const body = await res.json();
        assert.equal(body.code, 'session/locked');
        assert.equal(body.locked, true);
        assert.equal(body.reauthRequired, true);
      }
      const lockedMe = await getWithCookie(runtime.app, '/api/v1/auth/me', first.cookie);
      assert.equal(lockedMe.status, 401, 'auth lifecycle keeps its documented locked 401 contract');
      assert.equal((await lockedMe.json()).code, 'session/locked');
      const status = await (await getWithCookie(runtime.app, '/api/v1/auth/status', first.cookie)).json();
      assert.equal(status.signedIn, false);
      assert.equal(status.locked, true);

      // Fresh sign-in. Logout revokes the session; the old cookie gets 401 revoked.
      const second = await signIn(runtime.app);
      assert.equal((await getWithCookie(runtime.app, '/api/v1/projects', second.cookie)).status, 200);
      const logout = await requestWithCookie(runtime.app, 'POST', '/api/v1/auth/logout', { cookie: second.cookie, body: {} });
      assert.equal(logout.status, 200);
      const revoked = await getWithCookie(runtime.app, '/api/v1/projects', second.cookie);
      assert.equal(revoked.status, 401);
      assert.equal((await revoked.json()).code, 'session/revoked');

      // Idle expiry on a fresh session → 401 session/expired-idle.
      const third = await signIn(runtime.app);
      clockOffset = 31 * 60 * 1000;
      const expired = await getWithCookie(runtime.app, '/api/v1/projects', third.cookie);
      assert.equal(expired.status, 401);
      assert.equal((await expired.json()).code, 'session/expired-idle');
      clockOffset = 0;
    }, { authNow: () => Date.now() + clockOffset });
  } finally { await provider.close(); }
});

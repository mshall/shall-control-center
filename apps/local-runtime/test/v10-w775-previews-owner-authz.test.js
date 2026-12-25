// W775 P0-PREVIEWS-GATE — explicit /api/v1/previews owner authorization gate.
//
// Synthetic in-memory runtime, loopback test IdP only (no real Google/network,
// no Keychain, no credentials, no browser/Chrome, no capture). Proves:
//   * every previews route is explicitly refused for a signed-in non-owner with
//     the dedicated authz/previews-owner-only code (not the generic
//     authz/route-not-wired fallthrough), and cross-tenant/cross-workspace
//     callers cannot read or mutate an owner preview;
//   * the signed-in instance owner (local UI / remote) still reads, creates and
//     controls its own preview sessions through the guarded routes;
//   * agent-attributed HTTP operations go through assertAgentCanOperate and are
//     refused when the session is not active with the named agent in control;
//   * the existing explicit capture-route gate is unchanged (workspace-scoped,
//     owner-only settings).
// The loopback test IdP is imported HERE only and requires SHALL_TEST_ONLY_IDP=1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w775test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w775-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43775/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-7751', email: 'w775-owner@example.invalid', email_verified: true,
  name: 'W775 Owner', picture: 'https://example.invalid/w775-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-7752', email: 'w775-second@example.invalid', email_verified: true,
  name: 'W775 Second', picture: 'https://example.invalid/w775-second.png',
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
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

async function withRuntime(provider, run) {
  return withAuthEnv({
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
    SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
  }, async () => {
    const runtime = createApp({ dbPath: ':memory:', autoStartScheduler: false, authTestIdp: provider });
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

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w775-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w775-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w775-test-verified-identity' },
  });
}

// A second organization owner in its own organization/workspace/project: w58
// authorizes only that org for the account, so owner previews must stay hidden.
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w775_second';
  const userId = 'u_w775_second_owner';
  const workspaceId = 'w_w775_second';
  const projectId = 'p_w775_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W775 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w775-second@example.invalid', 'W775 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W775 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W775 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('W775 previews gate: all 23 previews routes are explicitly owner-only; non-owner/cross-tenant attempts are refused without mutation; the owner path works', async () => {
  const provider = await startIdp();
  try {
    await withRuntime(provider, async (runtime) => {
      await linkIdentity(runtime, { subject: OWNER_USER.sub });
      const second = createSecondAccount(runtime);
      await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });

      const owner = await signIn(runtime.app);
      const other = await signIn(runtime.app, { params: { test_user: '1' } });
      const ownerMe = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: owner.cookie })).json();
      const otherMe = await (await requestWithCookie(runtime.app, 'GET', '/api/v1/auth/me', { cookie: other.cookie })).json();
      assert.notEqual(ownerMe.principal.accountId, otherMe.principal.accountId);

      // ---- signed-out callers are refused by the session gate (401) ---------
      for (const [method, path, body] of [
        ['GET', '/api/v1/previews', undefined],
        ['POST', '/api/v1/previews', {}],
        ['POST', '/api/v1/previews/ps_missing/navigate', { url: 'https://synthetic.example.invalid/' }],
      ]) {
        const res = await requestWithCookie(runtime.app, method, path, { body });
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
      }

      // ---- owner creates a preview through the guarded route ----------------
      const projectRes = await requestWithCookie(runtime.app, 'POST', '/api/v1/projects', {
        cookie: owner.cookie, body: { name: 'W775 Preview Project', workspaceId: runtime.bootstrap.workspaceId },
      });
      assert.equal(projectRes.status, 201, `project create failed: ${await projectRes.clone().text()}`);
      const projectId = (await projectRes.json()).project.id;

      const createBody = {
        projectId, title: 'W775 synthetic preview', previewKind: 'browser', environment: 'synthetic',
        authorizedDomains: ['synthetic.example.invalid'], allowedOperations: ['navigate', 'read'],
        dataClassification: 'project_confidential', agentName: 'agent-a',
      };
      const created = await requestWithCookie(runtime.app, 'POST', '/api/v1/previews', { cookie: owner.cookie, body: createBody });
      assert.equal(created.status, 201, `owner preview create failed: ${await created.clone().text()}`);
      const sid = (await created.json()).id;
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_sessions').get().n, 1);

      // ---- a second account in another org/workspace: every previews route is explicitly refused ----
      const routes = [
        ['GET', '/api/v1/previews', undefined],
        ['POST', '/api/v1/previews', { ...createBody, projectId: second.projectId, title: 'hijacked preview' }],
        ['GET', `/api/v1/previews/${sid}`, undefined],
        ['POST', `/api/v1/previews/${sid}/takeover`, {}],
        ['POST', `/api/v1/previews/${sid}/return-control`, {}],
        ['POST', `/api/v1/previews/${sid}/pause`, {}],
        ['POST', `/api/v1/previews/${sid}/resume`, {}],
        ['POST', `/api/v1/previews/${sid}/instructions`, { instruction: 'hijacked instruction' }],
        ['POST', `/api/v1/previews/${sid}/end`, { reason: 'hijacked end' }],
        ['POST', `/api/v1/previews/${sid}/revoke`, { reason: 'hijacked revoke' }],
        ['POST', `/api/v1/previews/${sid}/capture`, { url: 'https://synthetic.example.invalid/' }],
        ['POST', `/api/v1/previews/${sid}/navigate`, { url: 'https://synthetic.example.invalid/', actor: 'owner' }],
        ['POST', `/api/v1/previews/${sid}/click`, { selector: 'body' }],
        ['POST', `/api/v1/previews/${sid}/run`, { steps: [{ type: 'wait', ms: 1 }] }],
        ['GET', `/api/v1/previews/${sid}/script-runs`, undefined],
        ['GET', `/api/v1/previews/${sid}/actions`, undefined],
        ['GET', `/api/v1/previews/${sid}/captures`, undefined],
        ['GET', `/api/v1/previews/captures/pc_missing/file?projectId=${projectId}`, undefined],
        ['POST', '/api/v1/previews/captures/pc_missing/annotations', { comment: 'hijacked note' }],
        ['POST', '/api/v1/previews/annotations/pa_missing/status', { status: 'resolved' }],
        ['PATCH', '/api/v1/previews/annotations/pa_missing', { comment: 'hijacked edit' }],
        ['DELETE', `/api/v1/previews/annotations/pa_missing?projectId=${projectId}`, undefined],
        ['POST', '/api/v1/previews/annotations/pa_missing/action', { projectId }],
      ];
      assert.equal(routes.length, 23, 'covers every /api/v1/previews* route registration');
      for (const [method, path, body] of routes) {
        const res = await requestWithCookie(runtime.app, method, path, { cookie: other.cookie, body });
        assert.equal(res.status, 403, `${method} ${path} → ${res.status}`);
        assert.equal(res.headers.get('cache-control'), 'no-store');
        const denied = await res.json();
        assert.equal(denied.code, 'authz/previews-owner-only', `${method} ${path} code ${denied.code}`);
      }
      // No row was created or mutated by any of the refused calls.
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_sessions').get().n, 1);
      const untouched = runtime.db.prepare('SELECT status, control_owner, current_operation FROM preview_sessions WHERE id = ?').get(sid);
      assert.deepEqual({ ...untouched }, { status: 'active', control_owner: 'agent', current_operation: null });
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_actions').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_captures').get().n, 0);

      // Even a direct organization membership in the owner's org does not
      // unlock previews: they are instance-owner-only, not a w58-wide grant.
      runtime.db.prepare(
        'INSERT INTO org_members (org_id, user_id, org_role) SELECT org_id, ?, ? FROM workspaces WHERE id = ?',
      ).run(otherMe.principal.userId, 'org_owner', runtime.bootstrap.workspaceId);
      const memberList = await requestWithCookie(runtime.app, 'GET', '/api/v1/previews', { cookie: other.cookie });
      assert.equal(memberList.status, 403);
      assert.equal((await memberList.json()).code, 'authz/previews-owner-only');
      const memberRead = await requestWithCookie(runtime.app, 'GET', `/api/v1/previews/${sid}`, { cookie: other.cookie });
      assert.equal(memberRead.status, 403);
      assert.equal((await memberRead.json()).code, 'authz/previews-owner-only');

      // ---- capture routes keep their explicit, workspace-scoped gate ---------
      const otherCaptureList = await requestWithCookie(runtime.app, 'GET', '/api/v1/capture/previews', { cookie: other.cookie });
      assert.equal(otherCaptureList.status, 200, 'capture endpoints stay available to signed-in members of their own workspace');
      const crossCaptureList = await requestWithCookie(runtime.app, 'GET',
        `/api/v1/capture/previews?workspaceId=${encodeURIComponent(runtime.bootstrap.workspaceId)}`, { cookie: other.cookie });
      assert.equal(crossCaptureList.status, 404);
      assert.equal((await crossCaptureList.json()).code, 'authz/not-found');
      const otherOptInWrite = await requestWithCookie(runtime.app, 'PUT', '/api/v1/capture/opt-in', {
        cookie: other.cookie, body: { finder: true, screenshots: true },
      });
      assert.equal(otherOptInWrite.status, 403, 'global capture opt-in stays instance-owner-only');

      // ---- the signed-in owner path works (no browser is invoked) -----------
      const list = await requestWithCookie(runtime.app, 'GET', '/api/v1/previews', { cookie: owner.cookie });
      assert.equal(list.status, 200);
      assert.deepEqual((await list.json()).sessions.map((s) => s.id), [sid]);
      const read = await requestWithCookie(runtime.app, 'GET', `/api/v1/previews/${sid}`, { cookie: owner.cookie });
      assert.equal(read.status, 200);
      assert.equal((await read.json()).id, sid);

      // Owner instruction / pause / resume / takeover / return-control / end all pass the gate.
      assert.equal((await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/instructions`, {
        cookie: owner.cookie, body: { instruction: 'Owner instruction from the local UI' },
      })).status, 200);
      assert.equal((await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/pause`, { cookie: owner.cookie, body: {} })).status, 200);
      assert.equal((await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/resume`, { cookie: owner.cookie, body: {} })).status, 200);

      // Agent-attributed HTTP operations go through assertAgentCanOperate before
      // any browser runner could be touched: wrong agent while active…
      const wrongAgent = await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/navigate`, {
        cookie: owner.cookie, body: { url: 'https://synthetic.example.invalid/', actor: 'agent-b' },
      });
      assert.equal(wrongAgent.status, 400);
      assert.match((await wrongAgent.json()).error, /agent is not authorized/);
      // …and the named agent after the owner takes control.
      const taken = await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/takeover`, { cookie: owner.cookie, body: {} });
      assert.equal(taken.status, 200);
      assert.equal((await taken.json()).controlOwner, 'owner');
      for (const [path, body, pattern] of [
        ['navigate', { url: 'https://synthetic.example.invalid/', actor: 'agent-a' }, /agent cannot operate/],
        ['click', { selector: 'body', actor: 'agent-a' }, /agent cannot operate/],
        ['run', { steps: [{ type: 'wait', ms: 1 }], actor: 'agent-a' }, /agent cannot operate/],
        ['capture', { url: 'https://synthetic.example.invalid/', actor: 'agent-a' }, /agent cannot operate/],
      ]) {
        const res = await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/${path}`, { cookie: owner.cookie, body });
        assert.equal(res.status, 400, `${path} → ${res.status}`);
        assert.match((await res.json()).error, pattern);
      }
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_actions').get().n, 0);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM preview_captures').get().n, 0);

      // Owner validation still applies (a non-authorized host is refused before Chrome).
      const foreignHost = await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/capture`, {
        cookie: owner.cookie, body: { url: 'https://evil.invalid/', actor: 'owner' },
      });
      assert.equal(foreignHost.status, 400);
      assert.match((await foreignHost.json()).error, /not in this session's authorized domains/);

      assert.equal((await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/return-control`, { cookie: owner.cookie, body: {} })).status, 200);
      assert.equal((await requestWithCookie(runtime.app, 'GET', `/api/v1/previews/${sid}/actions`, { cookie: owner.cookie })).status, 200);
      assert.equal((await requestWithCookie(runtime.app, 'GET', `/api/v1/previews/${sid}/captures`, { cookie: owner.cookie })).status, 200);
      assert.equal((await requestWithCookie(runtime.app, 'GET', `/api/v1/previews/${sid}/script-runs`, { cookie: owner.cookie })).status, 200);
      const ended = await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${sid}/end`, { cookie: owner.cookie, body: { reason: 'synthetic complete' } });
      assert.equal(ended.status, 200);
      assert.equal((await ended.json()).status, 'ended');
      const second2 = await requestWithCookie(runtime.app, 'POST', '/api/v1/previews', { cookie: owner.cookie, body: { ...createBody, title: 'W775 second synthetic preview' } });
      assert.equal(second2.status, 201);
      const revoked = await requestWithCookie(runtime.app, 'POST', `/api/v1/previews/${(await second2.json()).id}/revoke`, {
        cookie: owner.cookie, body: { reason: 'synthetic revoke' },
      });
      assert.equal(revoked.status, 200);
      assert.equal((await revoked.json()).status, 'revoked');
    });
  } finally { await provider.close(); }
});

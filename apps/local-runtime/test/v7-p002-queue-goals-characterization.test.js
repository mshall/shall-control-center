// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P0-01/P0-02/P1-02 — Queue + Goals characterization contract.
//
// These tests record the CURRENT observable behaviour of the 21 prompt routes
// and 22 Goal routes before they are extracted out of app.js. They intentionally
// use only public HTTP responses, persisted SQLite rows and the documented
// scheduler seam (createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */ scheduler: { worker } })). No helper, closure or
// private function inside app.js is imported or asserted, so the same suite
// must pass unchanged after the use-case extraction.
//
// Real seams: a temp SQLite file through all 70 migrations, the real Hono app
// and auth gate, a loopback test IdP with the linked owner and a second active
// non-owner account, a deterministic worker standing in for the local model,
// and the real DurablePromptScheduler (started manually through its public
// `started` flag only for the send-now claim paths).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';

const CLIENT_ID = '1234567890-w288-characterization.apps.googleusercontent.com';
const CLIENT_SECRET = 'w288-characterization-test-only-secret';
const REDIRECT_URI = 'http://127.0.0.1:43288/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';

const OWNER_USER = Object.freeze({
  sub: 'google-sub-w288-characterization-owner', email: 'w288-characterization-owner@example.invalid',
  email_verified: true, name: 'W288 Characterization Owner',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w288-characterization-second', email: 'w288-characterization-second@example.invalid',
  email_verified: true, name: 'W288 Characterization Second',
});

const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeoutMs = 3000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}`);
}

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

async function startIdp(users) {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET, users, issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function tempDirectory() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w288-characterization-'));
  return {
    dir,
    dbPath: join(dir, 'characterization.sqlite'),
    cleanup() { rmSync(dir, { recursive: true, force: true }); },
  };
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, `loopback IdP start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, ownerUserId, subject, key) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w288-characterization-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w288-characterization-verified-identity' },
  });
}

// The only non-real part: the model worker body. Every claim, lease, goal
// round, HTTP response and row is produced by production code.
function controlledWorker() {
  const started = [];
  const gates = new Map();
  const worker = async (run, { signal }) => {
    started.push(run.id);
    if (signal?.aborted) return { status: 'cancelled' };
    await new Promise((resolve) => {
      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        gates.delete(run.id);
        resolve(value);
      };
      gates.set(run.id, () => finish({ status: 'completed', output: 'synthetic completion' }));
      signal?.addEventListener('abort', () => finish({ status: 'cancelled' }), { once: true });
      if (signal?.aborted) finish({ status: 'cancelled' });
    });
    return signal?.aborted
      ? { status: 'cancelled' }
      : { status: 'completed', output: 'synthetic completion' };
  };
  const release = (id) => {
    const gate = gates.get(id);
    if (gate) { gates.delete(id); gate(); }
  };
  return { worker, started, gates, release };
}

function makeRequest(app) {
  async function request(cookie, method, path, body) {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await app.request(`http://localhost${path}`, {
      method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { parsed = text; }
    assert.ok(res.status < 500, `${method} ${path} returned ${res.status}: ${text.slice(0, 400)}`);
    assert.equal(/SQLITE_BUSY|database is locked/i.test(text), false,
      `${method} ${path} surfaced a SQLite busy/locked error: ${text.slice(0, 300)}`);
    return { status: res.status, body: parsed, headers: res.headers, text };
  }
  return { request };
}

// Real auth-gated createApp on an isolated temp SQLite file + loopback IdP.
async function withAuthRuntime(run, options = {}) {
  const provider = await startIdp(options.users ?? [OWNER_USER, SECOND_USER]);
  try {
    return await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const temp = tempDirectory();
      const control = controlledWorker();
      let runtime = null;
      try {
        runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
          dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
          pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, queueUndoWindowMs: 120_000,
          queueCancelAckTimeoutMs: 250,
          scheduler: {
            concurrency: 2, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000,
            heartbeatMs: 5_000, monitorMs: 10, worker: control.worker,
            ...(options.scheduler ?? {}),
          },
          ...(options.appOptions ?? {}),
        });
        await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w288-characterization-link-owner');
        const ownerSession = await signIn(runtime.app);
        const { request } = makeRequest(runtime.app);
        const listed = await request(ownerSession.cookie, 'GET', '/api/v1/workspaces');
        assert.equal(listed.status, 200, 'owner session can list workspaces');
        return await run({
          runtime, app: runtime.app, db: runtime.db, scheduler: runtime.scheduler,
          control, provider, temp, cookie: ownerSession.cookie, request,
          workspaceId: listed.body.workspaces[0].id,
        });
      } finally {
        if (runtime) {
          try { await runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* test cleanup */ }
          try { runtime.db.close(); } catch { /* already closed */ }
        }
        temp.cleanup();
      }
    });
  } finally {
    await provider.close();
  }
}

async function withAuthEnvironment(run) {
  const provider = await startIdp([OWNER_USER, SECOND_USER]);
  try {
    return await withAuthEnv({ ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1' }, async () => {
      const temp = tempDirectory();
      try { return await run({ provider, temp }); }
      finally { temp.cleanup(); }
    });
  } finally {
    await provider.close();
  }
}

async function prepareSecondAccount({ runtime, app, request }) {
  const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w288_second';
  const userId = 'u_w288_second';
  const workspaceId = 'w_w288_second';
  const projectId = 'p_w288_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, ownerRow.tenant_id, 'W288 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, ownerRow.tenant_id, SECOND_USER.email, 'W288 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W288 Second Workspace');
  runtime.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(projectId, workspaceId, 'W288 Second Project', 'greenfield', 'active');
  await linkIdentity(runtime, userId, SECOND_USER.sub, 'w288-characterization-link-second');
  const otherSession = await signIn(app, { params: { test_user: '1' } });
  const me = await request(otherSession.cookie, 'GET', '/api/v1/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.signedIn, true);
  assert.equal(me.body.isInstanceOwner, false, 'the second account is an active non-owner principal');
  return { accountId: me.body.principal.accountId, userId, workspaceId, projectId, cookie: otherSession.cookie };
}

async function createProject(request, cookie, workspaceId, name) {
  const created = await request(cookie, 'POST', '/api/v1/projects', { name, workspaceId });
  assert.equal(created.status, 201, `project create failed: ${created.text.slice(0, 300)}`);
  return created.body.project;
}

async function createPrompt(request, cookie, projectId, body = {}) {
  const created = await request(cookie, 'POST', '/api/v1/prompts', {
    projectId, promptText: body.promptText ?? 'synthetic prompt', ...body,
  });
  assert.equal(created.status, 201, `prompt create failed: ${created.text.slice(0, 300)}`);
  return created.body;
}

async function createGoal(request, cookie, projectId, body = {}) {
  const created = await request(cookie, 'POST', '/api/v1/goals', {
    projectId, title: body.title ?? 'Characterization goal', objective: body.objective ?? 'Objective', ...body,
  });
  assert.equal(created.status, 201, `goal create failed: ${created.text.slice(0, 300)}`);
  return created.body.goal;
}

async function addEvidenceAndVerify(request, cookie, goalId, criterionId, { verdict = 'verified', title = 'Evidence' } = {}) {
  const evidence = await request(cookie, 'POST', `/api/v1/goals/${goalId}/evidence`, {
    criterionId, kind: 'test', title,
  });
  assert.equal(evidence.status, 201, `evidence create failed: ${evidence.text.slice(0, 300)}`);
  const verified = await request(cookie, 'POST', `/api/v1/goals/${goalId}/verify`, {
    criterionId, evidenceId: evidence.body.evidence.id, verdict,
  });
  assert.equal(verified.status, 200, `criterion verify failed: ${verified.text.slice(0, 300)}`);
  return evidence.body.evidence;
}

const PROMPT_ROUTES = Object.freeze([
  ['POST', '/api/v1/prompts'],
  ['GET', '/api/v1/prompts'],
  ['POST', '/api/v1/prompts/missing/cancel'],
  ['PATCH', '/api/v1/prompts/missing'],
  ['GET', '/api/v1/prompts/missing/revisions'],
  ['PATCH', '/api/v1/prompts/missing/backlog'],
  ['PATCH', '/api/v1/prompts/missing/priority'],
  ['POST', '/api/v1/prompts/missing/release'],
  ['POST', '/api/v1/prompts/missing/pause'],
  ['POST', '/api/v1/prompts/missing/retry'],
  ['GET', '/api/v1/prompts/missing'],
  ['PATCH', '/api/v1/prompts/missing/queue'],
  ['DELETE', '/api/v1/prompts/missing/queue'],
  ['POST', '/api/v1/prompts/missing/queue/delete'],
  ['POST', '/api/v1/prompts/missing/queue/restore'],
  ['POST', '/api/v1/prompts/missing/send-now'],
  ['GET', '/api/v1/prompts/missing/progress'],
  ['POST', '/api/v1/prompts/missing/criteria'],
  ['GET', '/api/v1/prompts/missing/events'],
  ['POST', '/api/v1/prompts/missing/requirements'],
  ['GET', '/api/v1/prompts/missing/traceability'],
].map(([method, path]) => `${method} ${path}`));

const GOAL_ROUTES = Object.freeze([
  ['GET', '/api/v1/goals'],
  ['POST', '/api/v1/goals'],
  ['GET', '/api/v1/goals/missing'],
  ['POST', '/api/v1/goals/missing/revise'],
  ['POST', '/api/v1/goals/missing/activate'],
  ['POST', '/api/v1/goals/missing/pause'],
  ['POST', '/api/v1/goals/missing/resume'],
  ['DELETE', '/api/v1/goals/missing'],
  ['POST', '/api/v1/goals/missing/delete'],
  ['POST', '/api/v1/goals/missing/restore'],
  ['POST', '/api/v1/goals/missing/attach'],
  ['POST', '/api/v1/goals/missing/detach'],
  ['POST', '/api/v1/goals/missing/evidence'],
  ['POST', '/api/v1/goals/missing/verify'],
  ['GET', '/api/v1/goals/missing/progress'],
  ['POST', '/api/v1/goals/missing/transition'],
  ['POST', '/api/v1/goals/missing/complete'],
  ['POST', '/api/v1/goals/missing/archive'],
  ['GET', '/api/v1/goals/missing/history'],
  ['GET', '/api/v1/goals/missing/integrity'],
  ['POST', '/api/v1/goals/missing/meet-checkpoint'],
  ['POST', '/api/v1/goals/missing/approve'],
].map(([method, path]) => `${method} ${path}`));

const GOAL_TABLES = Object.freeze([
  'goals', 'goal_revisions', 'goal_dependencies', 'goal_evidence', 'goal_verifications',
  'goal_checkpoint_events', 'goal_approvals', 'goal_accepted_results', 'goal_usage',
  'goal_events', 'goal_attachments',
]);

test('V7.1 P0-01 Queue/Goals characterization: 43 authenticated route registrations, schema head 0067, cross-account denial', async () => {
  await withAuthRuntime(async (context) => {
    const { runtime, request, cookie, db, workspaceId } = context;

    // The exact route manifest is part of the transport contract. 21 prompt
    // registrations (including both delete aliases) + 22 Goal registrations.
    assert.equal(PROMPT_ROUTES.length, 21);
    assert.equal(GOAL_ROUTES.length, 22);
    assert.equal(new Set([...PROMPT_ROUTES, ...GOAL_ROUTES]).size, 43);

    // Signed-out probes hit the real central auth gate before any handler.
    for (const entry of [...PROMPT_ROUTES, ...GOAL_ROUTES]) {
      const [method, path] = entry.split(' ');
      const denied = await request(null, method, path);
      assert.equal(denied.status, 401, `${entry} must require a live session`);
      assert.equal(denied.body.code, 'auth/not-signed-in', `${entry} auth code`);
    }

    const migrations = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((row) => row.version);
    assert.equal(migrations.length, 70, 'all 70 migrations are applied to the temp SQLite file');
    assert.equal(migrations.at(-1), '0071_v8_marketplace_favorites_collections');
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((row) => row.name);
    for (const table of [...GOAL_TABLES, 'prompt_runs', 'prompt_revisions', 'workforce_settings', 'audit_events']) {
      assert.ok(tables.includes(table), `persisted table ${table} exists`);
    }

    const project = await createProject(request, cookie, workspaceId, 'Characterization ownership');
    const prompt = await createPrompt(request, cookie, project.id, {
      promptText: 'owner-only prompt', priority: 'high', commandId: 'w288-owner-create',
    });
    const goal = await createGoal(request, cookie, project.id, {
      title: 'Owner-only goal', objective: 'Prove cross-account denial',
      acceptanceCriteria: [{ id: 'crit_owner', text: 'owned by the owner', weight: 1 }],
    });
    assert.equal(goal.ownerUserId, runtime.bootstrap.owner.id);
    assert.equal(goal.state, 'draft');

    const second = await prepareSecondAccount(context);
    assert.notEqual(second.accountId, runtime.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(runtime.bootstrap.owner.id).id);

    // Collection access is filtered, not widened.
    let denied = await request(second.cookie, 'GET', '/api/v1/goals');
    assert.equal(denied.status, 200);
    assert.deepEqual(denied.body.items, []);
    assert.equal(denied.body.total, 0);

    // Direct resource reads/mutations are denied with authz/not-found, the
    // same non-disclosing answer as a missing id.
    const denials = [
      ['GET', `/api/v1/goals/${goal.id}`, undefined],
      ['GET', `/api/v1/prompts/${prompt.id}`, undefined],
      ['GET', `/api/v1/prompts?projectId=${project.id}`, undefined],
      ['PATCH', `/api/v1/prompts/${prompt.id}/queue`, { projectId: project.id, expectedRevision: 1, promptText: 'stolen' }],
      ['POST', `/api/v1/prompts/${prompt.id}/send-now`, { projectId: project.id }],
      ['POST', `/api/v1/goals/${goal.id}/pause`, { reason: 'stolen' }],
      ['DELETE', `/api/v1/goals/${goal.id}`, { reason: 'stolen' }],
      ['POST', '/api/v1/goals', { projectId: project.id, title: 'foreign', objective: 'foreign' }],
      ['POST', '/api/v1/prompts', { projectId: project.id, promptText: 'foreign' }],
    ];
    for (const [method, path, body] of denials) {
      denied = await request(second.cookie, method, path, body);
      assert.equal(denied.status, 404,
        `${method} ${path} must be denied for the second account: ${denied.text.slice(0, 200)}`);
      assert.equal(denied.body.code, 'authz/not-found', `${method} ${path} code`);
    }
    // The forged collection create is denied at the owning project.
    const foreignGoalCreate = await request(second.cookie, 'POST', '/api/v1/goals', {
      projectId: project.id, title: 'foreign', objective: 'foreign',
    });
    assert.equal(foreignGoalCreate.status, 404);
    assert.equal(foreignGoalCreate.body.code, 'authz/not-found');

    // No denial mutated the owner's rows, audit trail or goal count.
    const promptRow = db.prepare('SELECT prompt_text, status, version, metadata_json FROM prompt_runs WHERE id = ?').get(prompt.id);
    assert.equal(promptRow.prompt_text, 'owner-only prompt');
    assert.equal(promptRow.status, 'queued');
    assert.equal(promptRow.version, 1);
    assert.equal(JSON.parse(promptRow.metadata_json).commandId, 'w288-owner-create');
    const goalRow = db.prepare('SELECT state, current_revision FROM goals WHERE id = ?').get(goal.id);
    assert.deepEqual({ state: goalRow.state, current_revision: goalRow.current_revision }, { state: 'draft', current_revision: 1 });
    assert.equal(db.prepare('SELECT COUNT(*) c FROM goals').get().c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?').get(project.id).c, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM goal_events WHERE goal_id = ?').get(goal.id).c, 1);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE prompt_text IN ('foreign', 'stolen')").get().c, 0);

    // The owner still sees their own rows after every denied attempt.
    const ownerGoal = await request(cookie, 'GET', `/api/v1/goals/${goal.id}`);
    assert.equal(ownerGoal.status, 200);
    assert.equal(ownerGoal.body.goal.state, 'draft');
    const ownerPrompt = await request(cookie, 'GET', `/api/v1/prompts/${prompt.id}?projectId=${project.id}`);
    assert.equal(ownerPrompt.status, 200);
    assert.equal(ownerPrompt.body.status, 'queued');
    assert.equal(existsSync(context.temp.dbPath), true, 'the temp SQLite file is a real file');
  });
});

test('V7.1 P0-01 Queue characterization: create/idempotency, priority ordering, pause/release/retry, edit revision + command replay, tombstone/Undo', async () => {
  await withAuthRuntime(async ({ request, cookie, workspaceId, db }) => {
    const project = await createProject(request, cookie, workspaceId, 'Queue characterization');
    const list = async () => (await request(cookie, 'GET', `/api/v1/prompts?projectId=${project.id}&limit=500`)).body;

    // Validation happens before any write.
    const noText = await request(cookie, 'POST', '/api/v1/prompts', { projectId: project.id });
    assert.equal(noText.status, 400);
    assert.match(noText.body.error, /prompt is required/);
    const noProject = await request(cookie, 'POST', '/api/v1/prompts', { promptText: 'x' });
    assert.equal(noProject.status, 400);
    assert.match(noProject.body.error, /projectId is required/);
    const noListProject = await request(cookie, 'GET', '/api/v1/prompts');
    assert.equal(noListProject.status, 400);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ?').get(project.id).c, 0);

    const p1 = await createPrompt(request, cookie, project.id, { promptText: 'p1 original', priority: 'low' });
    const p2 = await createPrompt(request, cookie, project.id, { promptText: 'p2', priority: 'medium' });
    const p3 = await createPrompt(request, cookie, project.id, { promptText: 'p3', priority: 'high' });
    assert.deepEqual([p1.position, p2.position, p3.position], [1, 2, 3], 'position is the durable insertion ordinal');
    let listed = await list();
    assert.equal(listed.total, 3);
    assert.equal(listed.queued, 3);
    assert.equal(listed.waiting, 0);
    assert.equal(listed.running, 0);
    assert.deepEqual(listed.runs.map((row) => row.id), [p1.id, p2.id, p3.id], 'asc presentation order within a page');
    assert.deepEqual(listed.runs.map((row) => row.queuePosition), [3, 2, 1]);

    // Create idempotency is per project + commandId, replays 200, conflicts 409.
    const idem = await request(cookie, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'idempotent prompt', commandId: 'w288-create-idem',
    });
    assert.equal(idem.status, 201);
    const idemReplay = await request(cookie, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'idempotent prompt', commandId: 'w288-create-idem',
    });
    assert.equal(idemReplay.status, 200);
    assert.equal(idemReplay.body.idempotent, true);
    assert.equal(idemReplay.body.id, idem.body.id);
    const idemConflict = await request(cookie, 'POST', '/api/v1/prompts', {
      projectId: project.id, promptText: 'different prompt', commandId: 'w288-create-idem',
    });
    assert.equal(idemConflict.status, 409);
    assert.equal(idemConflict.body.code, 'queue/command-conflict');
    assert.equal(db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE project_id = ? AND prompt_text = 'idempotent prompt'").get(project.id).c, 1);

    // Priority is mutable and immediately re-ranks the visible queue.
    const priority = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/priority`, { projectId: project.id, priority: 'critical' });
    assert.equal(priority.status, 200);
    assert.deepEqual(priority.body, { id: p1.id, priority: 'critical' });
    assert.equal((await request(cookie, 'GET', `/api/v1/prompts/${p1.id}?projectId=${project.id}`)).body.queuePosition, 1);
    const badPriority = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/priority`, { projectId: project.id, priority: 'urgent' });
    assert.equal(badPriority.status, 400);

    // Pause/release are queue-state operations, not running-prompt operations.
    let moved = await request(cookie, 'POST', `/api/v1/prompts/${p2.id}/pause`, { projectId: project.id });
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.body, { id: p2.id, status: 'waiting' });
    let detail = await request(cookie, 'GET', `/api/v1/prompts/${p2.id}?projectId=${project.id}`);
    assert.equal(detail.body.status, 'waiting');
    assert.equal(detail.body.queuePosition, null);
    moved = await request(cookie, 'POST', `/api/v1/prompts/${p2.id}/pause`, { projectId: project.id });
    assert.equal(moved.status, 409, 'pausing a non-queued prompt is refused');
    moved = await request(cookie, 'POST', `/api/v1/prompts/${p2.id}/release`, { projectId: project.id });
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.body, { id: p2.id, status: 'queued' });
    moved = await request(cookie, 'POST', `/api/v1/prompts/${p1.id}/release`, { projectId: project.id });
    assert.equal(moved.status, 409, 'releasing a queued prompt needs force=1');

    // Inline edit is optimistic-concurrency protected and records the old row.
    detail = await request(cookie, 'GET', `/api/v1/prompts/${p1.id}?projectId=${project.id}`);
    const p1Version = Number(detail.body.version);
    const edit = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, {
      projectId: project.id, expectedRevision: p1Version, promptText: 'p1 edited', title: 'P1 title',
    });
    assert.equal(edit.status, 200, edit.text.slice(0, 300));
    assert.equal(edit.body.changed, true);
    assert.equal(edit.body.version, p1Version + 1);
    assert.equal(edit.body.expectedRevision, p1Version);
    assert.deepEqual(edit.body.prompt, {
      id: p1.id, promptText: 'p1 edited', title: 'P1 title', status: 'queued',
      version: p1Version + 1, updatedAt: edit.body.prompt.updatedAt,
    });
    assert.equal(db.prepare('SELECT prompt_text, title, version FROM prompt_runs WHERE id = ?').get(p1.id).prompt_text, 'p1 edited');
    const oldRevision = db.prepare('SELECT version, prompt_text, title FROM prompt_revisions WHERE prompt_id = ? ORDER BY version ASC').all(p1.id);
    assert.equal(oldRevision.length, 1);
    assert.deepEqual({ version: oldRevision[0].version, prompt_text: oldRevision[0].prompt_text }, { version: p1Version, prompt_text: 'p1 original' });
    const revisions = await request(cookie, 'GET', `/api/v1/prompts/${p1.id}/revisions?projectId=${project.id}`);
    assert.equal(revisions.status, 200);
    assert.equal(Array.isArray(revisions.body.revisions), true);
    assert.equal(revisions.body.revisions.length, 1);

    const missingRevision = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, { projectId: project.id, promptText: 'x' });
    assert.equal(missingRevision.status, 400);
    assert.equal(missingRevision.body.code, 'queue/revision-required');
    const noChanges = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, { projectId: project.id, expectedRevision: p1Version + 1 });
    assert.equal(noChanges.status, 400);
    assert.equal(noChanges.body.code, 'queue/no-changes');
    const stale = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, {
      projectId: project.id, expectedRevision: p1Version, promptText: 'stale edit',
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'queue/revision-conflict');
    assert.equal(stale.body.currentRevision, p1Version + 1);
    assert.equal(stale.body.expectedRevision, p1Version);

    // Delivery-only idempotency ledger: a matching replay returns the saved
    // response; the same commandId for a different payload is a 409.
    const editCommand = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, {
      projectId: project.id, expectedRevision: p1Version + 1, promptText: 'p1 idempotent edit', commandId: 'w288-edit-idem',
    });
    assert.equal(editCommand.status, 200);
    const editReplay = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, {
      projectId: project.id, expectedRevision: p1Version + 1, promptText: 'p1 idempotent edit', commandId: 'w288-edit-idem',
    });
    assert.equal(editReplay.status, 200);
    assert.equal(editReplay.body.idempotent, true);
    assert.equal(editReplay.body.version, editCommand.body.version);
    const editConflict = await request(cookie, 'PATCH', `/api/v1/prompts/${p1.id}/queue`, {
      projectId: project.id, expectedRevision: editCommand.body.version, promptText: 'other payload', commandId: 'w288-edit-idem',
    });
    assert.equal(editConflict.status, 409);
    assert.equal(editConflict.body.code, 'queue/command-conflict');
    assert.equal(db.prepare('SELECT version FROM prompt_runs WHERE id = ?').get(p1.id).version, editCommand.body.version);
    const ledger = db.prepare("SELECT value_json FROM workforce_settings WHERE key = 'v65q:w288-edit-idem'").get();
    assert.ok(ledger, 'the queue command ledger lives in the existing workforce_settings KV table');
    assert.equal(JSON.parse(ledger.value_json).kind, 'queue.edit');

    // A same-revision race has exactly one winner; the loser sees 409.
    const race = await createPrompt(request, cookie, project.id, { promptText: 'race base' });
    const [raceA, raceB] = await Promise.all([
      request(cookie, 'PATCH', `/api/v1/prompts/${race.id}/queue`, { projectId: project.id, expectedRevision: 1, promptText: 'race A' }),
      request(cookie, 'PATCH', `/api/v1/prompts/${race.id}/queue`, { projectId: project.id, expectedRevision: 1, promptText: 'race B' }),
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    assert.deepEqual(raceStatuses, [200, 409]);
    const raceWinner = raceA.status === 200 ? raceA : raceB;
    const raceLoser = raceA.status === 409 ? raceA : raceB;
    assert.equal(raceLoser.body.code, 'queue/revision-conflict');
    assert.equal(raceLoser.body.currentRevision, 2);
    assert.equal(db.prepare('SELECT version, prompt_text FROM prompt_runs WHERE id = ?').get(race.id).version, 2);
    assert.equal(db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(race.id).prompt_text, raceWinner.body.prompt.promptText);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(race.id).c, 1);

    // Delete = durable tombstone; hidden from the default list, visible with
    // includeDeleted=1. Undo only works inside the window and with the token.
    const deleted = await request(cookie, 'DELETE', `/api/v1/prompts/${p3.id}/queue`, {
      projectId: project.id, expectedRevision: 1, reason: 'characterization delete',
    });
    assert.equal(deleted.status, 200, deleted.text.slice(0, 300));
    assert.equal(deleted.body.deleted, true);
    assert.equal(deleted.body.promptId, p3.id);
    assert.equal(deleted.body.version, 2);
    assert.equal(deleted.body.tombstone.priorStatus, 'queued');
    assert.equal(deleted.body.tombstone.priorPriority, 'high');
    assert.equal(deleted.body.tombstone.priorPosition, 3);
    assert.equal(deleted.body.undoToken, deleted.body.tombstone.id);
    assert.equal(deleted.body.undoWindowMs, 120_000);
    assert.equal(Date.parse(deleted.body.tombstone.expiresAt) - Date.parse(deleted.body.tombstone.deletedAt), 120_000);
    assert.equal(deleted.body.remainingOrder.includes(p3.id), false);
    const tombRow = db.prepare('SELECT status, cancel_requested, cancel_reason, completed_at, version, metadata_json FROM prompt_runs WHERE id = ?').get(p3.id);
    assert.equal(tombRow.status, 'cancelled');
    assert.equal(tombRow.cancel_requested, 1);
    assert.equal(tombRow.cancel_reason, 'queue_deleted');
    assert.ok(tombRow.completed_at);
    assert.equal(tombRow.version, 2);
    const tombMeta = JSON.parse(tombRow.metadata_json);
    assert.equal(tombMeta.tombstone.id, deleted.body.undoToken);
    assert.equal(tombMeta.tombstone.priorStatus, 'queued');

    listed = await list();
    assert.equal(listed.runs.some((row) => row.id === p3.id), false);
    assert.equal(listed.runs.some((row) => row.tombstoned === true), false);
    const all = await request(cookie, 'GET', `/api/v1/prompts?projectId=${project.id}&limit=500&includeDeleted=1`);
    assert.equal(all.body.runs.filter((row) => row.tombstoned === true).length, 1);
    assert.equal(all.body.runs.find((row) => row.id === p3.id).tombstone.id, deleted.body.undoToken);

    const deleteAgain = await request(cookie, 'DELETE', `/api/v1/prompts/${p3.id}/queue`, { projectId: project.id, expectedRevision: 2 });
    assert.equal(deleteAgain.status, 409);
    assert.equal(deleteAgain.body.code, 'queue/deleted');
    const editDeleted = await request(cookie, 'PATCH', `/api/v1/prompts/${p3.id}/queue`, { projectId: project.id, expectedRevision: 2, promptText: 'x' });
    assert.equal(editDeleted.status, 409);
    assert.equal(editDeleted.body.code, 'queue/deleted');
    const wrongToken = await request(cookie, 'POST', `/api/v1/prompts/${p3.id}/queue/restore`, { projectId: project.id, undoToken: 'qt_wrong' });
    assert.equal(wrongToken.status, 409);
    assert.equal(wrongToken.body.code, 'queue/undo-token-mismatch');
    const restored = await request(cookie, 'POST', `/api/v1/prompts/${p3.id}/queue/restore`, {
      projectId: project.id, undoToken: deleted.body.undoToken, commandId: 'w288-restore-idem',
    });
    assert.equal(restored.status, 200, restored.text.slice(0, 300));
    assert.equal(restored.body.restored, true);
    assert.equal(restored.body.status, 'queued');
    assert.equal(restored.body.priorStatus, 'queued');
    assert.equal(restored.body.version, 3);
    const restoredReplay = await request(cookie, 'POST', `/api/v1/prompts/${p3.id}/queue/restore`, {
      projectId: project.id, undoToken: deleted.body.undoToken, commandId: 'w288-restore-idem',
    });
    assert.equal(restoredReplay.status, 200);
    assert.equal(restoredReplay.body.idempotent, true);
    const restoredRow = db.prepare('SELECT status, version, cancel_requested, cancel_reason, metadata_json FROM prompt_runs WHERE id = ?').get(p3.id);
    assert.equal(restoredRow.status, 'queued');
    assert.equal(restoredRow.version, 3);
    assert.equal(restoredRow.cancel_requested, 0);
    assert.equal(restoredRow.cancel_reason, null);
    assert.equal(JSON.parse(restoredRow.metadata_json).tombstone, undefined);
    const restoreAgain = await request(cookie, 'POST', `/api/v1/prompts/${p3.id}/queue/restore`, { projectId: project.id });
    assert.equal(restoreAgain.status, 409);
    assert.equal(restoreAgain.body.code, 'queue/not-tombstoned');

    // Deterministic expiry: persist the tombstone with a past deadline and
    // check the public 410 contract (no wall-clock sleep).
    const expires = await createPrompt(request, cookie, project.id, { promptText: 'expired undo' });
    const expired = await request(cookie, 'DELETE', `/api/v1/prompts/${expires.id}/queue`, { projectId: project.id, expectedRevision: 1 });
    assert.equal(expired.status, 200);
    db.prepare("UPDATE prompt_runs SET metadata_json = json_set(metadata_json, '$.tombstone.expiresAt', ?) WHERE id = ?")
      .run(new Date(Date.now() - 60_000).toISOString(), expires.id);
    const expiredRestore = await request(cookie, 'POST', `/api/v1/prompts/${expires.id}/queue/restore`, {
      projectId: project.id, undoToken: expired.body.undoToken,
    });
    assert.equal(expiredRestore.status, 410);
    assert.equal(expiredRestore.body.code, 'queue/undo-expired');

    // Cancel → retry resets the durable cancellation flags; a live queued row
    // and a tombstoned row are both refused by retry.
    const cancellable = await createPrompt(request, cookie, project.id, { promptText: 'cancel then retry' });
    let cancellation = await request(cookie, 'POST', `/api/v1/prompts/${cancellable.id}/cancel`, { projectId: project.id });
    assert.equal(cancellation.status, 200);
    assert.equal(cancellation.body.status, 'cancelled');
    let cancelledRow = db.prepare('SELECT status, cancel_requested, cancel_reason, completed_at FROM prompt_runs WHERE id = ?').get(cancellable.id);
    assert.equal(cancelledRow.status, 'cancelled');
    assert.equal(cancelledRow.cancel_requested, 1);
    cancellation = await request(cookie, 'POST', `/api/v1/prompts/${cancellable.id}/cancel`, { projectId: project.id });
    assert.equal(cancellation.status, 409);
    const retried = await request(cookie, 'POST', `/api/v1/prompts/${cancellable.id}/retry`, { projectId: project.id });
    assert.equal(retried.status, 200);
    assert.deepEqual(retried.body, { id: cancellable.id, status: 'queued' });
    cancelledRow = db.prepare('SELECT status, cancel_requested, cancel_reason, completed_at, error FROM prompt_runs WHERE id = ?').get(cancellable.id);
    assert.equal(cancelledRow.status, 'queued');
    assert.equal(cancelledRow.cancel_requested, 0);
    assert.equal(cancelledRow.cancel_reason, null);
    assert.equal(cancelledRow.completed_at, null);
    const retryAgain = await request(cookie, 'POST', `/api/v1/prompts/${cancellable.id}/retry`, { projectId: project.id });
    assert.equal(retryAgain.status, 409);
    const retryDeleted = await request(cookie, 'POST', `/api/v1/prompts/${expires.id}/retry`, { projectId: project.id });
    assert.equal(retryDeleted.status, 409);
    assert.equal(retryDeleted.body.code, 'queue/deleted');
  });
});

test('V7.1 P0-01 Goals characterization: Draft lifecycle, weighted verification, completion gates, revision conflict/evidence staleness, archive/delete/restore, history/integrity/audit', async () => {
  await withAuthRuntime(async ({ request, cookie, workspaceId, db, runtime }) => {
    const project = await createProject(request, cookie, workspaceId, 'Goals characterization');
    const goal = await createGoal(request, cookie, project.id, {
      title: 'Complete the lifecycle', objective: 'Prove gated completion over HTTP',
      acceptanceCriteria: [
        { id: 'crit_one', text: 'First criterion', weight: 2 },
        { id: 'crit_two', text: 'Second criterion', weight: 1 },
      ],
      checkpoints: [{ id: 'cp_review', title: 'Review the diff', required: true }],
      priority: 'high', budget: { limitUsd: 10 }, maxRounds: 5,
    });
    assert.equal(goal.state, 'draft');
    assert.equal(goal.revision.number, 1);
    assert.equal(goal.revisionCount, 1);
    assert.equal(goal.ownerUserId, runtime.bootstrap.owner.id);
    assert.equal(goal.workspaceId, workspaceId);
    assert.equal(goal.projectId, project.id);
    assert.equal(goal.progress.percent, 0);
    assert.equal(goal.dispatch.allowed, false);
    assert.equal(goal.roundGuard.maxRounds, 5);
    assert.equal(goal.roundGuard.roundsUsed, 0);

    // Invalid early transitions leave the rows untouched.
    let refused = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/complete`, { note: 'premature' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'goals/invalid-transition');
    assert.equal(refused.body.details.state, 'draft');
    const badTransition = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/transition`, { to: 'nonsense' });
    assert.equal(badTransition.status, 400);
    assert.equal(badTransition.body.code, 'goals/invalid-input');
    const draftVerifying = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/transition`, { to: 'verifying' });
    assert.equal(draftVerifying.status, 409);
    assert.equal(draftVerifying.body.code, 'goals/invalid-transition');
    assert.equal((await request(cookie, 'GET', `/api/v1/goals/${goal.id}`)).body.goal.state, 'draft');

    let moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/activate`, {});
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'active');
    assert.equal(moved.body.goal.dispatch.allowed, true);
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/transition`, { to: 'verifying', reason: 'implementation done' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'verifying');
    assert.equal(moved.body.goal.dispatch.allowed, false);

    // Weighted verification and completion gates are real refusals, never forced.
    refused = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/complete`, { note: 'premature' });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'goals/incomplete');
    assert.equal(refused.body.details.percent, 0);
    assert.deepEqual([...refused.body.details.unverified].sort(), ['crit_one', 'crit_two']);

    await addEvidenceAndVerify(request, cookie, goal.id, 'crit_one');
    refused = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/complete`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'goals/incomplete');
    assert.equal(refused.body.details.percent, 66.67, 'weight 2/3 is measured, not rounded to done');
    assert.deepEqual(refused.body.details.unverified, ['crit_two']);

    await addEvidenceAndVerify(request, cookie, goal.id, 'crit_two');
    refused = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/complete`, {});
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'goals/checkpoint-unmet');
    assert.deepEqual(refused.body.details.checkpoints, ['cp_review']);
    assert.equal((await request(cookie, 'GET', `/api/v1/goals/${goal.id}`)).body.goal.state, 'verifying');

    const unknownCheckpoint = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/meet-checkpoint`, { checkpointId: 'cp_missing' });
    assert.equal(unknownCheckpoint.status, 400);
    assert.equal(unknownCheckpoint.body.code, 'goals/unknown-checkpoint');
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/meet-checkpoint`, { checkpointId: 'cp_review' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.checkpoints.find((item) => item.id === 'cp_review').met, true);
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/complete`, { note: 'verified evidence accepted' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'completed');
    assert.equal(moved.body.goal.isDone, true);
    assert.equal(moved.body.goal.stateReason, 'verified evidence accepted');
    assert.ok(moved.body.goal.completedAt);

    const afterDone = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/transition`, { to: 'active' });
    assert.equal(afterDone.status, 409);
    assert.equal(afterDone.body.code, 'goals/invalid-transition');

    let history = await request(cookie, 'GET', `/api/v1/goals/${goal.id}/history`);
    assert.equal(history.status, 200);
    assert.equal(history.body.revisions.length, 1);
    assert.equal(history.body.revisions[0].version, 1);
    const types = history.body.events.map((event) => event.type);
    for (const type of ['created', 'activated', 'state_changed', 'evidence_added', 'criterion_verified', 'checkpoint_met', 'completed']) {
      assert.ok(types.includes(type), `goal history contains ${type}`);
    }
    assert.equal(history.body.events.at(-1).type, 'completed');
    const integrity = await request(cookie, 'GET', `/api/v1/goals/${goal.id}/integrity`);
    assert.equal(integrity.status, 200);
    assert.equal(integrity.body.ok, true);
    assert.deepEqual(integrity.body.errors, []);
    assert.equal(integrity.body.revisionCount, 1);
    const audit = db.prepare("SELECT payload_json, user_id FROM audit_events WHERE action = 'goal.completed'").all();
    assert.equal(audit.length, 1, 'the goal event is mirrored into the global audit_events table');
    assert.equal(audit[0].user_id, runtime.bootstrap.owner.id);
    assert.equal(JSON.parse(audit[0].payload_json).goalId, goal.id);

    // Immediate pause freezes dispatch for an active goal; resume re-runs the
    // preflight and returns it to active (a goal without checkpoints so the
    // required-checkpoint gate has nothing unmet).
    const pauseGoal = await createGoal(request, cookie, project.id, {
      title: 'Pause resume goal', objective: 'Prove pause freezes and resume revalidates',
      acceptanceCriteria: [{ id: 'pz1', text: 'criterion', weight: 1 }],
    });
    moved = await request(cookie, 'POST', `/api/v1/goals/${pauseGoal.id}/activate`, {});
    assert.equal(moved.status, 200);
    moved = await request(cookie, 'POST', `/api/v1/goals/${pauseGoal.id}/pause`, { reason: 'hold' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'paused');
    assert.equal(moved.body.goal.dispatch.allowed, false);
    assert.equal(moved.body.heldPromptCount, 0);
    moved = await request(cookie, 'POST', `/api/v1/goals/${pauseGoal.id}/resume`, {});
    assert.equal(moved.status, 200, moved.text.slice(0, 300));
    assert.equal(moved.body.goal.state, 'active');
    assert.equal(moved.body.releasedPromptCount, 0);
    moved = await request(cookie, 'POST', `/api/v1/goals/${pauseGoal.id}/pause`, { reason: 'leave paused' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'paused');

    // Hard delete is refused; soft delete freezes the goal and preserves history.
    const hardDelete = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/delete`, { hard: true });
    assert.equal(hardDelete.status, 400);
    assert.equal(hardDelete.body.code, 'goals/hard-delete-forbidden');

    // Archive freezes dispatch. In auth mode the central resource gate treats
    // an archived goal as inactive, so the restore route answers 403
    // authz/resource-archived before the GoalService restore handler can run.
    // This is current behaviour (NOT an endorsement) and is recorded here so
    // the extraction cannot silently change the transport contract.
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/archive`, { reason: 'keep for history' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'archived');
    assert.equal(moved.body.goal.dispatch.allowed, false);
    assert.ok(moved.body.goal.archivedAt);
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/restore`, {});
    assert.equal(moved.status, 403);
    assert.equal(moved.body.code, 'authz/resource-archived');
    assert.equal(db.prepare('SELECT state FROM goals WHERE id = ?').get(goal.id).state, 'archived');

    // Soft delete on a separate active goal is allowed and detaches history
    // views; auth-mode restore is refused by the same central resource gate.
    const softDeleteGoal = await createGoal(request, cookie, project.id, {
      title: 'Soft delete goal', objective: 'Prove delete is a soft delete',
      acceptanceCriteria: [{ id: 'sd1', text: 'criterion', weight: 1 }],
    });
    await request(cookie, 'POST', `/api/v1/goals/${softDeleteGoal.id}/activate`, {});
    moved = await request(cookie, 'DELETE', `/api/v1/goals/${softDeleteGoal.id}`, { reason: 'soft delete characterization' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'deleted');
    assert.ok(moved.body.goal.deletedAt);
    assert.equal(moved.body.goal.deleteReason, 'soft delete characterization');
    assert.equal(moved.body.goal.dispatch.allowed, false);
    moved = await request(cookie, 'POST', `/api/v1/goals/${softDeleteGoal.id}/restore`, {});
    assert.equal(moved.status, 403);
    assert.equal(moved.body.code, 'authz/resource-archived');
    assert.equal(db.prepare('SELECT state FROM goals WHERE id = ?').get(softDeleteGoal.id).state, 'deleted');

    // Immutable revisions: stale expectedRevision conflict, no-change refusal,
    // and a same-revision race with exactly one winner.
    const revGoal = await createGoal(request, cookie, project.id, {
      title: 'Revision goal', objective: 'Prove immutable revisions',
      acceptanceCriteria: [{ id: 'rc1', text: 'Revision criterion', weight: 1 }],
    });
    await request(cookie, 'POST', `/api/v1/goals/${revGoal.id}/activate`, {});
    let revised = await request(cookie, 'POST', `/api/v1/goals/${revGoal.id}/revise`, {
      expectedRevision: 1, changes: { title: 'Revision goal v2', priority: 'critical' }, summary: 'first revision',
    });
    assert.equal(revised.status, 200, revised.text.slice(0, 300));
    assert.equal(revised.body.goal.revision.number, 2);
    assert.equal(revised.body.goal.revisionCount, 2);
    assert.equal(revised.body.goal.title, 'Revision goal v2');
    assert.equal(revised.body.goal.priority, 'critical');
    const stale = await request(cookie, 'POST', `/api/v1/goals/${revGoal.id}/revise`, {
      expectedRevision: 1, changes: { title: 'lost update' },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'goals/conflict');
    assert.equal(stale.body.details.currentRevision, 2);
    assert.equal(stale.body.details.expectedRevision, 1);
    const noGoalChange = await request(cookie, 'POST', `/api/v1/goals/${revGoal.id}/revise`, {
      expectedRevision: 2, changes: { title: 'Revision goal v2' },
    });
    assert.equal(noGoalChange.status, 409);
    assert.equal(noGoalChange.body.code, 'goals/no-changes');
    history = await request(cookie, 'GET', `/api/v1/goals/${revGoal.id}/history`);
    assert.equal(history.body.revisions.length, 2);
    assert.equal(history.body.revisions[0].content.title, 'Revision goal');
    assert.equal(history.body.revisions[1].content.title, 'Revision goal v2');
    assert.equal(history.body.revisions[1].prevHash, history.body.revisions[0].contentHash);
    assert.equal((await request(cookie, 'GET', `/api/v1/goals/${revGoal.id}/integrity`)).body.ok, true);

    const raceGoal = await createGoal(request, cookie, project.id, {
      title: 'Race goal', objective: 'Two writers, one revision',
      acceptanceCriteria: [{ id: 'race_c1', text: 'criterion', weight: 1 }],
    });
    await request(cookie, 'POST', `/api/v1/goals/${raceGoal.id}/activate`, {});
    const [raceA, raceB] = await Promise.all([
      request(cookie, 'POST', `/api/v1/goals/${raceGoal.id}/revise`, { expectedRevision: 1, changes: { title: 'Race A' } }),
      request(cookie, 'POST', `/api/v1/goals/${raceGoal.id}/revise`, { expectedRevision: 1, changes: { title: 'Race B' } }),
    ]);
    assert.deepEqual([raceA.status, raceB.status].sort((a, b) => a - b), [200, 409]);
    const raceLoser = raceA.status === 409 ? raceA : raceB;
    assert.equal(raceLoser.body.code, 'goals/conflict');
    assert.equal(raceLoser.body.details.currentRevision, 2);
    const raceHistory = await request(cookie, 'GET', `/api/v1/goals/${raceGoal.id}/history`);
    assert.equal(raceHistory.body.revisions.length, 2);
    assert.equal((await request(cookie, 'GET', `/api/v1/goals/${raceGoal.id}`)).body.goal.revision.number, 2);

    // Revision of an accepted criterion invalidates the prior verdict; old
    // evidence cannot be replayed against the new criterion hash.
    const evidenceGoal = await createGoal(request, cookie, project.id, {
      title: 'Stale evidence goal', objective: 'Criterion edits invalidate verification',
      acceptanceCriteria: [{ id: 'ec1', text: 'Original criterion', weight: 1 }],
    });
    await request(cookie, 'POST', `/api/v1/goals/${evidenceGoal.id}/activate`, {});
    const oldEvidence = await addEvidenceAndVerify(request, cookie, evidenceGoal.id, 'ec1');
    assert.equal((await request(cookie, 'GET', `/api/v1/goals/${evidenceGoal.id}`)).body.goal.progress.percent, 100);
    revised = await request(cookie, 'POST', `/api/v1/goals/${evidenceGoal.id}/revise`, {
      expectedRevision: 1, changes: {
        acceptanceCriteria: [{ id: 'ec1', text: 'Changed criterion', weight: 1 }],
      },
    });
    assert.equal(revised.status, 200, revised.text.slice(0, 300));
    assert.equal(revised.body.goal.revision.number, 2);
    assert.equal(revised.body.goal.progress.percent, 0, 'verified weight is reset when the criterion definition changes');
    assert.equal(revised.body.goal.progress.criteriaVerified, 0);
    const staleEvidence = await request(cookie, 'POST', `/api/v1/goals/${evidenceGoal.id}/verify`, {
      criterionId: 'ec1', evidenceId: oldEvidence.id,
    });
    assert.equal(staleEvidence.status, 409);
    assert.equal(staleEvidence.body.code, 'goals/evidence-mismatch');
    assert.equal((await request(cookie, 'GET', `/api/v1/goals/${evidenceGoal.id}/integrity`)).body.ok, true);
  });
});

test('V7.1 P0-01 Queue↔Goals characterization: pause/resume/detach holds, archive/delete attachment semantics, send-now real claim ahead of higher-priority queued work, and goal round consumption', async () => {
  await withAuthRuntime(async ({ request, cookie, db, scheduler, control, workspaceId }) => {
    const project = await createProject(request, cookie, workspaceId, 'Queue + Goals interaction');
    const goal = await createGoal(request, cookie, project.id, {
      title: 'Hold and round goal', objective: 'Prove queue hold/flush and bounded dispatch',
      acceptanceCriteria: [{ id: 'gc1', text: 'Measured outcome', weight: 1 }], maxRounds: 1,
    });
    let moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/activate`, {});
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'active');

    // Two queued prompts attach to the active goal; high is first in priority order.
    const high = await createPrompt(request, cookie, project.id, {
      promptText: 'high priority queued prompt', priority: 'high', goalId: goal.id,
    });
    const low = await createPrompt(request, cookie, project.id, {
      promptText: 'low priority queued prompt', priority: 'low', goalId: goal.id,
    });
    assert.equal(high.status, 'queued');
    assert.equal(low.status, 'queued');
    let detail = await request(cookie, 'GET', `/api/v1/prompts/${high.id}?projectId=${project.id}`);
    assert.equal(detail.body.goalId, goal.id);
    assert.equal(detail.body.goalTitle, 'Hold and round goal');
    assert.equal(detail.body.goalState, 'active');
    assert.deepEqual(detail.body.goals.map((entry) => entry.id), [goal.id]);
    let attach = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/attach`, { promptRunId: high.id });
    assert.equal(attach.status, 200);
    assert.equal(attach.body.duplicate, true, 'attaching the same prompt again is idempotent');
    assert.equal(attach.body.goal.attachments.filter((entry) => entry.detachedAt === null).length, 2);

    // Pause freezes the goal and moves every attached queued prompt to waiting.
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/pause`, { reason: 'owner hold' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'paused');
    assert.equal(moved.body.goal.dispatch.allowed, false);
    assert.equal(moved.body.heldPromptCount, 2);
    for (const prompt of [high, low]) {
      const row = db.prepare('SELECT status, metadata_json FROM prompt_runs WHERE id = ?').get(prompt.id);
      assert.equal(row.status, 'waiting');
      const meta = JSON.parse(row.metadata_json);
      assert.equal(typeof meta.goalHold[goal.id], 'object');
    }
    detail = await request(cookie, 'GET', `/api/v1/prompts/${high.id}?projectId=${project.id}`);
    assert.equal(detail.body.status, 'waiting');
    assert.equal(detail.body.queuePosition, null);
    assert.ok(detail.body.blockedReasons.some((reason) => reason.code === 'goal_paused'));
    let refused = await request(cookie, 'POST', `/api/v1/prompts/${high.id}/release`, { projectId: project.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'queue/blocked');
    assert.ok(refused.body.reasons.some((reason) => reason.code === 'goal_paused'));

    // A prompt created with goalId while paused starts waiting (create-time hold).
    const whilePaused = await createPrompt(request, cookie, project.id, {
      promptText: 'created while goal paused', goalId: goal.id,
    });
    assert.equal(whilePaused.status, 'waiting');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(whilePaused.id).status, 'waiting');

    scheduler.started = true; // documented harness seam; no timer is running with autoStartScheduler:false
    refused = await request(cookie, 'POST', `/api/v1/prompts/${high.id}/send-now`, { projectId: project.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'queue/blocked');
    assert.ok(refused.body.reasons.some((reason) => reason.code === 'goal_paused'));
    scheduler.started = false; // no queued work may be picked up before the hold/resume checks finish

    // Resume re-checks and releases all held prompts exactly once.
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/resume`, {});
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'active');
    assert.equal(moved.body.releasedPromptCount, 3);
    for (const prompt of [high, low, whilePaused]) {
      assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'queued');
    }

    // Pause again, detach one prompt: only that prompt is released; the goal
    // stays Paused and the other two remain waiting.
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/pause`, { reason: 'second hold' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.heldPromptCount, 3);
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/detach`, { promptRunId: high.id });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'paused');
    assert.equal(moved.body.releasedPromptCount, 1);
    assert.equal(moved.body.detached.length, 1);
    assert.ok(moved.body.detached[0].detachedAt);
    detail = await request(cookie, 'GET', `/api/v1/prompts/${high.id}?projectId=${project.id}`);
    assert.equal(detail.body.status, 'queued');
    assert.equal(detail.body.goalId, null);
    assert.deepEqual(detail.body.goals, []);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(low.id).status, 'waiting');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(whilePaused.id).status, 'waiting');
    moved = await request(cookie, 'POST', `/api/v1/goals/${goal.id}/resume`, {});
    assert.equal(moved.status, 200);
    assert.equal(moved.body.releasedPromptCount, 2);

    // Send-now claims the selected medium-priority prompt even though the
    // detached high-priority prompt is queued first in the visible order.
    detail = await request(cookie, 'GET', `/api/v1/prompts/${high.id}?projectId=${project.id}`);
    assert.equal(detail.body.queuePosition, 1, 'the high-priority prompt is first in the visible queue');
    const targetId = whilePaused.id;
    const before = db.prepare('SELECT priority, version FROM prompt_runs WHERE id = ?').get(targetId);
    scheduler.started = true;
    let sent = await request(cookie, 'POST', `/api/v1/prompts/${targetId}/send-now`, { projectId: project.id });
    assert.equal(sent.status, 200, sent.text.slice(0, 500));
    assert.equal(sent.body.action, 'claimed');
    assert.equal(sent.body.sent, true);
    assert.equal(sent.body.promptId, targetId);
    assert.equal(sent.body.status, 'running');
    assert.deepEqual(control.started, [targetId], 'the selected prompt was actually claimed and handed to the worker');
    const runningRow = db.prepare('SELECT status, lease_owner, priority FROM prompt_runs WHERE id = ?').get(targetId);
    assert.equal(runningRow.status, 'running');
    assert.equal(runningRow.lease_owner, scheduler.ownerId);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(high.id).status, 'queued');

    // The first claim consumed the only goal round and recorded a dispatch event.
    let goalView = await request(cookie, 'GET', `/api/v1/goals/${goal.id}`);
    assert.deepEqual(goalView.body.goal.roundGuard, { maxRounds: 1, roundsUsed: 1, remaining: 0, exhausted: true });
    assert.equal(goalView.body.goal.dispatch.reasons.some((reason) => reason.code === 'round_limit_reached'), true);
    assert.equal(db.prepare("SELECT COUNT(*) c FROM goal_events WHERE goal_id = ? AND type = 'dispatch_claimed'").get(goal.id).c, 1);

    // Busy lane refuses a plain prompt with the documented choices.
    refused = await request(cookie, 'POST', `/api/v1/prompts/${high.id}/send-now`, { projectId: project.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'queue/lane-busy');
    assert.deepEqual(refused.body.options, ['next', 'parallel', 'replace']);
    assert.deepEqual(refused.body.lane.projectRunningIds, [targetId]);

    // A goal-attached prompt is blocked by the consumed round bound before
    // lane checks, so no second worker claim is made.
    refused = await request(cookie, 'POST', `/api/v1/prompts/${low.id}/send-now`, { projectId: project.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'queue/blocked');
    assert.ok(refused.body.reasons.some((reason) => reason.code === 'round_limit_reached'));

    // A claimed/running prompt is never mutated by queue edit.
    refused = await request(cookie, 'PATCH', `/api/v1/prompts/${targetId}/queue`, {
      projectId: project.id, expectedRevision: 1, promptText: 'must not mutate running',
    });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'queue/claimed');
    assert.equal(db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(targetId).prompt_text, 'created while goal paused');

    // Pause the two remaining queued prompts so the scheduler's completion
    // kick cannot claim them on the next timer turn before their assertions.
    moved = await request(cookie, 'POST', `/api/v1/prompts/${high.id}/pause`, { projectId: project.id });
    assert.equal(moved.status, 200);
    moved = await request(cookie, 'POST', `/api/v1/prompts/${low.id}/pause`, { projectId: project.id });
    assert.equal(moved.status, 200);
    scheduler.started = false;

    // Complete the worker; send-now restores the row's display priority and
    // never leaves its transient groom metadata behind.
    control.release(targetId);
    await waitFor(() => db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(targetId).status === 'completed', { label: 'target prompt completed' });
    await waitFor(() => scheduler.active.size === 0, { label: 'scheduler active map drained' });
    const finished = db.prepare('SELECT status, priority, metadata_json FROM prompt_runs WHERE id = ?').get(targetId);
    assert.equal(finished.status, 'completed');
    assert.equal(finished.priority, before.priority, 'send-now is a temporary ordering groom, not a priority mutation');
    assert.equal(JSON.parse(finished.metadata_json).sendNowGroom, undefined);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(high.id).status, 'waiting');
    assert.deepEqual(control.started, [targetId], 'no unattached/second prompt was claimed by the idle scheduler');
    scheduler.started = true; // blockers must be checked before a claim is attempted
    refused = await request(cookie, 'POST', `/api/v1/prompts/${low.id}/send-now`, { projectId: project.id });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.code, 'queue/blocked');
    assert.ok(refused.body.reasons.some((reason) => reason.code === 'round_limit_reached'));
    scheduler.started = false;

    // Archive keeps attachments and holds the queued prompt; restore is paused,
    // and only resume releases it.
    const archiveGoal = await createGoal(request, cookie, project.id, {
      title: 'Archive hold goal', objective: 'Archive freeze then resume',
      acceptanceCriteria: [{ id: 'ac1', text: 'criterion', weight: 1 }],
    });
    await request(cookie, 'POST', `/api/v1/goals/${archiveGoal.id}/activate`, {});
    const archivePrompt = await createPrompt(request, cookie, project.id, {
      promptText: 'held by archive', goalId: archiveGoal.id,
    });
    assert.equal(archivePrompt.status, 'queued');
    moved = await request(cookie, 'POST', `/api/v1/goals/${archiveGoal.id}/archive`, { reason: 'freeze it' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'archived');
    assert.equal(moved.body.heldPromptCount, 1);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(archivePrompt.id).status, 'waiting');
    moved = await request(cookie, 'POST', `/api/v1/goals/${archiveGoal.id}/restore`, {});
    assert.equal(moved.status, 403);
    assert.equal(moved.body.code, 'authz/resource-archived');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(archivePrompt.id).status, 'waiting');
    assert.equal(db.prepare('SELECT state FROM goals WHERE id = ?').get(archiveGoal.id).state, 'archived');

    // Delete detaches the active prompt attachment and freezes the goal; the
    // prompt remains a normal queued row with no goal fields.
    const deleteGoal = await createGoal(request, cookie, project.id, {
      title: 'Delete detach goal', objective: 'Soft delete detaches prompts',
      acceptanceCriteria: [{ id: 'dc1', text: 'criterion', weight: 1 }],
    });
    await request(cookie, 'POST', `/api/v1/goals/${deleteGoal.id}/activate`, {});
    const deletePrompt = await createPrompt(request, cookie, project.id, {
      promptText: 'detached by goal delete', goalId: deleteGoal.id,
    });
    moved = await request(cookie, 'DELETE', `/api/v1/goals/${deleteGoal.id}`, { reason: 'goal gone' });
    assert.equal(moved.status, 200);
    assert.equal(moved.body.goal.state, 'deleted');
    assert.equal(moved.body.goal.dispatch.allowed, false);
    assert.deepEqual(moved.body.goal.attachments, [], 'the view exposes active attachments only after delete detaches them');
    const deletedAttachment = db.prepare('SELECT prompt_run_id, detached_at, detach_reason FROM goal_attachments WHERE goal_id = ? AND prompt_run_id = ?').get(deleteGoal.id, deletePrompt.id);
    assert.ok(deletedAttachment, 'history keeps the attachment row');
    assert.ok(deletedAttachment.detached_at);
    assert.equal(deletedAttachment.detach_reason, 'goal_deleted');
    detail = await request(cookie, 'GET', `/api/v1/prompts/${deletePrompt.id}?projectId=${project.id}`);
    assert.equal(detail.body.status, 'queued');
    assert.equal(detail.body.goalId, null);
    assert.deepEqual(detail.body.goals, []);
    const restored = await request(cookie, 'POST', `/api/v1/goals/${deleteGoal.id}/restore`, {});
    assert.equal(restored.status, 403);
    assert.equal(restored.body.code, 'authz/resource-archived');
    assert.equal(db.prepare('SELECT state FROM goals WHERE id = ?').get(deleteGoal.id).state, 'deleted');
  });
});

test('V7.1 P0-01 Draft/queue restart persistence: edited queue revision, command ledger, tombstone Undo, Draft goal and Paused goal survive reopening the same SQLite file', async () => {
  await withAuthEnvironment(async ({ provider, temp }) => {
    const createRuntime = () => createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath: temp.dbPath, dataDir: temp.dir, autoStartScheduler: false, authTestIdp: provider,
      pluginHealthTimeoutMs: 50, pluginHealthCacheTtlMs: 0, queueUndoWindowMs: 600_000,
      scheduler: {
        concurrency: 2, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000,
        heartbeatMs: 5_000, monitorMs: 10, worker: async () => ({ status: 'completed', output: 'restart fixture' }),
      },
    });
    let runtime = createRuntime();
    try {
      await linkIdentity(runtime, runtime.bootstrap.owner.id, OWNER_USER.sub, 'w288-characterization-link-restart-owner');
      let session = await signIn(runtime.app);
      let { request } = makeRequest(runtime.app);
      let listed = await request(session.cookie, 'GET', '/api/v1/workspaces');
      assert.equal(listed.status, 200);
      const project = await createProject(request, session.cookie, listed.body.workspaces[0].id, 'Restart persistence');

      // Prompt in the queue, edited once through the inline queue command with
      // a durable commandId ledger row.
      const prompt = await createPrompt(request, session.cookie, project.id, { promptText: 'restart prompt original' });
      let edited = await request(session.cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
        projectId: project.id, expectedRevision: 1, promptText: 'restart prompt edited', commandId: 'w288-restart-edit',
      });
      assert.equal(edited.status, 200);
      assert.equal(edited.body.version, 2);

      // Tombstone another prompt and keep its Undo token for after reopen.
      const tomb = await createPrompt(request, session.cookie, project.id, { promptText: 'restart tombstone' });
      const deleted = await request(session.cookie, 'DELETE', `/api/v1/prompts/${tomb.id}/queue`, {
        projectId: project.id, expectedRevision: 1, reason: 'restart undo test',
      });
      assert.equal(deleted.status, 200);

      // Draft goal and paused goal both persist with their revision/event rows.
      const draftGoal = await createGoal(request, session.cookie, project.id, {
        title: 'Draft survives restart', objective: 'Still a draft after reopen',
        acceptanceCriteria: [{ id: 'draft_c1', text: 'Draft criterion', weight: 2 }],
      });
      const pausedGoal = await createGoal(request, session.cookie, project.id, {
        title: 'Paused survives restart', objective: 'Still paused after reopen',
        acceptanceCriteria: [{ id: 'paused_c1', text: 'Paused criterion', weight: 1 }],
      });
      await request(session.cookie, 'POST', `/api/v1/goals/${pausedGoal.id}/activate`, {});
      const paused = await request(session.cookie, 'POST', `/api/v1/goals/${pausedGoal.id}/pause`, { reason: 'persist me' });
      assert.equal(paused.status, 200);
      await createPrompt(request, session.cookie, project.id, { promptText: 'held prompt', goalId: pausedGoal.id });
      const before = {
        migrations: runtime.db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c,
        goalEvents: runtime.db.prepare('SELECT COUNT(*) c FROM goal_events WHERE goal_id IN (?, ?)').get(draftGoal.id, pausedGoal.id).c,
        revisions: runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).c,
      };
      await runtime.scheduler.stop({ timeoutMs: 300 });
      runtime.db.close();
      runtime = null;

      // Reopen the SAME SQLite file with a fresh app (same loopback provider).
      runtime = createRuntime();
      session = await signIn(runtime.app);
      ({ request } = makeRequest(runtime.app));
      const migrationsAfter = runtime.db.prepare('SELECT COUNT(*) c FROM schema_migrations').get().c;
      assert.equal(migrationsAfter, 70);
      assert.equal(migrationsAfter, before.migrations);

      const afterPrompt = await request(session.cookie, 'GET', `/api/v1/prompts/${prompt.id}?projectId=${project.id}`);
      assert.equal(afterPrompt.status, 200);
      assert.equal(afterPrompt.body.status, 'queued');
      assert.equal(afterPrompt.body.version, 2);
      assert.equal(afterPrompt.body.prompt_text, 'restart prompt edited');
      const afterRevisions = await request(session.cookie, 'GET', `/api/v1/prompts/${prompt.id}/revisions?projectId=${project.id}`);
      assert.equal(afterRevisions.body.revisions.length, 1, `prompt revisions survive restart`);
      assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM prompt_revisions WHERE prompt_id = ?').get(prompt.id).c, before.revisions);

      // The queue-edit commandId replay is still delivered from the persisted
      // workforce_settings ledger after the restart.
      const replay = await request(session.cookie, 'PATCH', `/api/v1/prompts/${prompt.id}/queue`, {
        projectId: project.id, expectedRevision: 1, promptText: 'restart prompt edited', commandId: 'w288-restart-edit',
      });
      assert.equal(replay.status, 200);
      assert.equal(replay.body.idempotent, true);
      assert.equal(replay.body.version, 2);

      // Tombstone + Undo token survive the restart and restore the prompt.
      const tombAfter = await request(session.cookie, 'GET', `/api/v1/prompts/${tomb.id}?projectId=${project.id}`);
      assert.equal(tombAfter.status, 200);
      assert.equal(tombAfter.body.status, 'cancelled');
      assert.equal(tombAfter.body.tombstoned, true);
      const restored = await request(session.cookie, 'POST', `/api/v1/prompts/${tomb.id}/queue/restore`, {
        projectId: project.id, undoToken: deleted.body.undoToken, commandId: 'w288-restart-restore',
      });
      assert.equal(restored.status, 200);
      assert.equal(restored.body.restored, true);
      assert.equal(restored.body.status, 'queued');
      assert.equal(runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(tomb.id).status, 'queued');

      const afterDraft = await request(session.cookie, 'GET', `/api/v1/goals/${draftGoal.id}`);
      assert.equal(afterDraft.status, 200);
      assert.equal(afterDraft.body.goal.state, 'draft');
      assert.equal(afterDraft.body.goal.revision.number, 1);
      assert.equal(afterDraft.body.goal.acceptanceCriteria[0].text, 'Draft criterion');
      const afterPaused = await request(session.cookie, 'GET', `/api/v1/goals/${pausedGoal.id}`);
      assert.equal(afterPaused.status, 200);
      assert.equal(afterPaused.body.goal.state, 'paused');
      assert.equal(afterPaused.body.goal.dispatch.allowed, false);
      assert.equal(afterPaused.body.goal.stateReason, 'persist me');
      const eventsAfter = runtime.db.prepare('SELECT COUNT(*) c FROM goal_events WHERE goal_id IN (?, ?)').get(draftGoal.id, pausedGoal.id).c;
      assert.equal(eventsAfter, before.goalEvents, 'goal events persist across restart');
      const heldRow = runtime.db.prepare("SELECT status FROM prompt_runs WHERE project_id = ? AND prompt_text = 'held prompt'").get(project.id);
      assert.equal(heldRow.status, 'waiting', 'a prompt held by a paused goal is still waiting after restart');
      const integrity = await request(session.cookie, 'GET', `/api/v1/goals/${draftGoal.id}/integrity`);
      assert.equal(integrity.body.ok, true);
    } finally {
      if (runtime) {
        try { await runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* test cleanup */ }
        try { runtime.db.close(); } catch { /* already closed */ }
      }
    }
  });
});

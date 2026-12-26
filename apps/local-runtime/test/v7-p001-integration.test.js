// IMM-02 legacy compatibility: these tests exercise pre-existing lifecycle delivery that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';

// W787 legacy compatibility: this file also exercises the pre-existing UNGATED
// local merge path. The Local CI merge gate is governed by default; this explicit
// compat opt-out applies to this legacy acceptance fixture only.
process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE = 'compat';

// V7.1 P0-01 / P0-05 — real local lifecycle -> integration queue adapter.
//
// Every test uses a temp SQLite file through all 70 migrations, temp git
// repositories and clones with the REAL git binary, the gated loopback test
// IdP for the owner (and a second non-owner account), a DETERMINISTIC LOCAL
// FAKE MODEL driving the real LocalCodingAgent tool loop, and REAL `node --test`
// child commands for both the lifecycle evidence and the combined integration
// checks. No external git hosting, push, PR, provider or network is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { observeArtifact } from '../src/lifecycleEvidence.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------
const BASELINE_FEATURE = 'export function double(x) { return x; }\n';
const CORRECT_FEATURE = 'export function double(x) { return x * 2; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 4, 'double(2) must be 4');",
  "assert.equal(double(-3), -6);",
  "console.log('feature-tests ok');",
  '',
].join('\n');
const JOINT_FEATURE = 'export function value() { return 2; }\n';
const JOINT_BASELINE = 'export function value() { return 1; }\n';
const TEST_A = [
  "import assert from 'node:assert/strict';",
  "import { value } from './feature.mjs';",
  "assert.equal(value(), 1, 'value() must stay 1');",
  '',
].join('\n');
const TEST_B = [
  "import assert from 'node:assert/strict';",
  "import { value } from './feature.mjs';",
  "assert.equal(value(), 2, 'value() must be 2');",
  '',
].join('\n');
const DRIFT_FEATURE = 'export function double(x) { return x * 10; }\n';
const DRIFT_TEST = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 20, 'double(2) must be 20');",
  '',
].join('\n');
const SECRET_MARKER = 'W268_SYNTHETIC_SECRET_MARKER_do_not_commit_5e1c';
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------
// Loopback test IdP helpers (same gated flow as the other V7.1 tests)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w268int.apps.googleusercontent.com';
const CLIENT_SECRET = 'w268-integration-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43175/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-2681', email: 'w268-owner@example.invalid', email_verified: true, name: 'W268 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-2682', email: 'w268-second@example.invalid', email_verified: true, name: 'W268 Second' });
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined, SHALL_TEST_ONLY_IDP: undefined,
});
async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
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
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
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
async function signIn(app, { params = {} } = {}) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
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
  return { cookie: `shall_web_session=${session.value}` };
}
async function linkIdentity(runtime, { subject, ownerUserId, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w268-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w268-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w268-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w268_second';
  const userId = 'u_w268_second_owner';
  const workspaceId = 'w_w268_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W268 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w268-second@example.invalid', 'W268 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W268 Second Workspace');
  return { orgId, userId, workspaceId };
}

// ---------------------------------------------------------------------------
// Request / git / runtime helpers
// ---------------------------------------------------------------------------
async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}
function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}
function gitStatus(dir) {
  return execFileSync('git', ['-C', dir, 'status', '--porcelain=v1'], { encoding: 'utf8' });
}
function worktreeCount(dir) {
  return git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length;
}

/** Temp git repository with a clean baseline commit (main checked out, user config local). */
function makeRepo(label, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), `shall-w268-repo-${label}-`));
  const defaults = {
    'package.json': JSON.stringify({ name: `w268-${label}`, private: true, type: 'module', scripts: { test: 'node --test test.mjs' } }),
    'feature.mjs': BASELINE_FEATURE,
    ...files,
  };
  for (const [name, content] of Object.entries(defaults)) {
    writeFileSync(join(dir, name), content);
  }
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'w268@shall.invalid']);
  git(dir, ['config', 'user.name', 'W268 Fixture']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'fixture baseline']);
  return dir;
}
function cloneRepo(source, label) {
  const root = mkdtempSync(join(tmpdir(), `shall-w268-clone-${label}-`));
  const dir = join(root, 'repo');
  execFileSync('git', ['clone', '-q', source, dir], { encoding: 'utf8' });
  git(dir, ['config', 'user.email', 'w268@shall.invalid']);
  git(dir, ['config', 'user.name', 'W268 Fixture']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  return dir;
}

const writeStep = (path, content) => ({ tool: 'write_file', args: { path, content } });
const runStep = (argv) => ({ tool: 'run_command', args: { argv } });
const finishStep = (summary) => ({ tool: 'finish', args: { summary } });

/** Deterministic local fake model: scripted JSON tool calls only (no provider). */
function makeScriptedModel({ calls = [], scenarios }) {
  return async ({ messages, chat }) => {
    calls.push({ chat: Boolean(chat) });
    if (chat) return 'unexpected conversational model call';
    const firstUser = messages.find((message) => message.role === 'user')?.content ?? '';
    const scenario = scenarios.find((entry) => firstUser.includes(entry.match));
    assert.ok(scenario, `scripted model has no scenario for prompt: ${firstUser.slice(0, 120)}`);
    const step = messages.filter((message) => message.role === 'assistant').length;
    return JSON.stringify(scenario.steps[Math.min(step, scenario.steps.length - 1)]);
  };
}

function openRuntime({ dir, provider, model, extra = {} }) {
  const runtime = createApp({
    dbPath: join(dir, 'lifecycle.db'), dataDir: dir, autoStartScheduler: false,
    ...localAIAdmissionTestOptions(['qwen3-coder:30b']), // W876: synthetic trusted evidence/telemetry for the allowed local coding fixture
    v7Now: () => Date.now(), v7HostResourceFacts: () => ({}),
    authTestIdp: provider, v7LifecycleLeaseMs: 10 * 60 * 1000,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 10000, monitorMs: 20 },
    codingModelCall: model,
    ...extra,
  });
  runtime.db.prepare("INSERT OR IGNORE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w268_local','ollama','qwen3-coder:30b','Qwen','active')").run();
  return runtime;
}
async function closeRuntime(runtime) {
  if (!runtime) return;
  try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* already stopped */ }
  try { runtime.db.close(); } catch { /* closed */ }
}
async function startAndIdle(runtime, timeoutMs = 20_000) {
  runtime.scheduler.start();
  const idle = await runtime.scheduler.whenIdle({ timeoutMs });
  assert.equal(idle, true, 'the existing prompt scheduler did not become idle');
  await runtime.scheduler.stop({ timeoutMs: 2000 });
}
async function createProject(runtime, name, headers, repoPath) {
  const r = await request(runtime.app, 'POST', '/api/v1/projects', { name, workspaceId: runtime.bootstrap.workspaceId, repoPath }, headers);
  assert.equal(r.status, 201, `project create failed: ${JSON.stringify(r.body)}`);
  return r.body.project.id;
}
async function getRun(runtime, headers, runId) {
  const r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, headers);
  assert.equal(r.status, 200, `get run failed: ${JSON.stringify(r.body)}`);
  return r.body;
}
function planBody(projectId, { title, correlationId, goal, instructions, criteria, role = 'backend-engineer', identity = 'engineer-1' }) {
  return {
    projectId, title, correlationId,
    goal: { id: `goal-${correlationId}`, revision: 'g1', statement: goal },
    tasks: [{ id: 'task-impl', title, instructions, role, identity, acceptanceCriteria: criteria }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 0,
  };
}
/**
 * Drive one lifecycle run through the REAL owner routes + existing scheduler
 * (LocalCodingAgent scripted local model + deterministic local review) to
 * ready_for_integration. Returns the run id and view.
 */
async function lifecycleToReady(runtime, headers, body) {
  let r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', body, headers);
  assert.equal(r.status, 201, `create failed: ${JSON.stringify(r.body)}`);
  const runId = r.body.runId;
  r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
    expectedRevision: r.body.revision, confirm: true, commandId: `w268-run-${runId}`,
  }, headers);
  assert.equal(r.status, 200, `run failed: ${JSON.stringify(r.body)}`);
  await startAndIdle(runtime);
  let view = await getRun(runtime, headers, runId);
  assert.equal(view.status, 'executing', JSON.stringify({ block: view.blockReason, t: view.tasks.map((t) => t.status) }));
  r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
    expectedRevision: view.revision, commandId: `w268-review-${runId}`,
  }, headers);
  assert.equal(r.status, 200, `advance failed: ${JSON.stringify(r.body)}`);
  await startAndIdle(runtime);
  view = await getRun(runtime, headers, runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify({
    block: view.blockReason, review: view.reviewState?.lastResult, events: view.events.slice(-6).map((e) => e.type),
  }));
  return { runId, view };
}
async function withOwnerEnv(provider, label, body) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  const dir = mkdtempSync(join(tmpdir(), `shall-w268-${label}-`));
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, () => body({ dir }));
  } finally {
    if (saved === undefined) delete process.env.NODE_TEST_CONTEXT; else process.env.NODE_TEST_CONTEXT = saved;
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
const ownerHeadersFor = (owner) => ({ cookie: owner.cookie });

// ---------------------------------------------------------------------------
// 1. Positive real lifecycle -> enqueue -> guards -> integrate -> delivered
// ---------------------------------------------------------------------------
test('V7.1 P0-01/P0-05: real lifecycle evidence builds a candidate commit, owner-only enqueue/integrate claims a single writer, refuses dirty target + stale token, runs real combined checks on a disposable worktree, updates the target branch ref only after verification, records delivered, is idempotent once and never pushes', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv(provider, 'positive', async ({ dir }) => {
      const workspaceRepo = makeRepo('positive-ws', { 'feature.mjs': BASELINE_FEATURE });
      const targetRepo = cloneRepo(workspaceRepo, 'positive-target');
      const baseSha = git(targetRepo, ['rev-parse', 'refs/heads/main']);
      const workspaceBase = git(workspaceRepo, ['rev-parse', 'HEAD']);
      assert.equal(baseSha, workspaceBase);
      const calls = [];
      const model = makeScriptedModel({
        calls,
        scenarios: [{
          match: 'MARKER-W268-POSITIVE',
          steps: [
            writeStep('feature.mjs', CORRECT_FEATURE),
            writeStep('test.mjs', TEST_JS),
            runStep(['node', '--test', 'test.mjs']),
            finishStep('Implemented double().'),
          ],
        }],
      });
      const runtime = openRuntime({ dir, provider, model });
      try {
        const { app, db } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w268-link-second' });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const headers = ownerHeadersFor(owner);
        const projectId = await createProject(runtime, 'W268 positive integration', headers, workspaceRepo);

        // Objective evidence is produced by the real LocalCodingAgent tool loop
        // with a scripted local fake model; secret-like files are excluded.
        writeFileSync(join(workspaceRepo, '.env'), `W268_ENV_SECRET=${SECRET_MARKER}\n`);
        writeFileSync(join(workspaceRepo, 'memo.txt'), `password: ${SECRET_MARKER}\n`);
        const plan = planBody(projectId, {
          title: 'Add double() helper (integration positive)',
          correlationId: 'corr-w268-positive',
          goal: 'MARKER-W268-POSITIVE add double() that passes the real acceptance test and matches the accepted artifact hash',
          instructions: 'Create feature.mjs exporting double(x) and test.mjs; run node --test test.mjs.',
          criteria: [
            { id: 'crit-artifact', statement: 'feature.mjs matches accepted SHA-256', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(CORRECT_FEATURE) } },
            { id: 'crit-tests', statement: 'feature tests exit 0', verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
          ],
        });
        let created = await request(app, 'POST', '/api/v1/v7/lifecycle/runs', plan, headers);
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const runId = created.body.runId;

        // Auth gate: signed-out 401, signed-in non-owner 403 on integration routes.
        assert.equal((await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`)).status, 401);
        assert.equal((await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, { cookie: other.cookie })).status, 403);
        assert.equal((await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main' }, { cookie: other.cookie })).status, 403);
        assert.equal((await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'x', token: 1 }, { cookie: other.cookie })).status, 403);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha, 'non-owner attempts changed nothing');

        // not-ready run cannot be enqueued
        const early = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main' }, headers);
        assert.equal(early.status, 409, JSON.stringify(early.body));
        assert.equal(early.body.code, 'integration/run-not-ready');

        // Run the real lifecycle to ready_for_integration (scripted local model).
        let r = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
          expectedRevision: created.body.revision, confirm: true, commandId: 'w268-positive-run',
        }, headers);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        await startAndIdle(runtime);
        let view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'executing');
        assert.ok(view.tasks[0].attemptArtifacts, 'latest attempt artifact evidence was retained for integration');
        assert.deepEqual(view.tasks[0].attemptArtifacts.artifacts.map((a) => a.name).sort(), ['feature.mjs', 'test.mjs']);
        assert.equal(view.tasks[0].attemptArtifacts.artifacts.find((a) => a.name === 'feature.mjs').sha256, sha256(CORRECT_FEATURE));
        r = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
          expectedRevision: view.revision, commandId: 'w268-positive-advance',
        }, headers);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        await startAndIdle(runtime);
        view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'ready_for_integration', JSON.stringify({ block: view.blockReason, review: view.reviewState?.lastResult }));
        assert.equal(calls.some((call) => call.chat === true), false, 'review is the deterministic local acceptance check, not a chat claim');

        // Secret files are in the workspace git status but were never artifact evidence.
        assert.equal(JSON.stringify(view.tasks[0].attemptArtifacts).includes(SECRET_MARKER), false);
        assert.ok(gitStatus(workspaceRepo).includes('.env'));
        assert.ok(gitStatus(workspaceRepo).includes('memo.txt'));

        // Tampered workspace bytes are refused (reviewed artifact hash mismatch).
        writeFileSync(join(workspaceRepo, 'feature.mjs'), 'export function double(x) { return 123; }\n');
        let refused = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-a' }, headers);
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.code, 'integration/artifact-mismatch');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(targetRepo), 1);
        writeFileSync(join(workspaceRepo, 'feature.mjs'), CORRECT_FEATURE);

        // An extra non-secret workspace change not covered by evidence is refused.
        writeFileSync(join(workspaceRepo, 'extra-unreviewed.txt'), 'not in the reviewed evidence\n');
        refused = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-a' }, headers);
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.code, 'integration/workspace-drift');
        rmSync(join(workspaceRepo, 'extra-unreviewed.txt'));
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha);

        // Enqueue succeeds: candidate commit built in the target repo, exact base SHA.
        let enqueued = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-a' }, headers);
        assert.equal(enqueued.status, 200, JSON.stringify(enqueued.body));
        const token1 = enqueued.body.ownershipToken;
        assert.equal(token1, 1);
        assert.equal(enqueued.body.integrationStatus, undefined);
        assert.equal(enqueued.body.candidate.status, 'queued');
        assert.equal(enqueued.body.candidate.baseSha, baseSha);
        assert.equal(enqueued.body.binding.baseSha, baseSha);
        assert.match(enqueued.body.binding.candidateSha, /^[0-9a-f]{40}$/);
        assert.notEqual(enqueued.body.binding.candidateSha, baseSha);
        assert.deepEqual(enqueued.body.binding.changedFiles, ['feature.mjs', 'test.mjs']);
        assert.equal(enqueued.body.lease.token, 1);
        assert.equal(enqueued.body.lease.writerId, 'writer-a');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha, 'enqueue never moves the target ref');
        assert.equal(git(workspaceRepo, ['rev-parse', 'HEAD']), baseSha, 'workspace HEAD untouched by candidate build');
        assert.equal(worktreeCount(targetRepo), 1, 'disposable candidate worktree removed');
        const candidateTree = git(targetRepo, ['ls-tree', '-r', '--name-only', enqueued.body.binding.candidateSha]).split('\n');
        assert.deepEqual(candidateTree.sort(), ['feature.mjs', 'package.json', 'test.mjs']);
        assert.equal(candidateTree.includes('.env'), false);
        assert.equal(candidateTree.includes('memo.txt'), false);
        // The lifecycle run is NOT delivered yet.
        view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'ready_for_integration');
        assert.equal(view.delivery, null);
        assert.equal(view.integration.candidateId, enqueued.body.binding.candidateId);

        // Repeating enqueue is idempotent and does not acquire a new token.
        const enqueueAgain = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-a' }, headers);
        assert.equal(enqueueAgain.status, 200, JSON.stringify(enqueueAgain.body));
        assert.equal(enqueueAgain.body.idempotent, true);
        assert.equal(enqueueAgain.body.ownershipToken, token1);

        // Once enqueued, editing the plan would invalidate the reviewed candidate:
        // it is refused (the integration binding is immutable).
        const editAfterEnqueue = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/plan`, {
          expectedRevision: enqueueAgain.body.revision, title: 'edit must be refused after enqueue',
        }, headers);
        assert.equal(editAfterEnqueue.status, 409, JSON.stringify(editAfterEnqueue.body));
        assert.equal(editAfterEnqueue.body.code, 'lifecycle/integration-active');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha);

        // Dirty target is refused and left EXACTLY untouched (no reset/clean/checkout).
        writeFileSync(join(targetRepo, 'feature.mjs'), 'OWNER DIRTY WORK\n');
        writeFileSync(join(targetRepo, 'notes.txt'), 'owner untracked note\n');
        const dirtyBefore = gitStatus(targetRepo);
        let dirtyRefusal = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-a', token: token1 }, headers);
        assert.equal(dirtyRefusal.status, 409, JSON.stringify(dirtyRefusal.body));
        assert.equal(dirtyRefusal.body.code, 'integration/target-worktree-dirty');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(readFileSync(join(targetRepo, 'feature.mjs'), 'utf8'), 'OWNER DIRTY WORK\n');
        assert.equal(readFileSync(join(targetRepo, 'notes.txt'), 'utf8'), 'owner untracked note\n');
        assert.equal(gitStatus(targetRepo), dirtyBefore, 'dirty target worktree was preserved byte-for-byte');
        assert.equal(worktreeCount(targetRepo), 1, 'no disposable worktree was created for a dirty target');
        view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'ready_for_integration');
        assert.equal(view.integration.lastOutcome, null);
        assert.equal(view.integration.phase, 'queued');
        // Owner cleans their own tree (test setup): the adapter never did.
        git(targetRepo, ['checkout', '--', 'feature.mjs']);
        rmSync(join(targetRepo, 'notes.txt'));
        assert.equal(gitStatus(targetRepo).trim(), '');

        // Stale writer: release the lease, a second writer takes ownership (token 2),
        // then the old token is rejected without touching anything.
        let leaseRes = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/lease`, { action: 'release', writerId: 'writer-a', token: token1 }, headers);
        assert.equal(leaseRes.status, 200, JSON.stringify(leaseRes.body));
        assert.equal(leaseRes.body.ownershipToken, null);
        leaseRes = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/lease`, { action: 'acquire', writerId: 'writer-b' }, headers);
        assert.equal(leaseRes.status, 200, JSON.stringify(leaseRes.body));
        assert.equal(leaseRes.body.ownershipToken, 2);
        assert.equal(leaseRes.body.lease.token, 2);
        const stale = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-a', token: token1 }, headers);
        assert.equal(stale.status, 409, JSON.stringify(stale.body));
        assert.equal(stale.body.code, 'integration_queue/stale_writer');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(targetRepo), 1, 'stale writer never created a workspace');
        view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'ready_for_integration');

        // Integrate with the current writer token: real worktree, real checks, real ref update.
        let integrated = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-b', token: 2 }, headers);
        assert.equal(integrated.status, 200, JSON.stringify(integrated.body));
        assert.equal(integrated.body.integrationStatus, 'integrated');
        assert.equal(integrated.body.idempotent, false);
        assert.equal(integrated.body.outcome.status, 'integrated');
        assert.equal(integrated.body.outcome.baseShaBefore, baseSha);
        const integratedSha = integrated.body.integratedSha;
        assert.equal(integrated.body.outcome.integratedSha, integratedSha);
        assert.equal(integrated.body.verifiedRefSha, integratedSha);
        assert.equal(integrated.body.workspaceDisposed, true);
        assert.equal(integrated.body.runStatus, 'delivered');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(git(targetRepo, ['rev-parse', 'HEAD']), integratedSha, 'clean checkout branch fast-forwarded with the ref');
        assert.equal(git(targetRepo, ['rev-parse', 'main^']), baseSha, 'candidate was parented on the exact base SHA');
        assert.equal(readFileSync(join(targetRepo, 'feature.mjs'), 'utf8'), CORRECT_FEATURE);
        assert.equal(readFileSync(join(targetRepo, 'test.mjs'), 'utf8'), TEST_JS);
        assert.equal(existsSync(join(targetRepo, '.env')), false);
        assert.equal(existsSync(join(targetRepo, 'memo.txt')), false);
        assert.equal(gitStatus(targetRepo).trim(), '');
        assert.equal(worktreeCount(targetRepo), 1, 'integration worktree cleaned up');
        // No push: the clone's remote-tracking branch still points at the base.
        assert.equal(git(targetRepo, ['rev-parse', 'refs/remotes/origin/main']), baseSha);
        assert.equal(git(workspaceRepo, ['rev-parse', 'refs/heads/main']), baseSha, 'candidate workspace repo untouched');
        assert.equal(readFileSync(join(workspaceRepo, 'feature.mjs'), 'utf8'), CORRECT_FEATURE, 'owner workspace dirty files intact');
        assert.ok(gitStatus(workspaceRepo).includes('.env'));

        // Lifecycle reaches delivered only with the verified target ref SHA.
        view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'delivered');
        assert.equal(view.delivery.status, 'delivered');
        assert.equal(view.delivery.integratedSha, integratedSha);
        assert.equal(view.delivery.verifiedRefSha, integratedSha);
        assert.equal(view.delivery.targetRef, 'refs/heads/main');
        assert.equal(view.prDraft.integration, 'local_branch_ref_updated');
        assert.equal(view.prDraft.deliveredSha, integratedSha);
        assert.ok(view.events.some((event) => event.type === 'integration_enqueued'));
        assert.ok(view.events.some((event) => event.type === 'integration_delivered' && event.integratedSha === integratedSha));
        for (const event of view.events) assert.equal(event.correlationId, 'corr-w268-positive');
        const statusView = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(statusView.status, 200);
        assert.equal(statusView.body.status, 'delivered');
        assert.equal(statusView.body.delivery.integratedSha, integratedSha);
        assert.ok(statusView.body.events.some((event) => event.type === 'candidate_integrated'));
        assert.ok(statusView.body.events.some((event) => event.type === 'candidate_enqueued'));
        assert.ok(statusView.body.binding.checks.length >= 1);
        const beforeSecond = git(targetRepo, ['rev-list', '--count', 'refs/heads/main']);
        const revisionAfterDelivery = view.revision;

        // Idempotent repeated integrate: once only, no new commit/workspace/event.
        const again = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-b', token: 2 }, headers);
        assert.equal(again.status, 200, JSON.stringify(again.body));
        assert.equal(again.body.idempotent, true);
        assert.equal(again.body.integratedSha, integratedSha);
        assert.equal(git(targetRepo, ['rev-list', '--count', 'refs/heads/main']), beforeSecond);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(worktreeCount(targetRepo), 1);
        view = await getRun(runtime, headers, runId);
        assert.equal(view.revision, revisionAfterDelivery, 'idempotent replay wrote no lifecycle state');
        assert.equal(view.events.filter((event) => event.type === 'integration_delivered').length, 1);
        const lifecycleStatus = await request(app, 'GET', '/api/v1/v7/lifecycle/status', undefined, headers);
        assert.equal(lifecycleStatus.status, 200);
        assert.equal(lifecycleStatus.body.byStatus.delivered, 1);

        // Terminal: plan edit is refused, delivered lease is refused.
        const editAfter = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/lease`, { action: 'acquire', writerId: 'writer-c' }, headers);
        assert.equal(editAfter.status, 409);
        assert.equal(editAfter.body.code, 'integration/already-delivered');
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Two individually green lifecycle candidates can fail jointly
// ---------------------------------------------------------------------------
test('V7.1 P0-05: two individually green lifecycle candidates whose combination fails real combined checks are blocked with semantic diagnostics; the target ref stays at the first integrated commit and the second lifecycle run is not delivered', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv(provider, 'joint', async ({ dir }) => {
      const baseRepo = makeRepo('joint-base', { 'feature.mjs': JOINT_BASELINE });
      const targetRepo = cloneRepo(baseRepo, 'joint-ws-target');
      const workspaceA = cloneRepo(baseRepo, 'joint-ws-a');
      const workspaceB = cloneRepo(baseRepo, 'joint-ws-b');
      const baseSha = git(targetRepo, ['rev-parse', 'refs/heads/main']);
      assert.equal(git(workspaceA, ['rev-parse', 'HEAD']), baseSha);
      assert.equal(git(workspaceB, ['rev-parse', 'HEAD']), baseSha);
      const calls = [];
      const model = makeScriptedModel({
        calls,
        scenarios: [
          {
            match: 'MARKER-W268-JOINT-A',
            steps: [
              writeStep('test-a.mjs', TEST_A),
              runStep(['node', '--test', 'test-a.mjs']),
              finishStep('Added the value()==1 test.'),
            ],
          },
          {
            match: 'MARKER-W268-JOINT-B',
            steps: [
              writeStep('feature.mjs', JOINT_FEATURE),
              writeStep('test-b.mjs', TEST_B),
              runStep(['node', '--test', 'test-b.mjs']),
              finishStep('Changed value() to 2 and added its test.'),
            ],
          },
        ],
      });
      const runtime = openRuntime({ dir, provider, model });
      try {
        const { app } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const owner = await signIn(app);
        const headers = ownerHeadersFor(owner);
        const projectA = await createProject(runtime, 'W268 joint A', headers, workspaceA);
        const projectB = await createProject(runtime, 'W268 joint B', headers, workspaceB);

        const planA = planBody(projectA, {
          title: 'Joint A: add the value()==1 test',
          correlationId: 'corr-w268-joint-a',
          goal: 'MARKER-W268-JOINT-A add test-a.mjs that asserts value() stays 1',
          instructions: 'Add test-a.mjs and run node --test test-a.mjs.',
          criteria: [
            { id: 'crit-artifact', statement: 'test-a.mjs matches accepted SHA-256', verification: { type: 'artifact_sha256', name: 'test-a.mjs', sha256: sha256(TEST_A) } },
            { id: 'crit-tests', statement: 'candidate A test passes alone', verification: { type: 'test', name: 'joint-a', command: 'node --test test-a.mjs', expectExitCode: 0 } },
          ],
        });
        const planB = planBody(projectB, {
          title: 'Joint B: change value() to 2',
          correlationId: 'corr-w268-joint-b',
          goal: 'MARKER-W268-JOINT-B change value() to 2 and add test-b.mjs for it',
          instructions: 'Change feature.mjs value() to 2, add test-b.mjs, run node --test test-b.mjs.',
          criteria: [
            { id: 'crit-artifact', statement: 'feature.mjs matches accepted SHA-256', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(JOINT_FEATURE) } },
            { id: 'crit-tests', statement: 'candidate B test passes alone', verification: { type: 'test', name: 'joint-b', command: 'node --test test-b.mjs', expectExitCode: 0 } },
          ],
        });

        // A: lifecycle -> ready -> enqueue -> integrate (individually green).
        const aReady = await lifecycleToReady(runtime, headers, planA);
        const aEnq = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${aReady.runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-joint-a' }, headers);
        assert.equal(aEnq.status, 200, JSON.stringify(aEnq.body));
        assert.equal(aEnq.body.ownershipToken, 1);
        const aInt = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${aReady.runId}/integration/integrate`, { writerId: 'writer-joint-a', token: 1 }, headers);
        assert.equal(aInt.status, 200, JSON.stringify(aInt.body));
        assert.equal(aInt.body.integrationStatus, 'integrated');
        const aSha = aInt.body.integratedSha;
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), aSha);
        assert.deepEqual(git(targetRepo, ['diff', '--name-only', baseSha, aSha]).split('\n').sort(), ['test-a.mjs']);
        assert.equal(worktreeCount(targetRepo), 1);
        // Release the writer lease after the first integration (owner action).
        const releaseA = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${aReady.runId}/integration/lease`, { action: 'release', writerId: 'writer-joint-a', token: 1 }, headers);
        assert.equal(releaseA.status, 200, JSON.stringify(releaseA.body));
        assert.equal(releaseA.body.ownershipToken, null);

        // B: lifecycle -> ready in its own clean clone of the same base; individually green.
        const bReady = await lifecycleToReady(runtime, headers, planB);
        assert.equal(bReady.view.reviewState.lastResult.verdict, 'pass');
        const bEnq = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${bReady.runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-joint-b' }, headers);
        assert.equal(bEnq.status, 200, JSON.stringify(bEnq.body));
        const bToken = bEnq.body.ownershipToken;
        assert.equal(bToken, 2);
        assert.equal(bEnq.body.candidate.status, 'queued');
        assert.equal(bEnq.body.candidate.baseSha, baseSha, 'candidate B is based on the original base');
        assert.equal(bEnq.body.candidate.needsRebase, true, 'the queue knows B must be rebased on the integrated A tip');
        assert.equal(bEnq.body.queue.baseSha, aSha);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), aSha);

        // Integrate B: rebase on A's tip, run BOTH accumulated criteria checks on
        // the exact integrated commit -> B's own test passes, A's test fails.
        const bInt = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${bReady.runId}/integration/integrate`, { writerId: 'writer-joint-b', token: bToken }, headers);
        assert.equal(bInt.status, 200, JSON.stringify(bInt.body));
        assert.equal(bInt.body.integrationStatus, 'blocked');
        assert.equal(bInt.body.outcome.status, 'blocked');
        assert.equal(bInt.body.outcome.kind, 'combined_check_failed');
        const diag = bInt.body.outcome.diagnostic;
        assert.equal(diag.code, 'combined_check_failed');
        assert.equal(diag.semantic, true);
        assert.equal(diag.combined, true);
        assert.equal(diag.targetBranchUnchanged, true);
        assert.equal(diag.ownerEditsPreserved, true);
        assert.equal(diag.baseSha, aSha);
        assert.match(diag.integratedSha, /^[0-9a-f]{40}$/);
        assert.equal(diag.checks.length, 2, 'both accumulated combined checks ran');
        const failedNames = diag.failedChecks.map((c) => c.name).sort();
        const passedNames = diag.checks.filter((c) => c.passed).map((c) => c.name).sort();
        assert.equal(failedNames.length, 1);
        assert.equal(passedNames.length, 1);
        assert.equal(failedNames[0].includes(aReady.runId), true, 'the previously integrated candidate A check is the joint failure');
        assert.equal(passedNames[0].includes(bReady.runId), true, 'candidate B own check passed');
        assert.equal(diag.reportedPass, false);
        assert.deepEqual(diag.resolution.choices.map((c) => c.id), ['owner_repair_and_requeue', 'reject_candidate', 'leave_blocked']);
        assert.equal(diag.resolution.choices.some((c) => /force|override|skip/i.test(c.id)), false);
        assert.ok(Array.isArray(diag.diagnostics) && diag.diagnostics.some((d) => d.exitCode === 1), 'real child exit codes are recorded');
        assert.equal(bInt.body.candidate.status, 'conflict');
        assert.equal(bInt.body.candidate.validation.status, 'failed');
        assert.equal(bInt.body.candidate.validation.stage, 'combined_checks');
        assert.equal(bInt.body.workspaceDisposed, true);
        assert.equal(worktreeCount(targetRepo), 1, 'worktree cleaned up after the joint failure');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), aSha, 'target ref unchanged after failed combined checks');
        assert.equal(git(targetRepo, ['rev-list', '--count', 'refs/heads/main']), '2', 'no integration commit was added to the target branch');
        assert.equal(readFileSync(join(targetRepo, 'feature.mjs'), 'utf8'), JOINT_BASELINE);
        assert.equal(existsSync(join(targetRepo, 'test-b.mjs')), false);
        assert.equal(gitStatus(targetRepo).trim(), '');
        // Lifecycle B is NOT delivered; its blocked outcome is audited.
        const bView = await getRun(runtime, headers, bReady.runId);
        assert.equal(bView.status, 'ready_for_integration');
        assert.equal(bView.delivery, null);
        assert.equal(bView.integration.lastOutcome.type, 'integration_blocked');
        assert.equal(bView.integration.lastOutcome.code, 'combined_check_failed');
        assert.ok(bView.events.some((event) => event.type === 'integration_blocked' && event.correlationId === 'corr-w268-joint-b'));
        const aView = await getRun(runtime, headers, aReady.runId);
        assert.equal(aView.status, 'delivered');
        assert.equal(aView.delivery.integratedSha, aSha);

        // Owner choice: reject keeps the target and lifecycle unchanged; requeue is explicit.
        const reject = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${bReady.runId}/integration/reject`, { reason: 'joint failure fixture' }, headers);
        assert.equal(reject.status, 200, JSON.stringify(reject.body));
        assert.equal(reject.body.candidate.status, 'rejected');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), aSha);
        const stillNotDelivered = await getRun(runtime, headers, bReady.runId);
        assert.equal(stillNotDelivered.status, 'ready_for_integration');
        const requeue = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${bReady.runId}/integration/requeue`, { reason: 'owner chooses to retry' }, headers);
        assert.equal(requeue.status, 200, JSON.stringify(requeue.body));
        assert.equal(requeue.body.candidate.status, 'queued');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), aSha);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Base drift requeues; next integrate rebases + rechecks on the new base
// ---------------------------------------------------------------------------
test('V7.1 P0-05: target base drift after enqueue requeues the candidate without moving the ref; the next integrate rebases the candidate onto the owner commit, re-runs real checks on the exact rebased commit and delivers while preserving the owner edit', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv(provider, 'drift', async ({ dir }) => {
      const workspaceRepo = makeRepo('drift-ws', { 'feature.mjs': BASELINE_FEATURE });
      const targetRepo = cloneRepo(workspaceRepo, 'drift-target');
      const baseSha = git(targetRepo, ['rev-parse', 'refs/heads/main']);
      const calls = [];
      const model = makeScriptedModel({
        calls,
        scenarios: [{
          match: 'MARKER-W268-DRIFT',
          steps: [
            writeStep('feature.mjs', DRIFT_FEATURE),
            writeStep('test.mjs', DRIFT_TEST),
            runStep(['node', '--test', 'test.mjs']),
            finishStep('Changed double() to x*10 with its test.'),
          ],
        }],
      });
      const runtime = openRuntime({ dir, provider, model });
      try {
        const { app } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const owner = await signIn(app);
        const headers = ownerHeadersFor(owner);
        const projectId = await createProject(runtime, 'W268 drift integration', headers, workspaceRepo);
        const plan = planBody(projectId, {
          title: 'Drift: double() to x*10',
          correlationId: 'corr-w268-drift',
          goal: 'MARKER-W268-DRIFT change double() to x*10 and add its real test',
          instructions: 'Change feature.mjs, add test.mjs, run node --test test.mjs.',
          criteria: [
            { id: 'crit-artifact', statement: 'feature.mjs matches accepted SHA-256', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(DRIFT_FEATURE) } },
            { id: 'crit-tests', statement: 'tests exit 0', verification: { type: 'test', name: 'drift-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
          ],
        });
        const ready = await lifecycleToReady(runtime, headers, plan);
        const enq = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${ready.runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-drift' }, headers);
        assert.equal(enq.status, 200, JSON.stringify(enq.body));
        const token = enq.body.ownershipToken;
        assert.equal(token, 1);
        const originalCandidateSha = enq.body.binding.candidateSha;
        assert.equal(enq.body.candidate.baseSha, baseSha);

        // Owner advances the target branch (a real owner commit after enqueue).
        writeFileSync(join(targetRepo, 'owner.txt'), 'owner change preserved\n');
        git(targetRepo, ['add', 'owner.txt']);
        git(targetRepo, ['commit', '-qm', 'owner advance after enqueue']);
        const ownerTip = git(targetRepo, ['rev-parse', 'refs/heads/main']);
        assert.notEqual(ownerTip, baseSha);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main^']), baseSha);

        // First integrate observes drift -> requeues, does not rebase or move ref.
        const queued = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${ready.runId}/integration/integrate`, { writerId: 'writer-drift', token }, headers);
        assert.equal(queued.status, 200, JSON.stringify(queued.body));
        assert.equal(queued.body.integrationStatus, 'requeued');
        assert.equal(queued.body.outcome.status, 'requeued');
        assert.equal(queued.body.outcome.kind, 'base_drift');
        assert.equal(queued.body.outcome.previousBaseSha, baseSha);
        assert.equal(queued.body.outcome.baseSha, ownerTip);
        assert.equal(queued.body.candidate.status, 'queued');
        assert.equal(queued.body.candidate.needsRebase, true);
        assert.equal(queued.body.candidate.attempts, 0);
        assert.equal(queued.body.candidate.candidateSha, originalCandidateSha, 'no rebase happened on the drift-requeue call');
        assert.equal(queued.body.queue.baseSha, ownerTip);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), ownerTip, 'owner commit is the untouched ref');
        assert.equal(worktreeCount(targetRepo), 1);
        let view = await getRun(runtime, headers, ready.runId);
        assert.equal(view.status, 'ready_for_integration');
        assert.equal(view.integration.lastOutcome.type, 'integration_requeued');
        assert.equal(view.integration.lastOutcome.reason, 'base_drift');
        assert.ok(view.events.some((event) => event.type === 'integration_requeued' && event.reason === 'base_drift' && event.baseSha === ownerTip));

        // Second integrate: rebase onto ownerTip, real checks on the rebased commit, deliver.
        const done = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${ready.runId}/integration/integrate`, { writerId: 'writer-drift', token }, headers);
        assert.equal(done.status, 200, JSON.stringify(done.body));
        assert.equal(done.body.integrationStatus, 'integrated');
        assert.equal(done.body.outcome.status, 'integrated');
        const rebasedCandidateSha = done.body.outcome.candidateSha;
        const integratedSha = done.body.integratedSha;
        assert.notEqual(rebasedCandidateSha, originalCandidateSha, 'a new commit was created by the real rebase');
        assert.equal(integratedSha, rebasedCandidateSha, 'fast-forward to the rebased candidate commit');
        assert.equal(done.body.outcome.baseShaBefore, ownerTip);
        assert.equal(done.body.candidate.attempts, 1, 'the first claim happened after the drift requeue');
        assert.equal(done.body.candidate.requeueCount, 1);
        assert.equal(done.body.candidate.rebases.length, 1);
        assert.equal(done.body.candidate.rebases[0].fromSha, originalCandidateSha);
        assert.equal(done.body.candidate.rebases[0].toSha, rebasedCandidateSha);
        assert.equal(done.body.candidate.rebases[0].ontoBaseSha, ownerTip);
        assert.equal(done.body.outcome.checks.length, 1);
        assert.equal(done.body.outcome.checks[0].passed, true);
        assert.equal(done.body.verifiedRefSha, integratedSha);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(git(targetRepo, ['rev-parse', 'main^']), ownerTip, 'rebased candidate parent is exactly the new owner tip');
        assert.equal(readFileSync(join(targetRepo, 'owner.txt'), 'utf8'), 'owner change preserved\n');
        assert.equal(readFileSync(join(targetRepo, 'feature.mjs'), 'utf8'), DRIFT_FEATURE);
        assert.equal(readFileSync(join(targetRepo, 'test.mjs'), 'utf8'), DRIFT_TEST);
        assert.equal(gitStatus(targetRepo).trim(), '');
        assert.equal(worktreeCount(targetRepo), 1);
        view = await getRun(runtime, headers, ready.runId);
        assert.equal(view.status, 'delivered');
        assert.equal(view.delivery.integratedSha, integratedSha);
        assert.equal(view.delivery.verifiedRefSha, integratedSha);
        const log = git(targetRepo, ['log', '--oneline', '--format=%s']);
        assert.ok(log.includes('owner advance after enqueue'));
        // No push (origin/main still at the original base).
        assert.equal(git(targetRepo, ['rev-parse', 'refs/remotes/origin/main']), baseSha);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Restart pending: persisted queue/binding + an interrupted integrating claim
// ---------------------------------------------------------------------------
test('V7.1 P0-05: integration queue state, token and an interrupted integrating claim survive a DB restart; the same writer token resumes the disposable worktree/checks exactly once and delivers the verified ref', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv(provider, 'restart', async ({ dir }) => {
      const workspaceRepo = makeRepo('restart-ws', { 'feature.mjs': BASELINE_FEATURE });
      const targetRepo = cloneRepo(workspaceRepo, 'restart-target');
      const baseSha = git(targetRepo, ['rev-parse', 'refs/heads/main']);
      const calls = [];
      const model = makeScriptedModel({
        calls,
        scenarios: [{
          match: 'MARKER-W268-RESTART',
          steps: [
            writeStep('feature.mjs', CORRECT_FEATURE),
            writeStep('test.mjs', TEST_JS),
            runStep(['node', '--test', 'test.mjs']),
            finishStep('Implemented double().'),
          ],
        }],
      });
      let runtime = openRuntime({ dir, provider, model });
      let runId;
      let token;
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        let owner = await signIn(runtime.app);
        let headers = ownerHeadersFor(owner);
        const projectId = await createProject(runtime, 'W268 restart integration', headers, workspaceRepo);
        const plan = planBody(projectId, {
          title: 'Restart: add double()',
          correlationId: 'corr-w268-restart',
          goal: 'MARKER-W268-RESTART add double() that passes the real test',
          instructions: 'Create feature.mjs and test.mjs; run node --test test.mjs.',
          criteria: [
            { id: 'crit-artifact', statement: 'feature.mjs matches accepted SHA-256', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: sha256(CORRECT_FEATURE) } },
            { id: 'crit-tests', statement: 'tests exit 0', verification: { type: 'test', name: 'restart-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
          ],
        });
        const ready = await lifecycleToReady(runtime, headers, plan);
        runId = ready.runId;
        const enq = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, { repository: targetRepo, targetBranch: 'main', writerId: 'writer-restart' }, headers);
        assert.equal(enq.status, 200, JSON.stringify(enq.body));
        token = enq.body.ownershipToken;
        assert.equal(token, 1);
      } finally {
        await closeRuntime(runtime);
      }

      // Restart #1 (queued state, lease token, binding and candidate persist).
      runtime = openRuntime({ dir, provider, model });
      try {
        let owner = await signIn(runtime.app);
        let headers = ownerHeadersFor(owner);
        let st = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(st.status, 200, JSON.stringify(st.body));
        assert.equal(st.body.status, 'ready_for_integration');
        assert.equal(st.body.candidate.status, 'queued');
        assert.equal(st.body.binding.ownershipToken, token);
        assert.equal(st.body.lease.token, token);
        assert.equal(st.body.queue.baseSha, baseSha);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha);
      } finally {
        await closeRuntime(runtime);
      }

      // Restart #2 with a deliberately crashing check runner: the claim is
      // persisted BEFORE the git side effect, so the crash leaves candidate
      // `integrating` with the same token and attempt, ref untouched.
      runtime = openRuntime({
        dir, provider, model,
        extra: { v7IntegrationRunCommand: () => { throw new Error('W268 simulated check runner crash'); } },
      });
      try {
        let owner = await signIn(runtime.app);
        let headers = ownerHeadersFor(owner);
        const crashed = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-restart', token }, headers);
        assert.equal(crashed.status, 409, JSON.stringify(crashed.body));
        assert.equal(crashed.body.code, 'integration_queue/operation_failed');
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), baseSha, 'crashed integration never moved the target ref');
        assert.equal(worktreeCount(targetRepo), 1, 'crash path still disposed the disposable worktree');
        const st = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(st.body.status, 'ready_for_integration');
        assert.equal(st.body.candidate.status, 'integrating');
        assert.equal(st.body.candidate.attempts, 1);
        assert.equal(st.body.candidate.activeAttempt.token, token);
        assert.equal(st.body.candidate.activeAttempt.writerId, 'writer-restart');
        assert.equal(st.body.integration.lastOutcome.type, 'integration_integrating');
      } finally {
        await closeRuntime(runtime);
      }

      // Restart #3 with the real command runner: the same token resumes and delivers once.
      runtime = openRuntime({ dir, provider, model });
      try {
        let owner = await signIn(runtime.app);
        let headers = ownerHeadersFor(owner);
        const st = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(st.status, 200);
        assert.equal(st.body.candidate.status, 'integrating');
        assert.equal(st.body.candidate.activeAttempt.token, token);
        const done = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-restart', token }, headers);
        assert.equal(done.status, 200, JSON.stringify(done.body));
        assert.equal(done.body.integrationStatus, 'integrated');
        assert.equal(done.body.idempotent, false);
        assert.equal(done.body.candidate.attempts, 1, 'the resumed claim kept its original attempt number');
        const integratedSha = done.body.integratedSha;
        assert.equal(done.body.verifiedRefSha, integratedSha);
        assert.equal(git(targetRepo, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(done.body.workspaceDisposed, true);
        assert.equal(worktreeCount(targetRepo), 1);
        const view = await getRun(runtime, headers, runId);
        assert.equal(view.status, 'delivered');
        assert.equal(view.delivery.integratedSha, integratedSha);
        assert.equal(view.delivery.verifiedRefSha, integratedSha);
        // Idempotent from a fresh restart as well.
        const again = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, { writerId: 'writer-restart', token }, headers);
        assert.equal(again.status, 200, JSON.stringify(again.body));
        assert.equal(again.body.idempotent, true);
        assert.equal(again.body.integratedSha, integratedSha);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

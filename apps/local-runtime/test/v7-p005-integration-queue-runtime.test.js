// IMM-02 legacy compatibility: these tests exercise pre-existing lifecycle delivery that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';

// W787 legacy compatibility: this file also exercises the pre-existing UNGATED
// local merge path. The Local CI merge gate is governed by default; this explicit
// compat opt-out applies to this legacy acceptance fixture only.
process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE = 'compat';

// SW-359 / V7.1 P0-05 — independent validation of the lifecycle -> local git
// integration queue runtime, its real queue APIs, authorization and audit.
//
// This file is validation only: it imports the product modules and drives the
// real owner routes; it edits no source. Each test creates a temp SQLite file
// through all migrations, temp bare + working git repositories, the gated
// loopback test IdP (verified owner + verified non-owner), and a deterministic
// local scripted model through the real LocalCodingAgent tool loop. Combined
// checks are real `node --test` child processes started by the adapter on a
// disposable detached worktree. No push, network, external provider or owner
// data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W876: synthetic trusted evidence/telemetry for the allowed local-model path
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import { integrationQueueDigest } from '../../../packages/shall-product/src/integrationQueue.js';

const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const SETTINGS_KEY = 'v7.lifecycle.integration.state';
const FIXTURE_MARKER = ['SYNTHETIC', 'W359', 'FIXTURE', '7f3a91'].join('_');

// ---------------------------------------------------------------------------
// Loopback IdP + verified owner/non-owner (same gated fixture flow as w268)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w359int.apps.googleusercontent.com';
const CLIENT_SECRET = 'w359-integration-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43175/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-3591', email: 'w359-owner@example.invalid', email_verified: true, name: 'W359 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-3592', email: 'w359-second@example.invalid', email_verified: true, name: 'W359 Second' });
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
      verifiedAt: new Date().toISOString(), method: 'w359-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w359-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w359-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w359_second';
  const userId = 'u_w359_second_owner';
  const workspaceId = 'w_w359_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W359 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w359-second@example.invalid', 'W359 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W359 Second Workspace');
  return { orgId, userId, workspaceId };
}

// ---------------------------------------------------------------------------
// Temp roots, real git fixtures and cleanup
// ---------------------------------------------------------------------------
function git(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
}
function gitMaybe(dir, args) {
  try {
    return { ok: true, stdout: git(dir, args) };
  } catch (error) {
    return { ok: false, stdout: String(error.stdout ?? '').trim(), stderr: String(error.stderr ?? '').trim(), status: error.status };
  }
}
function gitStatus(dir) {
  return execFileSync('git', ['-C', dir, 'status', '--porcelain=v1', '--untracked-files=all'], { encoding: 'utf8' });
}
function worktreeCount(dir) {
  return git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length;
}
function configureRepo(dir, label) {
  git(dir, ['config', 'user.email', `${label}@shall.invalid`]);
  git(dir, ['config', 'user.name', `W359 ${label}`]);
  git(dir, ['config', 'commit.gpgsign', 'false']);
}
function makeRepo(root, repos, name, files = {}) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const defaults = {
    'package.json': JSON.stringify({ name: `w359-${name}`, private: true, type: 'module', scripts: { test: 'node --test' } }),
    ...files,
  };
  for (const [file, content] of Object.entries(defaults)) writeFileSync(join(dir, file), content);
  git(dir, ['init', '-q', '-b', 'main']);
  configureRepo(dir, name);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'fixture baseline']);
  repos.add(dir);
  return dir;
}
function makeBare(root, repos, source, name) {
  const dir = join(root, name);
  execFileSync('git', ['clone', '--bare', '-q', source, dir], { encoding: 'utf8' });
  repos.add(dir);
  return dir;
}
function cloneRepo(root, repos, source, name, branch = null) {
  const dir = join(root, name);
  execFileSync('git', ['clone', '-q', source, dir], { encoding: 'utf8' });
  configureRepo(dir, name);
  if (branch) git(dir, ['checkout', '-q', '-b', branch]);
  repos.add(dir);
  return dir;
}
function cleanupRepos(repos) {
  for (const repo of repos) {
    if (!existsSync(repo)) continue;
    const listed = gitMaybe(repo, ['worktree', 'list', '--porcelain']);
    if (listed.ok) {
      for (const line of listed.stdout.split('\n')) {
        if (!line.startsWith('worktree ')) continue;
        const path = line.slice('worktree '.length).trim();
        if (!path || path === repo) continue;
        try { execFileSync('git', ['-C', repo, 'worktree', 'remove', '--force', path], { stdio: 'ignore' }); } catch { /* best effort */ }
        const parent = dirname(path);
        if (parent.includes('shall-integration-ws-') || parent.includes('shall-lc-candidate-')) {
          try { rmSync(parent, { recursive: true, force: true }); } catch { /* best effort */ }
        }
      }
      try { execFileSync('git', ['-C', repo, 'worktree', 'prune'], { stdio: 'ignore' }); } catch { /* best effort */ }
    }
  }
}
async function withTempRoot(label, run) {
  const root = mkdtempSync(join(tmpdir(), `shall-w359-${label}-`));
  const repos = new Set();
  try {
    return await run({ root, repos });
  } finally {
    cleanupRepos(repos);
    try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}
async function withOwnerEnv(label, run) {
  const saved = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    return await withTempRoot(label, async (track) => withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, () => run(track)));
  } finally {
    if (saved === undefined) delete process.env.NODE_TEST_CONTEXT; else process.env.NODE_TEST_CONTEXT = saved;
  }
}

// ---------------------------------------------------------------------------
// Request, runtime, lifecycle and deterministic model helpers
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
const writeStep = (path, content) => ({ tool: 'write_file', args: { path, content } });
const runStep = (argv) => ({ tool: 'run_command', args: { argv } });
const finishStep = (summary) => ({ tool: 'finish', args: { summary } });
function makeScriptedModel({ calls = [], scenarios }) {
  return async ({ messages, chat }) => {
    calls.push({ chat: Boolean(chat) });
    if (chat) return 'unexpected conversational model call';
    const firstUser = messages.find((message) => message.role === 'user')?.content ?? '';
    const scenario = scenarios.find((entry) => firstUser.includes(entry.match));
    assert.ok(scenario, `scripted model has no scenario for prompt: ${firstUser.slice(0, 160)}`);
    const step = messages.filter((message) => message.role === 'assistant').length;
    return JSON.stringify(scenario.steps[Math.min(step, scenario.steps.length - 1)]);
  };
}
function openRuntime({ dir, provider, model }) {
  const runtime = createApp({
    dbPath: join(dir, 'lifecycle.db'), dataDir: dir, autoStartScheduler: false,
    ...localAIAdmissionTestOptions(['qwen3-coder:30b']), // W876: synthetic trusted evidence/telemetry for the allowed local coding fixture
    v7Now: () => Date.now(), v7HostResourceFacts: () => ({}),
    authTestIdp: provider, v7LifecycleLeaseMs: 10 * 60 * 1000, v7IntegrationLeaseMs: 10 * 60 * 1000,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 10000, monitorMs: 20 },
    codingModelCall: model,
  });
  runtime.db.prepare("INSERT OR IGNORE INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w359_local','ollama','qwen3-coder:30b','Qwen','active')").run();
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
function planBody(projectId, {
  title, correlationId, goal, instructions, criteria, role = 'backend-engineer', identity = 'engineer-1',
}) {
  return {
    projectId, title, correlationId,
    goal: { id: `goal-${correlationId}`, revision: 'g1', statement: goal },
    tasks: [{ id: 'task-impl', title, instructions, role, identity, acceptanceCriteria: criteria }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 0,
  };
}
async function lifecycleToReady(runtime, headers, body) {
  let r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', body, headers);
  assert.equal(r.status, 201, `create failed: ${JSON.stringify(r.body)}`);
  const runId = r.body.runId;
  r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
    expectedRevision: r.body.revision, confirm: true, commandId: `w359-run-${runId}`,
  }, headers);
  assert.equal(r.status, 200, `run failed: ${JSON.stringify(r.body)}`);
  await startAndIdle(runtime);
  let view = await getRun(runtime, headers, runId);
  assert.equal(view.status, 'executing', JSON.stringify({ block: view.blockReason, tasks: view.tasks.map((t) => t.status) }));
  r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
    expectedRevision: view.revision, commandId: `w359-review-${runId}`,
  }, headers);
  assert.equal(r.status, 200, `advance failed: ${JSON.stringify(r.body)}`);
  await startAndIdle(runtime);
  view = await getRun(runtime, headers, runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify({
    block: view.blockReason, review: view.reviewState?.lastResult, events: view.events.slice(-6).map((e) => e.type),
  }));
  return { runId, view };
}
function artifactCriterion(id, name, content) {
  return { id, statement: `${name} matches the accepted SHA-256`, verification: { type: 'artifact_sha256', name, sha256: sha256(content) } };
}
function testCriterion(id, name, command) {
  return { id, statement: `${name} exits 0 on the exact integrated commit`, verification: { type: 'test', name, command, expectExitCode: 0 } };
}
async function enqueue(runtime, headers, runId, body) {
  return request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/enqueue`, body, headers);
}
async function integrate(runtime, headers, runId, body) {
  return request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/integrate`, body, headers);
}
async function lease(runtime, headers, runId, body) {
  return request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/lease`, body, headers);
}
async function decision(runtime, headers, runId, action, body = {}) {
  return request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/${action}`, body, headers);
}

// ---------------------------------------------------------------------------
// 1. Positive + guards: bare origin / working target / CAS main / exact SHA
// ---------------------------------------------------------------------------
test('SW-359 independent validation: owner-only enqueue/integrate CAS-delivers the exact verified commit from a disposable worktree, preserves dirty changes and audit, replays idempotently, and cannot roll back', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv('cas', async ({ root, repos }) => {
      const BASELINE = 'export function double(x) { return x; }\n';
      const CORRECT = 'export function double(x) { return x * 2; }\n';
      const TEST = [
        "import assert from 'node:assert/strict';",
        "import { double } from './feature.mjs';",
        "assert.equal(double(2), 4);",
        "assert.equal(double(-3), -6);",
        "console.log('w359-cas-tests ok');",
        '',
      ].join('\n');
      const baseRepo = makeRepo(root, repos, 'base', { 'feature.mjs': BASELINE });
      const bare = makeBare(root, repos, baseRepo, 'origin.git');
      const target = cloneRepo(root, repos, bare, 'target', 'safeguard');
      const workspace = cloneRepo(root, repos, bare, 'workspace');
      const baseSha = git(bare, ['rev-parse', 'refs/heads/main']);
      assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha);
      assert.equal(git(target, ['rev-parse', 'HEAD']), baseSha);
      assert.equal(git(target, ['branch', '--show-current']), 'safeguard');
      assert.equal(git(workspace, ['rev-parse', 'HEAD']), baseSha);
      assert.equal(git(workspace, ['branch', '--show-current']), 'main');

      const calls = [];
      const model = makeScriptedModel({
        calls,
        scenarios: [{
          match: 'MARKER-W359-CAS',
          steps: [
            writeStep('feature.mjs', CORRECT),
            writeStep('test.mjs', TEST),
            runStep(['node', '--test', 'test.mjs']),
            finishStep('Implemented and tested double().'),
          ],
        }],
      });
      const runtime = openRuntime({ dir: root, provider, model });
      try {
        const { app, db } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w359-link-second' });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const headers = { cookie: owner.cookie };
        const projectId = await createProject(runtime, 'SW-359 CAS validation', headers, workspace);

        writeFileSync(join(workspace, '.env'), `FIXTURE_ENV_VALUE=${FIXTURE_MARKER}\n`);
        writeFileSync(join(workspace, 'memo.txt'), `password: ${FIXTURE_MARKER}\n`);
        const plan = planBody(projectId, {
          title: 'SW-359 CAS integration candidate',
          correlationId: 'corr-sw359-cas',
          goal: 'MARKER-W359-CAS change double() to double its argument and add a real passing test',
          instructions: 'Edit feature.mjs and add test.mjs, then run node --test test.mjs.',
          criteria: [
            artifactCriterion('crit-feature-artifact', 'feature.mjs', CORRECT),
            artifactCriterion('crit-test-artifact', 'test.mjs', TEST),
            testCriterion('crit-test', 'feature-tests', 'node --test test.mjs'),
          ],
        });
        const ready = await lifecycleToReady(runtime, headers, plan);
        const runId = ready.runId;
        assert.equal(calls.some((call) => call.chat === true), false);
        assert.deepEqual(ready.view.tasks[0].attemptArtifacts.artifacts.map((a) => a.name).sort(), ['feature.mjs', 'test.mjs']);
        const workspaceDirtyBefore = gitStatus(workspace);
        assert.ok(workspaceDirtyBefore.includes('.env'));
        assert.ok(workspaceDirtyBefore.includes('memo.txt'));
        assert.equal(JSON.stringify(ready.view.tasks[0].attemptArtifacts).includes(FIXTURE_MARKER), false);

        // Central auth gate: signed-out 401; verified non-owner 403 on every integration route.
        assert.equal((await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`)).status, 401);
        assert.equal((await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, { cookie: other.cookie })).status, 403);
        assert.equal((await enqueue(runtime, { cookie: other.cookie }, runId, { repository: target, targetBranch: 'main' })).status, 403);
        assert.equal((await integrate(runtime, { cookie: other.cookie }, runId, { writerId: 'x', token: 1 })).status, 403);
        assert.equal((await lease(runtime, { cookie: other.cookie }, runId, { action: 'release', writerId: 'x', token: 1 })).status, 403);
        assert.equal((await decision(runtime, { cookie: other.cookie }, runId, 'reject')).status, 403);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha, 'non-owner attempts changed nothing');

        // Stale/out-of-scope workspace evidence is refused at enqueue, before any candidate ref/worktree.
        const beforeTamper = readFileSync(join(workspace, 'feature.mjs'), 'utf8');
        writeFileSync(join(workspace, 'feature.mjs'), 'export function double(x) { return 123; }\n');
        let refused = await enqueue(runtime, headers, runId, { repository: target, targetBranch: 'main', writerId: 'writer-1' });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.code, 'integration/artifact-mismatch');
        assert.equal(gitMaybe(target, ['show-ref', '--verify', '--quiet', `refs/shall-lifecycle/candidates/${runId}`]).ok, false);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(target), 1);
        writeFileSync(join(workspace, 'feature.mjs'), beforeTamper);
        writeFileSync(join(workspace, 'out-of-scope.txt'), 'not part of the reviewed attempt evidence\n');
        refused = await enqueue(runtime, headers, runId, { repository: target, targetBranch: 'main', writerId: 'writer-1' });
        assert.equal(refused.status, 409, JSON.stringify(refused.body));
        assert.equal(refused.body.code, 'integration/workspace-drift');
        assert.equal(gitMaybe(target, ['show-ref', '--verify', '--quiet', `refs/shall-lifecycle/candidates/${runId}`]).ok, false);
        rmSync(join(workspace, 'out-of-scope.txt'));
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha);

        // Real candidate verification/enqueue.
        const enqueued = await enqueue(runtime, headers, runId, { repository: target, targetBranch: 'main', writerId: 'writer-1' });
        assert.equal(enqueued.status, 200, JSON.stringify(enqueued.body));
        const token1 = enqueued.body.ownershipToken;
        const candidateSha = enqueued.body.binding.candidateSha;
        assert.equal(token1, 1);
        assert.equal(enqueued.body.idempotent, false);
        assert.equal(enqueued.body.binding.baseSha, baseSha);
        assert.equal(enqueued.body.binding.workspaceBaseSha, baseSha);
        assert.match(candidateSha, /^[0-9a-f]{40}$/);
        assert.notEqual(candidateSha, baseSha);
        assert.deepEqual(enqueued.body.binding.changedFiles, ['feature.mjs', 'test.mjs']);
        assert.equal(enqueued.body.binding.bundle.length, 2);
        assert.equal(enqueued.body.binding.bundle.find((a) => a.name === 'feature.mjs').sha256, sha256(CORRECT));
        assert.equal(enqueued.body.candidate.status, 'queued');
        assert.equal(enqueued.body.candidate.baseSha, baseSha);
        const digestAfterEnqueue = enqueued.body.queueDigest;
        assert.match(digestAfterEnqueue, /^sha256:[a-f0-9]{64}$/, 'queueDigest must be the real deterministic queue digest');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha, 'enqueue never moves the target ref');
        assert.equal(git(target, ['rev-parse', 'HEAD']), baseSha, 'checked-out safeguard branch is untouched');
        assert.equal(git(target, ['rev-parse', `refs/shall-lifecycle/candidates/${runId}`]), candidateSha);
        assert.equal(git(target, ['rev-list', '--parents', '-n', '1', candidateSha]), `${candidateSha} ${baseSha}`);
        assert.deepEqual(git(target, ['diff', '--name-only', baseSha, candidateSha]).split('\n').sort(), ['feature.mjs', 'test.mjs']);
        assert.equal(git(target, ['ls-tree', '-r', '--name-only', candidateSha]).includes('memo.txt'), false);
        assert.equal(git(target, ['ls-tree', '-r', '--name-only', candidateSha]).includes('.env'), false);
        assert.equal(worktreeCount(target), 1, 'candidate worktree was removed');
        assert.equal(gitStatus(target), '', 'target worktree remains clean');
        assert.equal(gitStatus(workspace), workspaceDirtyBefore, 'workspace dirty state was not changed by candidate construction');
        const runAfterEnqueue = await getRun(runtime, headers, runId);
        assert.equal(runAfterEnqueue.status, 'ready_for_integration');
        assert.equal(runAfterEnqueue.delivery, null);

        // Stale digest: tampering the persisted reviewed bundle hash makes integrate reject
        // before creating a worktree / claiming, and is not persisted as an attempt.
        const originalRow = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY);
        assert.ok(originalRow?.value_json);
        const tamperedDoc = JSON.parse(originalRow.value_json);
        tamperedDoc.bindings[runId].bundle[0].sha256 = 'f'.repeat(64);
        db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(tamperedDoc), SETTINGS_KEY);
        let staleDigest = await integrate(runtime, headers, runId, { writerId: 'writer-1', token: token1 });
        assert.equal(staleDigest.status, 409, JSON.stringify(staleDigest.body));
        assert.equal(staleDigest.body.code, 'integration/candidate-artifact-mismatch');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(target), 1, 'digest rejection happens before any disposable workspace exists');
        db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(originalRow.value_json, SETTINGS_KEY);

        // Real dirty owner changes are refused and preserved byte-for-byte, never reset/cleaned.
        writeFileSync(join(target, 'feature.mjs'), 'W359 OWNER DIRTY WORK — MUST SURVIVE\n');
        writeFileSync(join(target, 'owner-notes.txt'), 'W359 untracked owner note\n');
        const dirtyBefore = gitStatus(target);
        const dirty = await integrate(runtime, headers, runId, { writerId: 'writer-1', token: token1 });
        assert.equal(dirty.status, 409, JSON.stringify(dirty.body));
        assert.equal(dirty.body.code, 'integration/target-repo-dirty');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(git(target, ['rev-parse', 'HEAD']), baseSha);
        assert.equal(readFileSync(join(target, 'feature.mjs'), 'utf8'), 'W359 OWNER DIRTY WORK — MUST SURVIVE\n');
        assert.equal(readFileSync(join(target, 'owner-notes.txt'), 'utf8'), 'W359 untracked owner note\n');
        assert.equal(gitStatus(target), dirtyBefore, 'dirty target worktree preserved byte-for-byte');
        assert.equal(worktreeCount(target), 1);
        let status = await getRun(runtime, headers, runId);
        assert.equal(status.integration.phase, 'queued');
        assert.equal(status.integration.lastOutcome, null);
        git(target, ['checkout', '--', 'feature.mjs']);
        rmSync(join(target, 'owner-notes.txt'));
        assert.equal(gitStatus(target), '');

        // One writer / stale token: release token 1, acquire token 2, old token is refused.
        let leaseRes = await lease(runtime, headers, runId, { action: 'release', writerId: 'writer-1', token: token1 });
        assert.equal(leaseRes.status, 200, JSON.stringify(leaseRes.body));
        assert.equal(leaseRes.body.ownershipToken, null);
        leaseRes = await lease(runtime, headers, runId, { action: 'acquire', writerId: 'writer-2' });
        assert.equal(leaseRes.status, 200, JSON.stringify(leaseRes.body));
        assert.equal(leaseRes.body.ownershipToken, 2);
        assert.equal(leaseRes.body.lease.writerId, 'writer-2');
        const staleWriter = await integrate(runtime, headers, runId, { writerId: 'writer-1', token: token1 });
        assert.equal(staleWriter.status, 409, JSON.stringify(staleWriter.body));
        assert.equal(staleWriter.body.code, 'integration_queue/stale_writer');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(target), 1, 'stale writer did not create a workspace');
        const beforeIntegrate = await getRun(runtime, headers, runId);
        assert.equal(beforeIntegrate.integration.lastOutcome, null);

        // Integrate with current token: real checks, real ref compare-and-swap, exact SHA receipt.
        const commitCountBefore = git(target, ['rev-list', '--count', 'refs/heads/main']);
        const integrated = await integrate(runtime, headers, runId, { writerId: 'writer-2', token: 2 });
        assert.equal(integrated.status, 200, JSON.stringify(integrated.body));
        assert.equal(integrated.body.integrationStatus, 'integrated');
        assert.equal(integrated.body.idempotent, false);
        assert.equal(integrated.body.outcome.status, 'integrated');
        assert.equal(integrated.body.outcome.baseShaBefore, baseSha);
        assert.equal(integrated.body.outcome.candidateSha, candidateSha);
        const integratedSha = integrated.body.integratedSha;
        assert.match(integratedSha, /^[0-9a-f]{40}$/);
        assert.equal(integrated.body.outcome.integratedSha, integratedSha);
        assert.equal(integrated.body.verifiedRefSha, integratedSha);
        assert.equal(integrated.body.binding.candidateSha, candidateSha);
        assert.equal(integrated.body.binding.integratedSha, integratedSha);
        assert.equal(integrated.body.binding.verifiedRefSha, integratedSha);
        assert.equal(integrated.body.workspaceDisposed, true);
        assert.equal(integrated.body.runStatus, 'delivered');
        assert.equal(integrated.body.outcome.checks.length, 1);
        assert.equal(integrated.body.outcome.checks[0].passed, true);
        assert.equal(integrated.body.outcome.checks[0].name, `criterion:${runId}:task-impl:crit-test`);
        assert.equal(integrated.body.targetRef, 'refs/heads/main');

        // The branch was not checked out, so the adapter had to use atomic update-ref CAS.
        // No owner worktree/main was checked out or overwritten.
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(git(target, ['rev-parse', 'HEAD']), baseSha);
        assert.equal(git(target, ['branch', '--show-current']), 'safeguard');
        assert.equal(readFileSync(join(target, 'feature.mjs'), 'utf8'), BASELINE, 'head worktree file was not overwritten');
        assert.equal(gitStatus(target), '', 'target worktree stays clean');
        assert.equal(git(target, ['rev-list', '--parents', '-n', '1', integratedSha]), `${integratedSha} ${baseSha}`);
        assert.equal(git(target, ['rev-list', '--count', 'refs/heads/main']), String(Number(commitCountBefore) + 1));
        assert.equal(git(target, ['show', 'refs/heads/main:feature.mjs']), CORRECT.trim());
        assert.equal(git(target, ['show', 'refs/heads/main:test.mjs']), TEST.trim());
        assert.equal(git(target, ['ls-tree', '-r', '--name-only', 'refs/heads/main']).includes('.env'), false);
        assert.equal(git(target, ['ls-tree', '-r', '--name-only', 'refs/heads/main']).includes('memo.txt'), false);
        assert.equal(worktreeCount(target), 1, 'disposable integration worktree was removed');
        // No push: both the remote-tracking ref and the bare origin remain at the old commit.
        assert.equal(git(target, ['rev-parse', 'refs/remotes/origin/main']), baseSha);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha);
        // Owner workspace dirty reviewed work + secret-like files survived untouched.
        assert.equal(git(workspace, ['rev-parse', 'HEAD']), baseSha);
        assert.equal(gitStatus(workspace), workspaceDirtyBefore);
        assert.equal(readFileSync(join(workspace, 'feature.mjs'), 'utf8'), CORRECT);
        assert.equal(readFileSync(join(workspace, 'test.mjs'), 'utf8'), TEST);
        assert.equal(readFileSync(join(workspace, '.env'), 'utf8'), `FIXTURE_ENV_VALUE=${FIXTURE_MARKER}\n`);
        assert.equal(readFileSync(join(workspace, 'memo.txt'), 'utf8'), `password: ${FIXTURE_MARKER}\n`);

        // Lifecycle delivery record, audit events and queue persistence.
        const deliveredView = await getRun(runtime, headers, runId);
        assert.equal(deliveredView.status, 'delivered');
        assert.equal(deliveredView.delivery.status, 'delivered');
        assert.equal(deliveredView.delivery.integratedSha, integratedSha);
        assert.equal(deliveredView.delivery.verifiedRefSha, integratedSha);
        assert.equal(deliveredView.delivery.targetRef, 'refs/heads/main');
        assert.equal(deliveredView.delivery.repository, realpathSync(target));
        assert.deepEqual(deliveredView.delivery.checks, [{ name: `criterion:${runId}:task-impl:crit-test`, passed: true }]);
        assert.equal(deliveredView.prDraft.integration, 'local_branch_ref_updated');
        assert.equal(deliveredView.prDraft.deliveredSha, integratedSha);
        assert.ok(deliveredView.events.some((event) => event.type === 'integration_enqueued' && event.candidateId === enqueued.body.binding.candidateId));
        assert.ok(deliveredView.events.some((event) => event.type === 'integration_integrating' && event.candidateSha === candidateSha));
        const deliveredEvent = deliveredView.events.find((event) => event.type === 'integration_delivered');
        assert.ok(deliveredEvent);
        assert.equal(deliveredEvent.integratedSha, integratedSha);
        assert.equal(deliveredEvent.verifiedRefSha, integratedSha);
        assert.equal(deliveredEvent.baseSha, baseSha);
        assert.deepEqual(deliveredEvent.checks, [`criterion:${runId}:task-impl:crit-test`]);
        assert.equal(deliveredView.events.filter((event) => event.type === 'integration_delivered').length, 1);
        for (const event of deliveredView.events) assert.equal(event.correlationId, 'corr-sw359-cas');

        const statusView = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(statusView.status, 200);
        assert.equal(statusView.body.status, 'delivered');
        assert.equal(statusView.body.delivery.integratedSha, integratedSha);
        assert.equal(statusView.body.binding.candidateId, enqueued.body.binding.candidateId);
        assert.equal(statusView.body.binding.ownershipToken, 2);
        assert.equal(statusView.body.candidate.status, 'integrated');
        assert.equal(statusView.body.candidate.integrated.integratedSha, integratedSha);
        for (const type of ['writer_lease_acquired', 'candidate_enqueued', 'candidate_claimed', 'candidate_integrated', 'target_base_advanced']) {
          assert.ok(statusView.body.events.some((event) => event.type === type), `queue audit missing ${type}`);
        }
        assert.equal(statusView.body.events.find((event) => event.type === 'candidate_integrated').integratedSha, integratedSha);
        assert.ok(statusView.body.events.filter((event) => event.type === 'target_base_advanced').some((event) => event.baseSha === integratedSha && event.previousBaseSha === baseSha));
        // F2 fixed: queueDigest is the real deterministic digest of the persisted
        // queue state and changes across enqueue/integrate.
        assert.match(statusView.body.queueDigest, /^sha256:[a-f0-9]{64}$/);
        assert.notEqual(statusView.body.queueDigest, digestAfterEnqueue, 'queueDigest must change after integration');
        assert.equal(statusView.body.queueDigest, integrationQueueDigest(JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json).queue));

        const persisted = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        const persistedQueue = persisted.queue.queues[statusView.body.queue.key];
        assert.ok(persistedQueue);
        assert.equal(persistedQueue.baseSha, integratedSha);
        assert.equal(persistedQueue.candidates[enqueued.body.binding.candidateId].status, 'integrated');
        assert.ok(persistedQueue.events.some((event) => event.type === 'candidate_integrated' && event.integratedSha === integratedSha));
        assert.equal(persisted.bindings[runId].verifiedRefSha, integratedSha);
        assert.ok(persisted.targetChecks[statusView.body.queue.key].some((check) => check.name === `criterion:${runId}:task-impl:crit-test`));

        // Repeated delivery is idempotent: same verified SHA, no new commit/worktree/audit row.
        const beforeReplayCount = git(target, ['rev-list', '--count', 'refs/heads/main']);
        const revisionBeforeReplay = deliveredView.revision;
        const seqBeforeReplay = statusView.body.queue.seq;
        const again = await integrate(runtime, headers, runId, { writerId: 'writer-2', token: 2 });
        assert.equal(again.status, 200, JSON.stringify(again.body));
        assert.equal(again.body.idempotent, true);
        assert.equal(again.body.integrationStatus, 'integrated');
        assert.equal(again.body.integratedSha, integratedSha);
        assert.equal(again.body.verifiedRefSha, integratedSha);
        assert.equal(again.body.workspaceDisposed, true);
        assert.equal(git(target, ['rev-list', '--count', 'refs/heads/main']), beforeReplayCount);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(worktreeCount(target), 1);
        const afterReplay = await getRun(runtime, headers, runId);
        assert.equal(afterReplay.revision, revisionBeforeReplay, 'idempotent replay wrote no lifecycle revision');
        assert.equal(afterReplay.events.filter((event) => event.type === 'integration_delivered').length, 1);
        const statusAfterReplay = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(statusAfterReplay.body.queue.seq, seqBeforeReplay, 'idempotent replay appended no queue event');
        assert.equal(statusAfterReplay.body.queueDigest, statusView.body.queueDigest, 'queueDigest is stable across idempotent replay');

        // Reverse/rollback is unsupported by design, not silently simulated.
        for (const action of ['requeue', 'reject']) {
          const denied = await decision(runtime, headers, runId, action, { reason: 'validation attempts rollback' });
          assert.equal(denied.status, 409, JSON.stringify(denied.body));
          assert.equal(denied.body.code, 'integration/already-delivered');
        }
        const leaseAfterDelivery = await lease(runtime, headers, runId, { action: 'acquire', writerId: 'writer-3' });
        assert.equal(leaseAfterDelivery.status, 409);
        assert.equal(leaseAfterDelivery.body.code, 'integration/already-delivered');
        const noRollbackRoute = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/rollback`, { reason: 'test' }, headers);
        assert.equal(noRollbackRoute.status, 404, 'no rollback/reverse HTTP route exists');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedSha, 'delivered ref was never rewound');
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha, 'no push or reverse was sent to origin');
        assert.equal((await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, { cookie: other.cookie })).status, 403);
        assert.equal((await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`)).status, 401);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Two individually green candidates fail as a semantic combined check
// ---------------------------------------------------------------------------
test('SW-359 independent validation: a rebased individually green candidate is blocked by accumulated real combined checks (semantic conflict), target and owner edits stay unchanged, and owner decisions are audited non-destructively', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv('semantic', async ({ root, repos }) => {
      const BASE_VALUE = 'export function value() { return 1; }\n';
      const NEW_VALUE = 'export function value() { return 2; }\n';
      const TEST_A = [
        "import assert from 'node:assert/strict';",
        "import { value } from './feature.mjs';",
        "assert.equal(value(), 1, 'value() must stay 1');",
        "console.log('w359-semantic-a ok');",
        '',
      ].join('\n');
      const TEST_B = [
        "import assert from 'node:assert/strict';",
        "import { value } from './feature.mjs';",
        "assert.equal(value(), 2, 'value() must be 2');",
        "console.log('w359-semantic-b ok');",
        '',
      ].join('\n');
      const baseRepo = makeRepo(root, repos, 'value-base', { 'feature.mjs': BASE_VALUE });
      const bare = makeBare(root, repos, baseRepo, 'value-origin.git');
      const target = cloneRepo(root, repos, bare, 'value-target', 'safeguard');
      const workspaceA = cloneRepo(root, repos, bare, 'value-ws-a');
      const workspaceB = cloneRepo(root, repos, bare, 'value-ws-b');
      const baseSha = git(bare, ['rev-parse', 'refs/heads/main']);
      assert.equal(git(workspaceA, ['rev-parse', 'HEAD']), baseSha);
      assert.equal(git(workspaceB, ['rev-parse', 'HEAD']), baseSha);

      const model = makeScriptedModel({
        scenarios: [
          {
            match: 'MARKER-W359-SEMANTIC-A',
            steps: [
              writeStep('test-a.mjs', TEST_A),
              runStep(['node', '--test', 'test-a.mjs']),
              finishStep('Added the regression test asserting value() stays 1.'),
            ],
          },
          {
            match: 'MARKER-W359-SEMANTIC-B',
            steps: [
              writeStep('feature.mjs', NEW_VALUE),
              writeStep('test-b.mjs', TEST_B),
              runStep(['node', '--test', 'test-b.mjs']),
              finishStep('Changed value() to 2 and added its passing test.'),
            ],
          },
        ],
      });
      const runtime = openRuntime({ dir: root, provider, model });
      try {
        const { app, db } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const owner = await signIn(app);
        const headers = { cookie: owner.cookie };
        const projectA = await createProject(runtime, 'SW-359 semantic A', headers, workspaceA);
        const projectB = await createProject(runtime, 'SW-359 semantic B', headers, workspaceB);
        const planA = planBody(projectA, {
          title: 'SW-359 semantic conflict A — keep value()==1',
          correlationId: 'corr-sw359-semantic-a',
          goal: 'MARKER-W359-SEMANTIC-A add test-a.mjs asserting value() is 1',
          instructions: 'Create test-a.mjs and run node --test test-a.mjs.',
          criteria: [
            artifactCriterion('crit-a-artifact', 'test-a.mjs', TEST_A),
            testCriterion('crit-a-test', 'joint-a', 'node --test test-a.mjs'),
          ],
        });
        const planB = planBody(projectB, {
          title: 'SW-359 semantic conflict B — change value() to 2',
          correlationId: 'corr-sw359-semantic-b',
          goal: 'MARKER-W359-SEMANTIC-B change value() to 2 and add test-b.mjs',
          instructions: 'Change feature.mjs and add test-b.mjs, then run node --test test-b.mjs.',
          criteria: [
            artifactCriterion('crit-b-feature', 'feature.mjs', NEW_VALUE),
            artifactCriterion('crit-b-artifact', 'test-b.mjs', TEST_B),
            testCriterion('crit-b-test', 'joint-b', 'node --test test-b.mjs'),
          ],
        });

        const aReady = await lifecycleToReady(runtime, headers, planA);
        const aEnqueued = await enqueue(runtime, headers, aReady.runId, { repository: target, targetBranch: 'main', writerId: 'writer-a' });
        assert.equal(aEnqueued.status, 200, JSON.stringify(aEnqueued.body));
        assert.equal(aEnqueued.body.ownershipToken, 1);
        const aIntegrate = await integrate(runtime, headers, aReady.runId, { writerId: 'writer-a', token: 1 });
        assert.equal(aIntegrate.status, 200, JSON.stringify(aIntegrate.body));
        assert.equal(aIntegrate.body.integrationStatus, 'integrated');
        const integratedA = aIntegrate.body.integratedSha;
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedA);
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal((await lease(runtime, headers, aReady.runId, { action: 'release', writerId: 'writer-a', token: 1 })).status, 200);

        const bReady = await lifecycleToReady(runtime, headers, planB);
        const bEnqueued = await enqueue(runtime, headers, bReady.runId, { repository: target, targetBranch: 'main', writerId: 'writer-b' });
        assert.equal(bEnqueued.status, 200, JSON.stringify(bEnqueued.body));
        assert.equal(bEnqueued.body.ownershipToken, 2);
        assert.equal(bEnqueued.body.candidate.status, 'queued');
        assert.equal(bEnqueued.body.candidate.needsRebase, true);
        assert.equal(bEnqueued.body.candidate.baseSha, baseSha);
        const candidateBSha = bEnqueued.body.binding.candidateSha;
        assert.notEqual(candidateBSha, integratedA);

        const bIntegrate = await integrate(runtime, headers, bReady.runId, { writerId: 'writer-b', token: 2 });
        assert.equal(bIntegrate.status, 200, JSON.stringify(bIntegrate.body));
        assert.equal(bIntegrate.body.integrationStatus, 'blocked');
        assert.equal(bIntegrate.body.outcome.status, 'blocked');
        assert.equal(bIntegrate.body.outcome.kind, 'combined_check_failed');
        const diagnostic = bIntegrate.body.outcome.diagnostic;
        assert.equal(diagnostic.code, 'combined_check_failed');
        assert.equal(diagnostic.semantic, true);
        assert.equal(diagnostic.combined, true);
        assert.equal(diagnostic.targetBranchUnchanged, true);
        assert.equal(diagnostic.ownerEditsPreserved, true);
        assert.equal(diagnostic.reportedPass, false);
        assert.equal(diagnostic.baseSha, integratedA);
        const nameA = `criterion:${aReady.runId}:task-impl:crit-a-test`;
        const nameB = `criterion:${bReady.runId}:task-impl:crit-b-test`;
        assert.deepEqual(diagnostic.failedChecks.map((check) => check.name), [nameA]);
        assert.ok(diagnostic.checks.some((check) => check.name === nameA && check.passed === false));
        assert.ok(diagnostic.checks.some((check) => check.name === nameB && check.passed === true));
        assert.ok(diagnostic.resolution.choices.some((choice) => choice.id === 'owner_repair_and_requeue'));
        assert.ok(diagnostic.resolution.choices.some((choice) => choice.id === 'reject_candidate'));
        assert.ok(diagnostic.resolution.choices.some((choice) => choice.id === 'leave_blocked'));
        assert.equal(diagnostic.resolution.choices.some((choice) => /rollback|force|override|skip/i.test(`${choice.id} ${choice.label ?? ''}`)), false);
        assert.equal(bIntegrate.body.candidate.status, 'conflict');
        assert.equal(bIntegrate.body.workspaceDisposed, true);
        assert.equal(bIntegrate.body.cleanupError, null);

        // Target and all owner/workspace content are unchanged; no second commit exists.
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedA);
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(git(target, ['rev-parse', 'HEAD']), baseSha);
        assert.equal(git(target, ['rev-list', '--count', 'refs/heads/main']), '2');
        assert.equal(git(target, ['rev-parse', 'refs/remotes/origin/main']), baseSha);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(gitStatus(target), '');
        assert.equal(worktreeCount(target), 1);
        assert.equal(git(workspaceB, ['rev-parse', 'HEAD']), baseSha);
        assert.equal(readFileSync(join(workspaceB, 'feature.mjs'), 'utf8'), NEW_VALUE, 'workspace B reviewed change survived');
        assert.equal(readFileSync(join(workspaceB, 'test-b.mjs'), 'utf8'), TEST_B);
        assert.ok(gitStatus(workspaceB).includes('feature.mjs'));

        const bView = await getRun(runtime, headers, bReady.runId);
        assert.equal(bView.status, 'ready_for_integration');
        assert.equal(bView.delivery, null);
        assert.equal(bView.events.filter((event) => event.type === 'integration_delivered').length, 0);
        assert.equal(bView.events.filter((event) => event.type === 'integration_blocked').length, 1);
        assert.equal(bView.integration.lastOutcome.type, 'integration_blocked');
        assert.equal(bView.integration.lastOutcome.code, 'combined_check_failed');
        assert.equal(bView.integration.lastOutcome.diagnostic.semantic, true);
        assert.equal(bView.integration.lastOutcome.diagnostic.code, 'combined_check_failed');
        assert.deepEqual(bView.integration.lastOutcome.failedChecks, [nameA]);
        for (const event of bView.events) assert.equal(event.correlationId, 'corr-sw359-semantic-b');

        const bStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${bReady.runId}/integration/status`, undefined, headers);
        assert.equal(bStatus.status, 200);
        assert.equal(bStatus.body.candidate.status, 'conflict');
        assert.equal(bStatus.body.candidate.conflict.code, 'combined_check_failed');
        assert.equal(bStatus.body.candidate.conflict.semantic, true);
        assert.equal(bStatus.body.candidate.integrated, null);
        assert.deepEqual(bStatus.body.events.find((event) => event.type === 'candidate_conflict').failedChecks, [nameA]);
        const persisted = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        const persistedQueue = persisted.queue.queues[bStatus.body.queue.key];
        assert.equal(persistedQueue.baseSha, integratedA);
        assert.equal(persistedQueue.events.some((event) => event.type === 'candidate_integrated' && event.candidateId === bEnqueued.body.binding.candidateId), false);
        assert.ok(persistedQueue.events.some((event) => event.type === 'candidate_conflict' && event.code === 'combined_check_failed'));

        // Blocked candidate cannot silently retry; owner reject/requeue decisions never move the ref.
        const stillBlocked = await integrate(runtime, headers, bReady.runId, { writerId: 'writer-b', token: 2 });
        assert.equal(stillBlocked.status, 409);
        assert.equal(stillBlocked.body.code, 'integration/candidate-blocked');
        const rejected = await decision(runtime, headers, bReady.runId, 'reject', { reason: 'semantic conflict; leave A intact' });
        assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
        assert.equal(rejected.body.candidate.status, 'rejected');
        assert.equal(rejected.body.rejected, true);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedA);
        const rejectedAgain = await integrate(runtime, headers, bReady.runId, { writerId: 'writer-b', token: 2 });
        assert.equal(rejectedAgain.status, 409);
        assert.equal(rejectedAgain.body.code, 'integration/candidate-blocked');
        const requeued = await decision(runtime, headers, bReady.runId, 'requeue', { reason: 'owner requested a new attempt after repair' });
        assert.equal(requeued.status, 200, JSON.stringify(requeued.body));
        assert.equal(requeued.body.candidate.status, 'queued');
        assert.equal(requeued.body.candidate.submittedSha, candidateBSha);
        assert.equal(requeued.body.candidate.baseSha, integratedA);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedA);
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(target), 1);
        const bAfter = await getRun(runtime, headers, bReady.runId);
        assert.equal(bAfter.status, 'ready_for_integration');
        assert.equal(bAfter.delivery, null);
        assert.ok(bAfter.events.some((event) => event.type === 'integration_rejected'));
        assert.ok(bAfter.events.some((event) => event.type === 'integration_requeued' && event.ownerDecision === 'requeue'));
        for (const event of bAfter.events) assert.equal(event.correlationId, 'corr-sw359-semantic-b');
        const aAfter = await getRun(runtime, headers, aReady.runId);
        assert.equal(aAfter.status, 'delivered');
        assert.equal(aAfter.delivery.integratedSha, integratedA);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedA);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Shared-resource overlap, then base drift and a real rebase conflict
// ---------------------------------------------------------------------------
test('SW-359 independent validation: an equivalent shared-resource claim blocks an incompatible consumer without moving the ref, and an outdated candidate is requeued on owner base drift then blocked with a real rebase conflict preserving owner edits', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv('overlap', async ({ root, repos }) => {
      const BASE = "export function label() { return 'base'; }\n";
      const C_FEATURE = "export function label() { return 'C'; }\n";
      const D_FEATURE = "export function label() { return 'D'; }\n";
      const E_FEATURE = "export function label() { return 'E'; }\n";
      const OWNER_FEATURE = "export function label() { return 'OWNER'; }\n";
      const testFor = (expected, tag) => [
        "import assert from 'node:assert/strict';",
        "import { label } from './feature.mjs';",
        `assert.equal(label(), '${expected}');`,
        `console.log('w359-${tag} ok');`,
        '',
      ].join('\n');
      const TEST_C = testFor('C', 'overlap-c');
      const TEST_D = testFor('D', 'overlap-d');
      const TEST_E = testFor('E', 'overlap-e');
      const baseRepo = makeRepo(root, repos, 'overlap-base', { 'feature.mjs': BASE });
      const bare = makeBare(root, repos, baseRepo, 'overlap-origin.git');
      const target = cloneRepo(root, repos, bare, 'overlap-target', 'safeguard');
      const workspaceC = cloneRepo(root, repos, bare, 'overlap-ws-c');
      const workspaceD = cloneRepo(root, repos, bare, 'overlap-ws-d');
      const workspaceE = cloneRepo(root, repos, bare, 'overlap-ws-e');
      const baseSha = git(bare, ['rev-parse', 'refs/heads/main']);
      for (const ws of [workspaceC, workspaceD, workspaceE]) assert.equal(git(ws, ['rev-parse', 'HEAD']), baseSha);

      const model = makeScriptedModel({
        scenarios: [
          { match: 'MARKER-W359-OVERLAP-C', steps: [
            writeStep('feature.mjs', C_FEATURE), writeStep('test-c.mjs', TEST_C),
            runStep(['node', '--test', 'test-c.mjs']), finishStep('Candidate C.'),
          ] },
          { match: 'MARKER-W359-OVERLAP-D', steps: [
            writeStep('feature.mjs', D_FEATURE), writeStep('test-d.mjs', TEST_D),
            runStep(['node', '--test', 'test-d.mjs']), finishStep('Candidate D.'),
          ] },
          { match: 'MARKER-W359-OVERLAP-E', steps: [
            writeStep('feature.mjs', E_FEATURE), writeStep('test-e.mjs', TEST_E),
            runStep(['node', '--test', 'test-e.mjs']), finishStep('Candidate E.'),
          ] },
        ],
      });
      const runtime = openRuntime({ dir: root, provider, model });
      try {
        const { app, db } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const owner = await signIn(app);
        const headers = { cookie: owner.cookie };
        const projectC = await createProject(runtime, 'SW-359 overlap C', headers, workspaceC);
        const projectD = await createProject(runtime, 'SW-359 overlap D', headers, workspaceD);
        const projectE = await createProject(runtime, 'SW-359 overlap E', headers, workspaceE);
        const plan = (projectId, tag, feature, test, expectedTestFile) => planBody(projectId, {
          title: `SW-359 overlap ${tag}`,
          correlationId: `corr-sw359-overlap-${tag.toLowerCase()}`,
          goal: `MARKER-W359-OVERLAP-${tag} change label() to ${tag} and add a passing test`,
          instructions: `Change feature.mjs to ${tag}, add ${expectedTestFile}, then run node --test ${expectedTestFile}.`,
          criteria: [
            artifactCriterion(`crit-${tag}-feature`, 'feature.mjs', feature),
            artifactCriterion(`crit-${tag}-test-artifact`, expectedTestFile, test),
            testCriterion(`crit-${tag}-test`, `label-${tag}`, `node --test ${expectedTestFile}`),
          ],
        });
        const planC = plan(projectC, 'C', C_FEATURE, TEST_C, 'test-c.mjs');
        const planD = plan(projectD, 'D', D_FEATURE, TEST_D, 'test-d.mjs');
        const planE = plan(projectE, 'E', E_FEATURE, TEST_E, 'test-e.mjs');

        // C is delivered while owning port:47359 (resource holds intentionally outlive delivery).
        const cReady = await lifecycleToReady(runtime, headers, planC);
        const cEnqueued = await enqueue(runtime, headers, cReady.runId, {
          repository: target, targetBranch: 'main', writerId: 'writer-c', resourceKeys: ['port:47359'],
        });
        assert.equal(cEnqueued.status, 200, JSON.stringify(cEnqueued.body));
        assert.deepEqual(cEnqueued.body.candidate.resourceKeys, ['port:47359']);
        const cIntegrate = await integrate(runtime, headers, cReady.runId, { writerId: 'writer-c', token: 1 });
        assert.equal(cIntegrate.status, 200, JSON.stringify(cIntegrate.body));
        assert.equal(cIntegrate.body.integrationStatus, 'integrated');
        const integratedC = cIntegrate.body.integratedSha;
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC);
        assert.equal((await lease(runtime, headers, cReady.runId, { action: 'release', writerId: 'writer-c', token: 1 })).status, 200);

        // D is a different run/workspace but claims the same port via the structured resources spelling.
        const dReady = await lifecycleToReady(runtime, headers, planD);
        const dEnqueued = await enqueue(runtime, headers, dReady.runId, {
          repository: target, targetBranch: 'main', writerId: 'writer-d',
          resources: [{ kind: 'port', value: 47359 }],
        });
        assert.equal(dEnqueued.status, 200, JSON.stringify(dEnqueued.body));
        assert.equal(dEnqueued.body.ownershipToken, 2);
        assert.deepEqual(dEnqueued.body.candidate.resourceKeys, ['port:47359']);
        assert.equal(dEnqueued.body.candidate.baseSha, baseSha);
        assert.equal(dEnqueued.body.candidate.needsRebase, true);
        const dCandidateId = dEnqueued.body.binding.candidateId;
        const dQueueSeqAfterEnqueue = dEnqueued.body.queue.seq;
        const dLifecycleRevisionAfterEnqueue = dEnqueued.body.revision;

        const overlap = await integrate(runtime, headers, dReady.runId, { writerId: 'writer-d', token: 2 });
        assert.equal(overlap.status, 200, JSON.stringify(overlap.body));
        assert.equal(overlap.body.integrationStatus, 'blocked');
        assert.equal(overlap.body.outcome.status, 'blocked');
        assert.equal(overlap.body.outcome.kind, 'shared_resource_conflict');
        const overlapDiagnostic = overlap.body.outcome.diagnostic;
        assert.equal(overlapDiagnostic.code, 'shared_resource_conflict');
        assert.equal(overlapDiagnostic.resources.length, 1);
        assert.equal(overlapDiagnostic.resources[0].resourceKey, 'port:47359');
        assert.equal(overlapDiagnostic.resources[0].holderCandidateId, cEnqueued.body.binding.candidateId);
        assert.equal(overlapDiagnostic.resources[0].holderStatus, 'integrated');
        assert.equal(overlapDiagnostic.targetBranchUnchanged, true);
        assert.equal(overlapDiagnostic.ownerEditsPreserved, true);
        assert.ok(overlapDiagnostic.resolution.choices.some((choice) => choice.id === 'owner_repair_and_requeue'));
        assert.equal(overlapDiagnostic.resolution.choices.some((choice) => /force|override|skip|rollback/i.test(`${choice.id} ${choice.label ?? ''}`)), false);
        assert.equal(overlap.body.candidate.status, 'conflict');
        assert.equal(overlap.body.candidate.conflict.code, 'shared_resource_conflict');
        assert.equal(overlap.body.candidate.attempts, 0, 'resource conflict blocks before any claim');
        assert.equal(overlap.body.workspaceDisposed, true);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC, 'overlap never moved the target');
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(worktreeCount(target), 1, 'overlap refused before creating a workspace');
        assert.equal(gitStatus(target), '');
        // F1 fixed: the shared-resource conflict is a durable blocked outcome with audit.
        const dAfterOverlap = await getRun(runtime, headers, dReady.runId);
        assert.equal(dAfterOverlap.status, 'ready_for_integration');
        assert.equal(dAfterOverlap.delivery, null);
        assert.equal(dAfterOverlap.integration.lastOutcome.type, 'integration_blocked');
        assert.equal(dAfterOverlap.integration.lastOutcome.code, 'shared_resource_conflict');
        assert.equal(dAfterOverlap.integration.lastOutcome.resources[0].resourceKey, 'port:47359');
        assert.ok(dAfterOverlap.revision > dLifecycleRevisionAfterEnqueue, 'resource conflict wrote a lifecycle audit row');
        assert.equal(dAfterOverlap.events.find((event) => event.type === 'integration_blocked').correlationId, 'corr-sw359-overlap-d');
        const dStatusAfterOverlap = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${dReady.runId}/integration/status`, undefined, headers);
        assert.equal(dStatusAfterOverlap.status, 200);
        assert.equal(dStatusAfterOverlap.body.candidate.status, 'conflict', 'candidate was marked conflict');
        assert.equal(dStatusAfterOverlap.body.candidate.conflict.code, 'shared_resource_conflict');
        assert.equal(dStatusAfterOverlap.body.candidate.conflict.resources[0].resourceKey, 'port:47359');
        const dConflictEvent = dStatusAfterOverlap.body.events.find((event) => event.type === 'candidate_conflict' && event.candidateId === dCandidateId);
        assert.ok(dConflictEvent, 'resource conflict appended a candidate_conflict queue audit event');
        assert.equal(dConflictEvent.code, 'shared_resource_conflict');
        assert.ok(dConflictEvent.requiredChoices.includes('owner_repair_and_requeue'));
        assert.ok(dConflictEvent.requiredChoices.includes('reject_candidate'));
        assert.ok(dConflictEvent.requiredChoices.includes('leave_blocked'));
        assert.ok(dStatusAfterOverlap.body.queue.seq > dQueueSeqAfterEnqueue, 'resource conflict appended a queue audit event');
        assert.equal(dStatusAfterOverlap.body.events.some((event) => event.type === 'candidate_claimed' && event.candidateId === dCandidateId), false);
        assert.ok(dStatusAfterOverlap.body.candidate.resourceKeys.includes('port:47359'));
        // Owner-only release-resources: confirmation is required and the scope is
        // this run's bound candidate. The integrated holder is the one holding the port.
        const unconfirmed = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, {}, headers);
        assert.equal(unconfirmed.status, 400, JSON.stringify(unconfirmed.body));
        assert.equal(unconfirmed.body.code, 'integration/confirmation-required');
        const dRelease = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${dReady.runId}/integration/release-resources`, { confirm: true, reason: 'blocked consumer holds nothing' }, headers);
        assert.equal(dRelease.status, 200, JSON.stringify(dRelease.body));
        assert.deepEqual(dRelease.body.released, []);
        const releaseC = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, { confirm: true, reason: 'post-delivery port release' }, headers);
        assert.equal(releaseC.status, 200, JSON.stringify(releaseC.body));
        assert.deepEqual(releaseC.body.released, ['port:47359']);
        assert.equal(releaseC.body.candidate.status, 'integrated');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC, 'resource release never moves the target');
        const releasedDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        const releasedQueue = releasedDoc.queue.queues[dStatusAfterOverlap.body.queue.key];
        assert.equal(releasedQueue.resourceHolders['port:47359'], undefined);
        assert.ok(releasedQueue.events.some((event) => event.type === 'candidate_resources_released'
          && event.candidateId === cEnqueued.body.binding.candidateId && event.resourceKeys.includes('port:47359') && event.reason === 'post-delivery port release'));
        const releaseAudit = releasedDoc.audit.find((event) => event.type === 'integration_resources_released' && event.runId === cReady.runId);
        assert.ok(releaseAudit);
        assert.equal(releaseAudit.correlationId, 'corr-sw359-overlap-c');
        assert.deepEqual(releaseAudit.resourceKeys, ['port:47359']);
        // Path out of the blocked state: the owner explicitly requeues the blocked
        // consumer; its target ref is still unchanged and it is retryable later.
        const dRequeued = await decision(runtime, headers, dReady.runId, 'requeue', { reason: 'port released; retry candidate' });
        assert.equal(dRequeued.status, 200, JSON.stringify(dRequeued.body));
        assert.equal(dRequeued.body.candidate.status, 'queued');
        assert.equal(dRequeued.body.candidate.conflict, null);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC);
        assert.equal((await lease(runtime, headers, dReady.runId, { action: 'release', writerId: 'writer-d', token: 2 })).status, 200);

        // E is an outdated candidate (base = original base) enqueued before an owner commit advances main.
        const eReady = await lifecycleToReady(runtime, headers, planE);
        const eEnqueued = await enqueue(runtime, headers, eReady.runId, { repository: target, targetBranch: 'main', writerId: 'writer-e' });
        assert.equal(eEnqueued.status, 200, JSON.stringify(eEnqueued.body));
        assert.equal(eEnqueued.body.ownershipToken, 3);
        assert.equal(eEnqueued.body.candidate.baseSha, baseSha);
        assert.equal(eEnqueued.body.candidate.needsRebase, true);
        const eCandidateId = eEnqueued.body.binding.candidateId;
        const cCountBeforeOwner = git(target, ['rev-list', '--count', 'refs/heads/main']);

        // Simulate another owner actor advancing main in a separate temporary worktree of our own fixture.
        const ownerWorktree = join(root, 'owner-advance-main');
        git(target, ['worktree', 'add', '-q', ownerWorktree, 'main']);
        writeFileSync(join(ownerWorktree, 'feature.mjs'), OWNER_FEATURE);
        git(ownerWorktree, ['add', 'feature.mjs']);
        git(ownerWorktree, ['commit', '-qm', 'owner edits the same label line']);
        const ownerSha = git(ownerWorktree, ['rev-parse', 'HEAD']);
        git(target, ['worktree', 'remove', '--force', ownerWorktree]);
        assert.notEqual(ownerSha, integratedC);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha);
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main^']), integratedC);
        assert.equal(git(target, ['rev-list', '--count', 'refs/heads/main']), String(Number(cCountBeforeOwner) + 1));
        assert.equal(worktreeCount(target), 1);
        assert.equal(gitStatus(target), '');

        // First integrate observes the live owner commit, requeues without claiming or moving the ref.
        const drift = await integrate(runtime, headers, eReady.runId, { writerId: 'writer-e', token: 3 });
        assert.equal(drift.status, 200, JSON.stringify(drift.body));
        assert.equal(drift.body.integrationStatus, 'requeued');
        assert.equal(drift.body.outcome.status, 'requeued');
        assert.equal(drift.body.outcome.kind, 'base_drift');
        assert.equal(drift.body.outcome.previousBaseSha, integratedC);
        assert.equal(drift.body.outcome.baseSha, ownerSha);
        assert.equal(drift.body.candidate.status, 'queued');
        assert.equal(drift.body.candidate.needsRebase, true);
        assert.equal(drift.body.candidate.attempts, 0);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha);
        assert.equal(git(target, ['show', 'refs/heads/main:feature.mjs']), OWNER_FEATURE.trim());
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(worktreeCount(target), 1);
        assert.equal(gitStatus(target), '');
        assert.equal(readFileSync(join(workspaceE, 'feature.mjs'), 'utf8'), E_FEATURE);
        const eAfterDrift = await getRun(runtime, headers, eReady.runId);
        assert.equal(eAfterDrift.status, 'ready_for_integration');
        assert.equal(eAfterDrift.delivery, null);
        assert.ok(eAfterDrift.events.some((event) => event.type === 'integration_requeued' && event.reason === 'base_drift' && event.baseSha === ownerSha));

        // Second integrate really rebases in a disposable worktree; same-line owner edit conflicts.
        const conflict = await integrate(runtime, headers, eReady.runId, { writerId: 'writer-e', token: 3 });
        assert.equal(conflict.status, 200, JSON.stringify(conflict.body));
        assert.equal(conflict.body.integrationStatus, 'blocked');
        assert.equal(conflict.body.outcome.status, 'blocked');
        assert.equal(conflict.body.outcome.kind, 'rebase_conflict');
        const diagnostic = conflict.body.outcome.diagnostic;
        assert.equal(diagnostic.code, 'rebase_conflict');
        assert.equal(diagnostic.integrationStage, 'rebase');
        assert.equal(diagnostic.baseSha, ownerSha);
        assert.equal(diagnostic.targetBranchUnchanged, true);
        assert.equal(diagnostic.ownerEditsPreserved, true);
        assert.ok(diagnostic.conflicts.some((item) => item.path === 'feature.mjs'));
        assert.equal(diagnostic.resolution.choices.some((choice) => /rollback|force|override|skip/i.test(`${choice.id} ${choice.label ?? ''}`)), false);
        assert.equal(conflict.body.candidate.status, 'conflict');
        assert.equal(conflict.body.candidate.conflict.code, 'rebase_conflict');
        assert.equal(conflict.body.workspaceDisposed, true);
        assert.equal(conflict.body.cleanupError, null);
        assert.equal(conflict.body.outcome.diagnostic.integratedSha, undefined, 'a rebase conflict never produces an integrated SHA');

        // Owner edit and forward history preserved; candidate workspace/owner edits not reverted.
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha);
        assert.equal(git(target, ['rev-parse', 'refs/heads/safeguard']), baseSha);
        assert.equal(git(target, ['show', 'refs/heads/main:feature.mjs']), OWNER_FEATURE.trim());
        assert.equal(git(target, ['rev-parse', 'refs/heads/main^']), integratedC);
        assert.equal(git(target, ['rev-list', '--count', 'refs/heads/main']), String(Number(cCountBeforeOwner) + 1));
        assert.equal(git(target, ['rev-parse', 'refs/remotes/origin/main']), baseSha);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha);
        assert.equal(worktreeCount(target), 1);
        assert.equal(gitStatus(target), '');
        assert.equal(git(workspaceE, ['rev-parse', 'HEAD']), baseSha);
        assert.equal(readFileSync(join(workspaceE, 'feature.mjs'), 'utf8'), E_FEATURE);
        assert.equal(readFileSync(join(workspaceE, 'test-e.mjs'), 'utf8'), TEST_E);

        const eView = await getRun(runtime, headers, eReady.runId);
        assert.equal(eView.status, 'ready_for_integration');
        assert.equal(eView.delivery, null);
        assert.equal(eView.events.filter((event) => event.type === 'integration_rejected').length, 0);
        assert.equal(eView.events.filter((event) => event.type === 'integration_delivered').length, 0);
        const blockedEvents = eView.events.filter((event) => event.type === 'integration_blocked');
        assert.equal(blockedEvents.length, 1);
        assert.equal(blockedEvents[0].code, 'rebase_conflict');
        assert.ok(blockedEvents[0].conflicts.includes('feature.mjs'));
        for (const event of eView.events) assert.equal(event.correlationId, 'corr-sw359-overlap-e');

        const eStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${eReady.runId}/integration/status`, undefined, headers);
        assert.equal(eStatus.status, 200);
        assert.equal(eStatus.body.candidate.status, 'conflict');
        assert.equal(eStatus.body.candidate.conflict.code, 'rebase_conflict');
        assert.equal(eStatus.body.candidate.rebases.length, 0, 'failed rebase did not publish a new candidate SHA');
        // E was already marked needsRebase at enqueue, so observing the newer owner base advances the
        // queue base once without appending a second candidate_requeued event for the already-stale candidate.
        assert.equal(eStatus.body.events.some((event) => event.type === 'candidate_requeued' && event.candidateId === eCandidateId), false);
        assert.ok(eStatus.body.events.some((event) => event.type === 'target_base_advanced' && event.baseSha === ownerSha && event.source === 'integrate-observed-tip'));
        assert.equal(eStatus.body.candidate.lastRequeueReason, 'base-stale-at-enqueue');
        assert.ok(eStatus.body.events.some((event) => event.type === 'candidate_conflict' && event.code === 'rebase_conflict'));
        assert.equal(eStatus.body.events.some((event) => event.type === 'candidate_integrated' && event.candidateId === eCandidateId), false);
        const persisted = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        const persistedQueue = persisted.queue.queues[eStatus.body.queue.key];
        assert.equal(persistedQueue.baseSha, ownerSha);
        assert.equal(persistedQueue.candidates[eCandidateId].status, 'conflict');
        assert.equal(persistedQueue.candidates[dCandidateId].status, 'queued');
        assert.equal(persistedQueue.resourceHolders['port:47359'], undefined, 'the owner release removed the integrated holder resource');
        assert.ok(persistedQueue.events.some((event) => event.type === 'target_base_advanced' && event.baseSha === ownerSha && event.source === 'integrate-observed-tip'));
        // F1 fixed: the shared-resource conflict diagnostic/event is durable; the
        // explicit owner requeue cleared the candidate conflict but kept the audit.
        assert.equal(persistedQueue.candidates[dCandidateId].conflict, null);
        assert.ok(persistedQueue.events.some((event) => event.type === 'candidate_conflict'
          && event.candidateId === dCandidateId && event.code === 'shared_resource_conflict'));
        assert.ok(persistedQueue.events.some((event) => event.type === 'candidate_resources_released'
          && event.candidateId === cEnqueued.body.binding.candidateId));

        // C remains delivered, D is requeued for retry, E stays in conflict and the target is still the owner's forward commit.
        const cAfter = await getRun(runtime, headers, cReady.runId);
        assert.equal(cAfter.status, 'delivered');
        assert.equal(cAfter.delivery.integratedSha, integratedC);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

// IMM-02 legacy compatibility: these tests exercise pre-existing lifecycle delivery that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';

// W787 legacy compatibility: this file also exercises the pre-existing UNGATED
// local merge path. The Local CI merge gate is governed by default; this explicit
// compat opt-out applies to this legacy acceptance fixture only.
process.env.SHALL_V7_LOCAL_CI_MERGE_GATE_MODE = 'compat';

// SW-366 / V7.1 P0-05 — fixes for the w359 findings:
//   F1 durable shared-resource conflict diagnostic/audit + owner release path,
//   F2 real stable integrationQueueDigest in the status view,
//   G1 integration-specific single-use owner approval digest (opt-in gate).
//
// Each test creates a temp SQLite file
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
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W887: synthetic trusted evidence/telemetry for the allowed local coding fixture path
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
function openRuntime({ dir, provider, model, extra = {}, now = () => Date.now() }) {
  const runtime = createApp({
    dbPath: join(dir, 'lifecycle.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: now, v7HostResourceFacts: () => ({}),
    authTestIdp: provider, v7LifecycleLeaseMs: 10 * 60 * 1000, v7IntegrationLeaseMs: 10 * 60 * 1000,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 10000, monitorMs: 20 },
    codingModelCall: model,
    ...localAIAdmissionTestOptions(['qwen3-coder:30b']), // W887: scripted local coding fixture runs through governed admission with synthetic trusted evidence/telemetry
    ...extra,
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
// SW-366 F1 / F2 — durable shared-resource conflict, real queueDigest, release

test('SW-366 F1/F2: shared-resource conflict is durably blocked with diagnostic + correlation audit; queueDigest is real, changes and is stable; owner-only confirmed release frees the hold and the requeued candidate then delivers', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv('fix-f1f2', async ({ root, repos }) => {
      const BASE_FEATURE = "export function label() { return 'base'; }\n";
      const C_FEATURE = "export function label() { return 'C'; }\n";
      const BASE_OTHER = 'export function other() { return 0; }\n';
      const D_OTHER = 'export function other() { return 1; }\n';
      const TEST_C = [
        "import assert from 'node:assert/strict';",
        "import { label } from './feature.mjs';",
        "assert.equal(label(), 'C');",
        "console.log('w366-fix-c ok');",
        '',
      ].join('\n');
      const TEST_D = [
        "import assert from 'node:assert/strict';",
        "import { other } from './other.mjs';",
        "assert.equal(other(), 1);",
        "console.log('w366-fix-d ok');",
        '',
      ].join('\n');
      const baseRepo = makeRepo(root, repos, 'fix-base', { 'feature.mjs': BASE_FEATURE, 'other.mjs': BASE_OTHER });
      const bare = makeBare(root, repos, baseRepo, 'fix-origin.git');
      const target = cloneRepo(root, repos, bare, 'fix-target', 'safeguard');
      const workspaceC = cloneRepo(root, repos, bare, 'fix-ws-c');
      const workspaceD = cloneRepo(root, repos, bare, 'fix-ws-d');
      const baseSha = git(bare, ['rev-parse', 'refs/heads/main']);
      const RESOURCE = 'port:47366';

      const model = makeScriptedModel({
        scenarios: [
          { match: 'MARKER-W366-FIX-C', steps: [
            writeStep('feature.mjs', C_FEATURE), writeStep('test-c.mjs', TEST_C),
            runStep(['node', '--test', 'test-c.mjs']), finishStep('Candidate C modifies feature.mjs.'),
          ] },
          { match: 'MARKER-W366-FIX-D', steps: [
            writeStep('other.mjs', D_OTHER), writeStep('test-d.mjs', TEST_D),
            runStep(['node', '--test', 'test-d.mjs']), finishStep('Candidate D modifies other.mjs.'),
          ] },
        ],
      });
      const runtime = openRuntime({ dir: root, provider, model });
      try {
        const { app, db } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w366-link-second' });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const headers = { cookie: owner.cookie };
        const projectC = await createProject(runtime, 'SW-366 fix C', headers, workspaceC);
        const projectD = await createProject(runtime, 'SW-366 fix D', headers, workspaceD);
        const plan = (projectId, tag, goalTag, feature, otherContent, testFile, testContent) => planBody(projectId, {
          title: `SW-366 fix ${tag}`,
          correlationId: `corr-w366-fix-${tag.toLowerCase()}`,
          goal: `MARKER-W366-FIX-${goalTag} ${tag}`,
          instructions: `Change ${feature} / ${otherContent}, add ${testFile}, then run node --test ${testFile}.`,
          criteria: [
            artifactCriterion(`crit-${tag}-feature`, 'feature.mjs', tag === 'C' ? feature : BASE_FEATURE),
            artifactCriterion(`crit-${tag}-other`, 'other.mjs', otherContent),
            artifactCriterion(`crit-${tag}-test-artifact`, testFile, testContent),
            testCriterion(`crit-${tag}-test`, `w366-fix-${tag}`, `node --test ${testFile}`),
          ],
        });
        const planC = plan(projectC, 'C', 'C', C_FEATURE, BASE_OTHER, 'test-c.mjs', TEST_C);
        const planD = plan(projectD, 'D', 'D', C_FEATURE, D_OTHER, 'test-d.mjs', TEST_D);

        // C delivers and keeps its declared shared resource hold.
        const cReady = await lifecycleToReady(runtime, headers, planC);
        const cEnq = await enqueue(runtime, headers, cReady.runId, {
          repository: target, targetBranch: 'main', writerId: 'writer-c', resourceKeys: [RESOURCE],
        });
        assert.equal(cEnq.status, 200, JSON.stringify(cEnq.body));
        const digestAfterEnqueue = cEnq.body.queueDigest;
        assert.match(digestAfterEnqueue, /^sha256:[a-f0-9]{64}$/, 'F2: queueDigest is the real digest, not null');
        const cInt = await integrate(runtime, headers, cReady.runId, { writerId: 'writer-c', token: 1 });
        assert.equal(cInt.status, 200, JSON.stringify(cInt.body));
        assert.equal(cInt.body.integrationStatus, 'integrated');
        const integratedC = cInt.body.integratedSha;
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC);
        const digestAfterIntegrate = cInt.body.queueDigest;
        assert.match(digestAfterIntegrate, /^sha256:[a-f0-9]{64}$/);
        assert.notEqual(digestAfterIntegrate, digestAfterEnqueue, 'F2: queueDigest changes when the queue changes');
        const persistedAfterC = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.equal(digestAfterIntegrate, integrationQueueDigest(persistedAfterC.queue));
        const replay = await integrate(runtime, headers, cReady.runId, { writerId: 'writer-c', token: 1 });
        assert.equal(replay.status, 200, JSON.stringify(replay.body));
        assert.equal(replay.body.idempotent, true);
        assert.equal(replay.body.queueDigest, digestAfterIntegrate, 'F2: queueDigest is stable across idempotent replay');
        assert.equal((await lease(runtime, headers, cReady.runId, { action: 'release', writerId: 'writer-c', token: 1 })).status, 200);

        // D is a different run/workspace claiming the same port via structured resources.
        const dReady = await lifecycleToReady(runtime, headers, planD);
        const dEnq = await enqueue(runtime, headers, dReady.runId, {
          repository: target, targetBranch: 'main', writerId: 'writer-d', resources: [{ kind: 'port', value: 47366 }],
        });
        assert.equal(dEnq.status, 200, JSON.stringify(dEnq.body));
        assert.equal(dEnq.body.ownershipToken, 2);
        assert.deepEqual(dEnq.body.candidate.resourceKeys, [RESOURCE]);
        assert.equal(dEnq.body.candidate.status, 'queued');
        const dCandidateId = dEnq.body.binding.candidateId;
        const dSeqAfterEnqueue = dEnq.body.queue.seq;
        const digestBeforeOverlap = dEnq.body.queueDigest;

        // F1: the overlap is a 200 blocked outcome with persisted diagnostic + audit; no claim, no workspace, no ref move.
        const overlap = await integrate(runtime, headers, dReady.runId, { writerId: 'writer-d', token: 2 });
        assert.equal(overlap.status, 200, JSON.stringify(overlap.body));
        assert.equal(overlap.body.integrationStatus, 'blocked');
        assert.equal(overlap.body.outcome.status, 'blocked');
        assert.equal(overlap.body.outcome.kind, 'shared_resource_conflict');
        const diagnostic = overlap.body.outcome.diagnostic;
        assert.equal(diagnostic.code, 'shared_resource_conflict');
        assert.equal(diagnostic.candidateId, dCandidateId);
        assert.equal(diagnostic.targetBranchUnchanged, true);
        assert.equal(diagnostic.ownerEditsPreserved, true);
        assert.equal(diagnostic.resources.length, 1);
        assert.equal(diagnostic.resources[0].resourceKey, RESOURCE);
        assert.equal(diagnostic.resources[0].holderCandidateId, cEnq.body.binding.candidateId);
        assert.equal(diagnostic.resources[0].holderStatus, 'integrated');
        assert.equal(diagnostic.diagnostics[0].code, 'shared_resource_held');
        assert.ok(diagnostic.resolution.choices.some((choice) => choice.id === 'owner_repair_and_requeue'));
        assert.ok(diagnostic.resolution.choices.some((choice) => choice.id === 'reject_candidate'));
        assert.ok(diagnostic.resolution.choices.some((choice) => choice.id === 'leave_blocked'));
        assert.equal(diagnostic.resolution.choices.some((choice) => /force|override|skip|rollback/i.test(`${choice.id} ${choice.label ?? ''}`)), false);
        assert.equal(overlap.body.candidate.status, 'conflict');
        assert.equal(overlap.body.candidate.conflict.code, 'shared_resource_conflict');
        assert.equal(overlap.body.candidate.attempts, 0, 'blocked before any claim');
        assert.equal(overlap.body.candidate.activeAttempt, null);
        assert.equal(overlap.body.candidate.integrated, null);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC, 'shared-resource conflict never moved the target');
        assert.equal(worktreeCount(target), 1, 'no disposable workspace was created');
        assert.equal(gitStatus(target), '');

        const dAfterOverlap = await getRun(runtime, headers, dReady.runId);
        assert.equal(dAfterOverlap.status, 'ready_for_integration');
        assert.equal(dAfterOverlap.delivery, null);
        assert.equal(dAfterOverlap.integration.lastOutcome.type, 'integration_blocked');
        assert.equal(dAfterOverlap.integration.lastOutcome.code, 'shared_resource_conflict');
        assert.equal(dAfterOverlap.events.find((event) => event.type === 'integration_blocked').correlationId, 'corr-w366-fix-d');

        const overlapStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${dReady.runId}/integration/status`, undefined, headers);
        assert.equal(overlapStatus.status, 200);
        assert.equal(overlapStatus.body.candidate.status, 'conflict');
        assert.equal(overlapStatus.body.candidate.conflict.code, 'shared_resource_conflict');
        assert.equal(overlapStatus.body.queue.baseSha, integratedC, 'queue base is retained unchanged');
        assert.equal(overlapStatus.body.lease.token, 2, 'the writer lease is retained');
        assert.equal(overlapStatus.body.lease.writerId, 'writer-d');
        assert.equal(overlapStatus.body.lease.candidateId, null, 'the blocked candidate was never claimed');
        const conflictEvent = overlapStatus.body.events.find((event) => event.type === 'candidate_conflict' && event.candidateId === dCandidateId);
        assert.ok(conflictEvent, 'candidate_conflict queue audit event is durable');
        assert.equal(conflictEvent.code, 'shared_resource_conflict');
        assert.equal(conflictEvent.baseSha, integratedC);
        assert.ok(conflictEvent.requiredChoices.includes('owner_repair_and_requeue'));
        assert.equal(overlapStatus.body.events.some((event) => event.type === 'candidate_claimed' && event.candidateId === dCandidateId), false);
        assert.ok(overlapStatus.body.queue.seq > dSeqAfterEnqueue, 'the conflict appended queue audit events');
        assert.notEqual(overlapStatus.body.queueDigest, digestBeforeOverlap, 'F2: queueDigest reflects the persisted conflict outcome');
        assert.equal(overlapStatus.body.queueDigest, integrationQueueDigest(JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json).queue));
        const persistedConflict = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.equal(persistedConflict.queue.queues[overlapStatus.body.queue.key].candidates[dCandidateId].conflict.code, 'shared_resource_conflict');
        assert.ok(persistedConflict.queue.queues[overlapStatus.body.queue.key].events.some((event) => event.type === 'candidate_conflict'
          && event.candidateId === dCandidateId && event.code === 'shared_resource_conflict'));
        assert.equal(persistedConflict.bindings[dReady.runId].candidateId, dCandidateId, 'bindings/lease/queue state retained');

        // Release-resources is owner-only, explicitly confirmed and scoped to the run's bound candidate.
        assert.equal((await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, { confirm: true })).status, 401);
        assert.equal((await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, { confirm: true }, { cookie: other.cookie })).status, 403);
        const unconfirmed = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, {}, headers);
        assert.equal(unconfirmed.status, 400, JSON.stringify(unconfirmed.body));
        assert.equal(unconfirmed.body.code, 'integration/confirmation-required');
        const redirected = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${dReady.runId}/integration/release-resources`, { confirm: true, candidateId: cEnq.body.binding.candidateId }, headers);
        assert.equal(redirected.status, 400, JSON.stringify(redirected.body));
        assert.equal(redirected.body.code, 'integration/invalid-body-field');
        assert.equal(JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json).queue.queues[overlapStatus.body.queue.key].resourceHolders[RESOURCE].candidateId, cEnq.body.binding.candidateId);
        const dRelease = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${dReady.runId}/integration/release-resources`, { confirm: true, reason: 'blocked candidate itself holds nothing' }, headers);
        assert.equal(dRelease.status, 200, JSON.stringify(dRelease.body));
        assert.deepEqual(dRelease.body.released, [], 'a blocked candidate holds no resources');
        assert.equal(JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json).queue.queues[overlapStatus.body.queue.key].resourceHolders[RESOURCE].candidateId, cEnq.body.binding.candidateId);
        const releaseC = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, { confirm: true, reason: 'post-delivery port release' }, headers);
        assert.equal(releaseC.status, 200, JSON.stringify(releaseC.body));
        assert.deepEqual(releaseC.body.released, [RESOURCE]);
        assert.equal(releaseC.body.candidate.status, 'integrated');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC, 'releasing a resource never moves the target');
        assert.notEqual(releaseC.body.queueDigest, overlapStatus.body.queueDigest, 'F2: queueDigest changes after release');
        const releasedDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.equal(releasedDoc.queue.queues[overlapStatus.body.queue.key].resourceHolders[RESOURCE], undefined);
        assert.ok(releasedDoc.queue.queues[overlapStatus.body.queue.key].events.some((event) => event.type === 'candidate_resources_released'
          && event.candidateId === cEnq.body.binding.candidateId && event.resourceKeys.includes(RESOURCE) && event.reason === 'post-delivery port release'));
        const releaseAudit = releasedDoc.audit.find((event) => event.type === 'integration_resources_released' && event.runId === cReady.runId);
        assert.ok(releaseAudit, 'release is stored in the correlation audit');
        assert.equal(releaseAudit.correlationId, 'corr-w366-fix-c');
        assert.deepEqual(releaseAudit.resourceKeys, [RESOURCE]);
        const releaseAgain = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${cReady.runId}/integration/release-resources`, { confirm: true }, headers);
        assert.equal(releaseAgain.status, 200);
        assert.deepEqual(releaseAgain.body.released, [], 'release is idempotent');

        // Path out of blocked: owner requeues D; it rebases on C, runs both accumulated real checks and delivers.
        const dRequeued = await decision(runtime, headers, dReady.runId, 'requeue', { reason: 'resource released; retry candidate' });
        assert.equal(dRequeued.status, 200, JSON.stringify(dRequeued.body));
        assert.equal(dRequeued.body.candidate.status, 'queued');
        assert.equal(dRequeued.body.candidate.conflict, null);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedC);
        const dInt = await integrate(runtime, headers, dReady.runId, { writerId: 'writer-d', token: 2 });
        assert.equal(dInt.status, 200, JSON.stringify(dInt.body));
        assert.equal(dInt.body.integrationStatus, 'integrated');
        const integratedD = dInt.body.integratedSha;
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedD);
        assert.equal(git(target, ['rev-parse', `${integratedD}^`]), integratedC, 'D was rebased onto the delivered C');
        const checkNames = dInt.body.outcome.checks.map((check) => check.name);
        assert.ok(checkNames.some((name) => name.includes(`:${cReady.runId}:`)), 'C accumulated check reran');
        assert.ok(checkNames.some((name) => name.includes(`:${dReady.runId}:`)), 'D check ran');
        assert.ok(dInt.body.outcome.checks.every((check) => check.passed === true));
        assert.equal(releasedDoc.queue.queues[overlapStatus.body.queue.key].resourceHolders[RESOURCE] ?? null, null);
        const finalDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.equal(finalDoc.queue.queues[overlapStatus.body.queue.key].resourceHolders[RESOURCE].candidateId, dCandidateId, 'D re-claimed the released resource');
        assert.equal(finalDoc.bindings[dReady.runId].approval, undefined);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha, 'no push to origin');
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']) === integratedD, false);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

test('SW-366 G1: opt-in owner approval is digest-bound to candidate/base/changed files/checks, single-use and expiring; missing/wrong/superseded/stale/expired approvals fail with zero ref change, and a valid approval delivers once', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv('fix-g1', async ({ root, repos }) => {
      const BASE = "export function double(x) { return x; }\n";
      const CORRECT = "export function double(x) { return x * 2; }\n";
      const TEST = [
        "import assert from 'node:assert/strict';",
        "import { double } from './feature.mjs';",
        "assert.equal(double(2), 4);",
        "console.log('w366-approval ok');",
        '',
      ].join('\n');
      const baseRepo = makeRepo(root, repos, 'approval-base', { 'feature.mjs': BASE });
      const bare = makeBare(root, repos, baseRepo, 'approval-origin.git');
      const target = cloneRepo(root, repos, bare, 'approval-target', 'safeguard');
      const workspace = cloneRepo(root, repos, bare, 'approval-ws');
      const baseSha = git(bare, ['rev-parse', 'refs/heads/main']);
      let clockOffset = 0;
      const clockNow = () => Date.now() + clockOffset;
      const model = makeScriptedModel({
        scenarios: [{
          match: 'MARKER-W366-APPROVAL',
          steps: [
            writeStep('feature.mjs', CORRECT), writeStep('test.mjs', TEST),
            runStep(['node', '--test', 'test.mjs']), finishStep('Candidate approved by digest.'),
          ],
        }],
      });
      const runtime = openRuntime({ dir: root, provider, model, extra: { v7RequireIntegrationApproval: true }, now: clockNow });
      try {
        const { app, db } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w366-link-second-g1' });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });
        const headers = { cookie: owner.cookie };
        const projectId = await createProject(runtime, 'SW-366 approval gate', headers, workspace);
        const plan = planBody(projectId, {
          title: 'SW-366 approval-gated candidate',
          correlationId: 'corr-w366-approval',
          goal: 'MARKER-W366-APPROVAL change double() to double its argument and add a passing test',
          instructions: 'Edit feature.mjs and add test.mjs, then run node --test test.mjs.',
          criteria: [
            artifactCriterion('crit-feature-artifact', 'feature.mjs', CORRECT),
            artifactCriterion('crit-test-artifact', 'test.mjs', TEST),
            testCriterion('crit-test', 'feature-tests', 'node --test test.mjs'),
          ],
        });
        const ready = await lifecycleToReady(runtime, headers, plan);
        const runId = ready.runId;
        const enq = await enqueue(runtime, headers, runId, { repository: target, targetBranch: 'main', writerId: 'writer-a' });
        assert.equal(enq.status, 200, JSON.stringify(enq.body));
        assert.equal(enq.body.ownershipToken, 1);
        const candidateId = enq.body.binding.candidateId;

        const initialStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(initialStatus.status, 200);
        assert.equal(initialStatus.body.approvalRequired, true);
        assert.match(initialStatus.body.approvalDigest, /^sha256:[a-f0-9]{64}$/);
        assert.equal(initialStatus.body.approval, null);
        const digest = initialStatus.body.approvalDigest;
        const seqBeforeAttempts = initialStatus.body.queue.seq;
        const revisionBeforeAttempts = initialStatus.body.revision;

        // Digest binding: candidate commit, both bases, changed files and required checks each change it.
        const rawDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        const rawBinding = rawDoc.bindings[runId];
        const queueKey = initialStatus.body.queue.key;
        const rawQueue = rawDoc.queue.queues[queueKey];
        const rawChecks = initialStatus.body.checks;
        const digestInput = { runId, binding: rawBinding, candidate: initialStatus.body.candidate, queue: rawQueue, checks: rawChecks };
        assert.equal(runtime.v7Integration.approvalDigestFor(digestInput), digest, 'status approvalDigest is the canonical digest');
        assert.notEqual(runtime.v7Integration.approvalDigestFor({ ...digestInput, candidate: { ...digestInput.candidate, candidateSha: 'f'.repeat(40) } }), digest, 'candidate sha binds the digest');
        assert.notEqual(runtime.v7Integration.approvalDigestFor({ ...digestInput, candidate: { ...digestInput.candidate, baseSha: 'e'.repeat(40) } }), digest, 'candidate base binds the digest');
        assert.notEqual(runtime.v7Integration.approvalDigestFor({ ...digestInput, queue: { ...rawQueue, baseSha: 'd'.repeat(40) } }), digest, 'target base binds the digest');
        assert.notEqual(runtime.v7Integration.approvalDigestFor({ ...digestInput, candidate: { ...digestInput.candidate, changedFiles: [...digestInput.candidate.changedFiles, 'extra.txt'].sort() } }), digest, 'changed files bind the digest');
        assert.notEqual(runtime.v7Integration.approvalDigestFor({ ...digestInput, checks: [...rawChecks, { name: 'criterion:extra', argv: ['node', '--test', 'test.mjs'], expectExitCode: 0 }] }), digest, 'required checks bind the digest');
        assert.notEqual(runtime.v7Integration.approvalDigestFor({ ...digestInput, binding: { ...rawBinding, bundle: rawBinding.bundle.map((a) => ({ ...a, sha256: 'f'.repeat(64) })) } }), digest, 'reviewed bundle binds the digest');

        const assertZeroChange = async (label) => {
          assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha, `${label}: target ref unchanged`);
          assert.equal(worktreeCount(target), 1, `${label}: no disposable worktree`);
          assert.equal(gitStatus(target), '', `${label}: target worktree clean`);
          const st = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
          assert.equal(st.body.candidate.status, 'queued', `${label}: candidate still queued`);
          assert.equal(st.body.candidate.attempts, 0, `${label}: never claimed`);
          assert.equal(st.body.queue.seq, seqBeforeAttempts, `${label}: no queue mutation`);
          const lifecycle = await getRun(runtime, headers, runId);
          assert.equal(lifecycle.revision, revisionBeforeAttempts, `${label}: no lifecycle audit event`);
          assert.equal(lifecycle.events.some((event) => event.type === 'integration_integrating'), false, `${label}: never integrating`);
        };

        // Gate ON, no approval => fail closed with zero ref change.
        const missing = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1 });
        assert.equal(missing.status, 409, JSON.stringify(missing.body));
        assert.equal(missing.body.code, 'integration/approval-required');
        assert.equal(missing.body.details.digest, digest);
        await assertZeroChange('missing approval');

        // Approval route is owner-only and explicitly confirmed.
        assert.equal((await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true })).status, 401);
        assert.equal((await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true }, { cookie: other.cookie })).status, 403);
        const unconfirmed = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, {}, headers);
        assert.equal(unconfirmed.status, 400, JSON.stringify(unconfirmed.body));
        assert.equal(unconfirmed.body.code, 'integration/confirmation-required');
        const wrongExpected = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, expectedDigest: `sha256:${'0'.repeat(64)}` }, headers);
        assert.equal(wrongExpected.status, 409, JSON.stringify(wrongExpected.body));
        assert.equal(wrongExpected.body.code, 'integration/approval-digest-mismatch');
        assert.equal(wrongExpected.body.details.digest, digest);

        const approved1 = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, expectedDigest: digest, reason: 'reviewed exact candidate' }, headers);
        assert.equal(approved1.status, 200, JSON.stringify(approved1.body));
        const approvalId1 = approved1.body.approvalId;
        assert.match(approvalId1, /^iapv_[a-f0-9]+$/);
        assert.equal(approved1.body.digest, digest);
        assert.equal(approved1.body.approval.digest, digest);
        assert.equal(approved1.body.approval.issuedBy, runtime.bootstrap.owner.id);
        assert.equal(approved1.body.approval.candidateSha, enq.body.binding.candidateSha);
        const expiryDelta = Date.parse(approved1.body.approval.expiresAt) - clockNow();
        assert.ok(expiryDelta > 14 * 60 * 1000 && expiryDelta <= 15 * 60 * 1000, 'default approval TTL is 15 minutes');
        assert.equal(approved1.body.queueDigest, initialStatus.body.queueDigest, 'issuing an approval does not mutate queue state');
        const issuedAudit = approved1.body.audit.find((entry) => entry.type === 'integration_approval_issued' && entry.approvalId === approvalId1);
        assert.ok(issuedAudit);
        assert.equal(issuedAudit.correlationId, 'corr-w366-approval');

        // Wrong approval id => fail, zero ref change, approval stays unused.
        const wrongId = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: 'iapv_not_a_real_approval' });
        assert.equal(wrongId.status, 409, JSON.stringify(wrongId.body));
        assert.equal(wrongId.body.code, 'integration/approval-not-found');
        await assertZeroChange('unknown approval');

        // Re-issuing supersedes the earlier unconsumed approval.
        const approved2 = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, expectedDigest: digest }, headers);
        assert.equal(approved2.status, 200, JSON.stringify(approved2.body));
        const approvalId2 = approved2.body.approvalId;
        assert.notEqual(approvalId2, approvalId1);
        assert.ok(approved2.body.approval.supersededAt === null);
        const superseded = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId1 });
        assert.equal(superseded.status, 409, JSON.stringify(superseded.body));
        assert.equal(superseded.body.code, 'integration/approval-superseded');
        await assertZeroChange('superseded approval');

        // Owner advances the target branch: the approval digest bound to the old base is now stale.
        const ownerWorktree = join(root, 'approval-owner-main');
        git(target, ['worktree', 'add', '-q', ownerWorktree, 'main']);
        writeFileSync(join(ownerWorktree, 'README.md'), 'owner advance\n');
        git(ownerWorktree, ['add', 'README.md']);
        git(ownerWorktree, ['commit', '-qm', 'owner advances base']);
        const ownerSha = git(ownerWorktree, ['rev-parse', 'HEAD']);
        git(target, ['worktree', 'remove', '--force', ownerWorktree]);
        assert.notEqual(ownerSha, baseSha);
        const drift = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId2 });
        assert.equal(drift.status, 200, JSON.stringify(drift.body));
        assert.equal(drift.body.integrationStatus, 'requeued');
        assert.equal(drift.body.outcome.kind, 'base_drift');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha);
        assert.notEqual(drift.body.approvalDigest, digest, 'base drift changes the current approval digest');
        assert.equal((await lease(runtime, headers, runId, { action: 'heartbeat', writerId: 'writer-a', token: 1 })).status, 200);
        const stale = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId2 });
        assert.equal(stale.status, 409, JSON.stringify(stale.body));
        assert.equal(stale.body.code, 'integration/approval-stale');
        assert.equal(stale.body.details.approvedDigest, digest);
        assert.equal(stale.body.details.digest, drift.body.approvalDigest);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha, 'stale approval moved no ref');
        assert.equal(worktreeCount(target), 1);
        let staleStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(staleStatus.body.candidate.status, 'queued');
        assert.equal(staleStatus.body.candidate.attempts, 0);
        const seqAfterStale = staleStatus.body.queue.seq;
        const revisionAfterStale = staleStatus.body.revision;

        // Expired approval => fail with zero ref change.
        const expiring = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, ttlMs: 1000 }, headers);
        assert.equal(expiring.status, 200, JSON.stringify(expiring.body));
        const approvalId3 = expiring.body.approvalId;
        assert.equal(expiring.body.digest, drift.body.approvalDigest);
        clockOffset += 5000;
        const expired = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId3 });
        assert.equal(expired.status, 409, JSON.stringify(expired.body));
        assert.equal(expired.body.code, 'integration/approval-expired');
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), ownerSha, 'expired approval moved no ref');
        assert.equal(worktreeCount(target), 1);
        staleStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(staleStatus.body.candidate.status, 'queued');
        assert.equal(staleStatus.body.candidate.attempts, 0);
        assert.equal(staleStatus.body.queue.seq, seqAfterStale);
        assert.equal(staleStatus.body.revision, revisionAfterStale);

        // Fresh approval over the current digest: rebase + real combined checks + delivery once.
        const approved4 = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, ttlMs: 60000, expectedDigest: staleStatus.body.approvalDigest }, headers);
        assert.equal(approved4.status, 200, JSON.stringify(approved4.body));
        const approvalId4 = approved4.body.approvalId;
        const delivered = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId4 });
        assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
        assert.equal(delivered.body.integrationStatus, 'integrated');
        const integratedSha = delivered.body.integratedSha;
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(git(target, ['rev-parse', `${integratedSha}^`]), ownerSha, 'candidate was rebased onto the owner tip');
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha, 'no push');
        assert.equal(delivered.body.approval.approvalId, approvalId4);
        assert.ok(delivered.body.approval.consumedAt);
        assert.equal(delivered.body.approval.consumedBy, runtime.bootstrap.owner.id);
        assert.equal(delivered.body.binding.approval.approvalId, approvalId4);

        const finalDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.ok(finalDoc.approvals[approvalId4].consumedAt);
        assert.equal(finalDoc.approvals[approvalId4].consumedBy, runtime.bootstrap.owner.id);
        assert.equal(finalDoc.approvals[approvalId1].consumedAt, null, 'superseded approval was never consumed');
        assert.equal(finalDoc.approvals[approvalId2].consumedAt, null, 'stale approval was never consumed');
        assert.equal(finalDoc.approvals[approvalId3].consumedAt, null, 'expired approval was never consumed');
        const consumedAudit = finalDoc.audit.filter((entry) => entry.type === 'integration_approval_consumed' && entry.runId === runId);
        assert.equal(consumedAudit.length, 1, 'exactly one approval was consumed');
        assert.equal(consumedAudit[0].approvalId, approvalId4);
        assert.equal(consumedAudit[0].digest, approved4.body.digest);
        assert.equal(consumedAudit[0].correlationId, 'corr-w366-approval');
        assert.equal(finalDoc.audit.filter((entry) => entry.type === 'integration_approval_issued' && entry.runId === runId).length, 4);

        const lifecycleAfter = await getRun(runtime, headers, runId);
        assert.equal(lifecycleAfter.status, 'delivered');
        const integratingEvent = lifecycleAfter.events.find((event) => event.type === 'integration_integrating');
        assert.ok(integratingEvent);
        assert.deepEqual(integratingEvent.approval, { approvalId: approvalId4, digest: approved4.body.digest });
        assert.equal(integratingEvent.correlationId, 'corr-w366-approval');
        const deliveredEventIndex = lifecycleAfter.events.findIndex((event) => event.type === 'integration_delivered');
        assert.ok(lifecycleAfter.events[deliveredEventIndex].at >= integratingEvent.at);
        assert.equal(lifecycleAfter.delivery.integratedSha, integratedSha);

        // Idempotent replay of a delivered integrate does not re-consume the approval or move the ref.
        const statBeforeReplay = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        const replay = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId4 });
        assert.equal(replay.status, 200, JSON.stringify(replay.body));
        assert.equal(replay.body.idempotent, true);
        assert.equal(replay.body.integratedSha, integratedSha);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(replay.body.queueDigest, statBeforeReplay.body.queueDigest);
        const afterReplayDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.equal(afterReplayDoc.audit.filter((entry) => entry.type === 'integration_approval_consumed' && entry.runId === runId).length, 1);
        assert.equal((await getRun(runtime, headers, runId)).revision, lifecycleAfter.revision);
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

test('SW-366 G1 replay: an approval consumed by a claimed attempt that then crashed cannot be replayed after the owner releases the lease and requeues; replay fails with zero ref change and a fresh approval delivers', async () => {
  const provider = await startIdp();
  try {
    await withOwnerEnv('fix-g1-replay', async ({ root, repos }) => {
      const BASE = "export function triple(x) { return x; }\n";
      const CORRECT = "export function triple(x) { return x * 3; }\n";
      const TEST = [
        "import assert from 'node:assert/strict';",
        "import { triple } from './feature.mjs';",
        "assert.equal(triple(3), 9);",
        "console.log('w366-replay ok');",
        '',
      ].join('\n');
      const baseRepo = makeRepo(root, repos, 'replay-base', { 'feature.mjs': BASE });
      const bare = makeBare(root, repos, baseRepo, 'replay-origin.git');
      const target = cloneRepo(root, repos, bare, 'replay-target', 'safeguard');
      const workspace = cloneRepo(root, repos, bare, 'replay-ws');
      const baseSha = git(bare, ['rev-parse', 'refs/heads/main']);
      let failFirstCheck = true;
      const runner = (argv, opts) => {
        if (failFirstCheck) {
          failFirstCheck = false;
          throw new Error('SW-366 fixture: synthetic check-runner crash after the claim was persisted');
        }
        const res = spawnSync(argv[0], argv.slice(1), {
          cwd: opts.cwd, encoding: 'utf8', timeout: opts.timeoutMs ?? 120000, maxBuffer: 8 * 1024 * 1024,
          env: { ...process.env, CI: '1' },
        });
        return {
          exitCode: Number.isInteger(res.status) ? res.status : 1,
          output: `${res.stdout ?? ''}${res.stderr ?? ''}${res.error ? `\nspawn error: ${res.error.message}` : ''}`,
          timedOut: res.error?.code === 'ETIMEDOUT', denied: false, durationMs: 1,
        };
      };
      const model = makeScriptedModel({
        scenarios: [{
          match: 'MARKER-W366-REPLAY',
          steps: [
            writeStep('feature.mjs', CORRECT), writeStep('test.mjs', TEST),
            runStep(['node', '--test', 'test.mjs']), finishStep('Approval replay candidate.'),
          ],
        }],
      });
      const runtime = openRuntime({
        dir: root, provider, model,
        extra: { v7RequireIntegrationApproval: true, v7IntegrationRunCommand: runner },
      });
      try {
        const { app, db } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const owner = await signIn(app);
        const headers = { cookie: owner.cookie };
        const projectId = await createProject(runtime, 'SW-366 approval replay', headers, workspace);
        const plan = planBody(projectId, {
          title: 'SW-366 approval replay candidate',
          correlationId: 'corr-w366-replay',
          goal: 'MARKER-W366-REPLAY change triple() to triple its argument and add a passing test',
          instructions: 'Edit feature.mjs and add test.mjs, then run node --test test.mjs.',
          criteria: [
            artifactCriterion('crit-feature-artifact', 'feature.mjs', CORRECT),
            artifactCriterion('crit-test-artifact', 'test.mjs', TEST),
            testCriterion('crit-test', 'triple-tests', 'node --test test.mjs'),
          ],
        });
        const ready = await lifecycleToReady(runtime, headers, plan);
        const runId = ready.runId;
        const enq = await enqueue(runtime, headers, runId, { repository: target, targetBranch: 'main', writerId: 'writer-a' });
        assert.equal(enq.status, 200, JSON.stringify(enq.body));
        const candidateId = enq.body.binding.candidateId;
        const statusBefore = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        const approved1 = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, ttlMs: 60000, expectedDigest: statusBefore.body.approvalDigest }, headers);
        assert.equal(approved1.status, 200, JSON.stringify(approved1.body));
        const approvalId1 = approved1.body.approvalId;

        // The claim is persisted and the approval consumed BEFORE checks run; the
        // synthetic runner throw leaves the candidate integrating with token 1.
        const crashed = await integrate(runtime, headers, runId, { writerId: 'writer-a', token: 1, approvalId: approvalId1 });
        assert.equal(crashed.status, 409, JSON.stringify(crashed.body));
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha, 'the crashed attempt moved no ref');
        assert.equal(worktreeCount(target), 1, 'the disposable workspace was disposed');
        const afterCrashStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(afterCrashStatus.body.candidate.status, 'integrating');
        assert.equal(afterCrashStatus.body.candidate.attempts, 1);
        assert.equal(afterCrashStatus.body.candidate.activeAttempt.token, 1);
        assert.equal(afterCrashStatus.body.lease.candidateId, candidateId);
        const docAfterCrash = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.ok(docAfterCrash.approvals[approvalId1].consumedAt, 'approval was consumed with the persisted claim');
        assert.equal(docAfterCrash.approvals[approvalId1].consumedBy, runtime.bootstrap.owner.id);
        const crashRun = await getRun(runtime, headers, runId);
        assert.equal(crashRun.status, 'ready_for_integration');
        assert.equal(crashRun.delivery, null);
        assert.equal(crashRun.events.filter((event) => event.type === 'integration_integrating').length, 1);
        assert.ok(crashRun.events.some((event) => event.type === 'integration_integrating' && event.approval?.approvalId === approvalId1));

        // Owner safely releases the integrating claim and requeues it, then acquires a fresh writer token.
        const released = await lease(runtime, headers, runId, { action: 'release', writerId: 'writer-a', token: 1 });
        assert.equal(released.status, 200, JSON.stringify(released.body));
        const acquired = await lease(runtime, headers, runId, { action: 'acquire', writerId: 'writer-retry' });
        assert.equal(acquired.status, 200, JSON.stringify(acquired.body));
        assert.equal(acquired.body.ownershipToken, 2);
        const beforeReplayStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(beforeReplayStatus.body.candidate.status, 'queued');
        assert.equal(beforeReplayStatus.body.candidate.attempts, 1);
        const seqBeforeReplay = beforeReplayStatus.body.queue.seq;
        const revisionBeforeReplay = beforeReplayStatus.body.revision;

        // Replaying the already-consumed approval on the requeued candidate fails before any claim/ref change.
        const replay = await integrate(runtime, headers, runId, { writerId: 'writer-retry', token: 2, approvalId: approvalId1 });
        assert.equal(replay.status, 409, JSON.stringify(replay.body));
        assert.equal(replay.body.code, 'integration/approval-consumed');
        assert.equal(replay.body.details.approvalId, approvalId1);
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), baseSha, 'replayed approval moved no ref');
        assert.equal(worktreeCount(target), 1);
        const afterReplayStatus = await request(app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}/integration/status`, undefined, headers);
        assert.equal(afterReplayStatus.body.candidate.status, 'queued');
        assert.equal(afterReplayStatus.body.candidate.attempts, 1, 'replayed approval never claimed');
        assert.equal(afterReplayStatus.body.queue.seq, seqBeforeReplay, 'replayed approval mutated no queue state');
        const afterReplayRun = await getRun(runtime, headers, runId);
        assert.equal(afterReplayRun.revision, revisionBeforeReplay, 'replayed approval wrote no lifecycle event');
        assert.equal(afterReplayRun.events.filter((event) => event.type === 'integration_integrating').length, 1);

        // A fresh owner approval over the current digest is consumed once and delivers via the real runner.
        const approved2 = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/integration/approve`, { confirm: true, expectedDigest: afterReplayStatus.body.approvalDigest, reason: 'fresh approval after crash' }, headers);
        assert.equal(approved2.status, 200, JSON.stringify(approved2.body));
        const approvalId2 = approved2.body.approvalId;
        assert.notEqual(approvalId2, approvalId1);
        const delivered = await integrate(runtime, headers, runId, { writerId: 'writer-retry', token: 2, approvalId: approvalId2 });
        assert.equal(delivered.status, 200, JSON.stringify(delivered.body));
        assert.equal(delivered.body.integrationStatus, 'integrated');
        const integratedSha = delivered.body.integratedSha;
        assert.equal(git(target, ['rev-parse', 'refs/heads/main']), integratedSha);
        assert.equal(git(target, ['rev-parse', `${integratedSha}^`]), baseSha);
        assert.equal(git(bare, ['rev-parse', 'refs/heads/main']), baseSha, 'no push');
        assert.equal(delivered.body.candidate.attempts, 2, 'the fresh approval claim is attempt 2');
        assert.equal(delivered.body.binding.approval.approvalId, approvalId2);
        const finalDoc = JSON.parse(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SETTINGS_KEY).value_json);
        assert.equal(finalDoc.audit.filter((entry) => entry.type === 'integration_approval_consumed' && entry.approvalId === approvalId1).length, 1, 'first approval consumed exactly once');
        assert.equal(finalDoc.audit.filter((entry) => entry.type === 'integration_approval_consumed' && entry.approvalId === approvalId2).length, 1, 'fresh approval consumed exactly once');
        assert.ok(finalDoc.approvals[approvalId1].consumedAt);
        assert.ok(finalDoc.approvals[approvalId2].consumedAt);
        assert.equal(finalDoc.queue.queues[delivered.body.queue.key].candidates[candidateId].status, 'integrated');
      } finally {
        await closeRuntime(runtime);
      }
    });
  } finally {
    await provider.close();
  }
});

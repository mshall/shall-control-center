// V7.1 P0-01 / P0-08 — real local worker lifecycle evidence.
//
// Every runtime uses a temp SQLite file through all 70 migrations, a temp
// dataDir, a temp git repository, the gated loopback test IdP for the owner
// session and a DETERMINISTIC LOCAL FAKE MODEL (scripted JSON tool calls — no
// external provider, no real model, no network). The model output only drives
// LocalCodingAgent's real tool loop: files are written, `node --test` is
// really executed and the evidence the lifecycle consumes is derived from
// those actual bytes/exit codes. Lifecycle review evidence is collected by a
// deterministic local acceptance checker in a fresh copy of the workspace
// (not by trusting conversational model text).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { localAIAdmissionTestOptions } from './localAIAdmissionFixture.js'; // W887: synthetic trusted evidence/telemetry for the allowed local coding fixture path
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  LIFECYCLE_EVIDENCE_SCHEMA, collectArtifactEvidence, buildLifecycleResult,
  lifecycleEvidenceBindingMismatch, copyWorkspaceForReview,
} from '../src/lifecycleEvidence.js';

const BASELINE = 'export function double(x) { return x; }\n';
const BUGGY = 'export function double(x) { return x + 1; }\n';
const CORRECT = 'export function double(x) { return x * 2; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  "assert.equal(double(2), 4, 'double(2) must be 4');",
  "assert.equal(double(-3), -6);",
  "console.log('feature-tests ok');",
  '',
].join('\n');
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const CORRECT_SHA = sha256(CORRECT);
const BUGGY_SHA = sha256(BUGGY);
const SECRET_MARKER = 'W266_SYNTHETIC_SECRET_MARKER_do_not_hash_9b2f';

// ---------------------------------------------------------------------------
// Loopback test IdP helpers (same gated flow as the other V7.1 tests)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w266re.apps.googleusercontent.com';
const CLIENT_SECRET = 'w266-real-evidence-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43172/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-2661', email: 'w266-owner@example.invalid', email_verified: true, name: 'W266 Owner' });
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
      users: [OWNER_USER], issuer: ISSUER,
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
async function linkIdentity(runtime, subject) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w266-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId: runtime.bootstrap.owner.id, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId: runtime.bootstrap.owner.id, issuer: ISSUER, subject, idempotencyKey: `w266-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w266-test-verified-identity' } });
}

// ---------------------------------------------------------------------------
// Test helpers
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

/** Temp git repository with a clean baseline commit. */
function makeRepo(label, { packageJson, testContent = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), `shall-w266-repo-${label}-`));
  writeFileSync(join(dir, 'package.json'), JSON.stringify(packageJson ?? {
    name: `w266-${label}`, private: true, type: 'module', scripts: { test: 'node --test' },
  }));
  writeFileSync(join(dir, 'feature.mjs'), BASELINE);
  if (testContent !== null) writeFileSync(join(dir, 'test.mjs'), testContent);
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'w266@shall.invalid']);
  git(dir, ['config', 'user.name', 'W266 Fixture']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['add', '.']);
  git(dir, ['commit', '-qm', 'fixture baseline']);
  return dir;
}

/**
 * Deterministic LOCAL fake model: it emits JSON tool calls only. It is not a
 * provider or a real model; the LocalCodingAgent executes its write_file /
 * run_command / finish calls through the real allowlisted tool loop.
 */
function makeScriptedModel({ calls, implement, correction, chatReply = 'unexpected chat model call' }) {
  return async ({ messages, chat }) => {
    calls.push({ chat: Boolean(chat) });
    if (chat) return chatReply;
    const firstUser = messages.find((message) => message.role === 'user')?.content ?? '';
    const isCorrection = firstUser.includes('# Vanthor lifecycle correction task');
    const spec = isCorrection ? correction : implement;
    const steps = [{ tool: 'write_file', args: { path: 'feature.mjs', content: spec.content } }];
    if (spec.writeTest !== false) steps.push({ tool: 'write_file', args: { path: 'test.mjs', content: TEST_JS } });
    if (spec.runTest !== false) steps.push({ tool: 'run_command', args: { argv: ['node', '--test', 'test.mjs'] } });
    steps.push({ tool: 'finish', args: { summary: spec.summary ?? 'Fixture local model completed the task.' } });
    const step = messages.filter((message) => message.role === 'assistant').length;
    const next = steps[Math.min(step, steps.length - 1)];
    return JSON.stringify(next);
  };
}

function makePlan(projectId, overrides = {}) {
  const base = {
    projectId,
    title: 'Add doubling helper (real local evidence)',
    correlationId: 'corr-w266-doubling',
    goal: { id: 'goal-w266-double', revision: 'g1', statement: 'Add a double() helper that passes the real acceptance test and matches the accepted artifact hash.' },
    tasks: [{
      id: 'task-impl',
      title: 'Implement double() in feature.mjs',
      instructions: 'Create feature.mjs exporting double(x). The acceptance test is test.mjs.',
      role: 'backend-engineer', identity: 'engineer-1',
      acceptanceCriteria: [
        { id: 'crit-artifact', statement: 'feature.mjs matches the accepted SHA-256 hash', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: CORRECT_SHA } },
        { id: 'crit-tests', statement: 'the feature-tests check exits 0', verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
      ],
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
  const merged = { ...base, ...overrides };
  delete merged.correlationIdSuffix;
  return merged;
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

async function startAndIdle(runtime, timeoutMs = 15_000) {
  runtime.scheduler.start();
  const idle = await runtime.scheduler.whenIdle({ timeoutMs });
  assert.equal(idle, true, 'the existing prompt scheduler did not become idle');
  await runtime.scheduler.stop({ timeoutMs: 2000 });
}

function openAugmentedRuntime({ dir, modelCall, provider }) {
  const runtime = createApp({
    dbPath: join(dir, 'lifecycle.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: () => Date.now(), v7HostResourceFacts: () => ({}),
    authTestIdp: provider,
    v7LifecycleLeaseMs: 10 * 60 * 1000,
    scheduler: { pollMs: 5, heartbeatMs: 200, leaseMs: 10000, monitorMs: 20 },
    codingModelCall: modelCall,
    ...localAIAdmissionTestOptions(['qwen3-coder:30b']), // W887: scripted local coding fixture runs through governed admission with synthetic trusted evidence/telemetry
  });
  runtime.db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES ('m_w266_local','ollama','qwen3-coder:30b','Qwen','active')").run();
  return runtime;
}

async function withOwnerRuntime(provider, label, body) {
  // The test runner sets NODE_TEST_CONTEXT for its own child processes; a
  // nested `node --test` (the LocalCodingAgent's real verification command)
  // would otherwise exit 0 without running tests. Remove it only for the
  // duration of this test's child commands.
  const savedNodeTestContext = process.env.NODE_TEST_CONTEXT;
  delete process.env.NODE_TEST_CONTEXT;
  try {
    return await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), `shall-w266-${label}-`));
      let runtime = null;
      try {
        return await body({
          dir,
          open: (modelCall) => { runtime = openAugmentedRuntime({ dir, modelCall, provider }); return runtime; },
          getRuntime: () => runtime,
        });
      } finally {
        if (runtime) {
          try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* already stopped */ }
          try { runtime.db.close(); } catch { /* closed */ }
        }
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  } finally {
    if (savedNodeTestContext === undefined) delete process.env.NODE_TEST_CONTEXT;
    else process.env.NODE_TEST_CONTEXT = savedNodeTestContext;
  }
}

const ownerHeadersFor = (owner) => ({ cookie: owner.cookie });

// ---------------------------------------------------------------------------
// 1. Positive: real LocalCodingAgent file hashes + real test exit codes ->
//    deterministic local review evidence -> ready_for_integration
// ---------------------------------------------------------------------------
test('V7.1 P0-01 real evidence: LocalCodingAgent changed-file hashes + executed test exit codes progress lifecycle to ready_for_integration; secret-like paths/content never enter evidence', async () => {
  const provider = await startIdp();
  try {
    await withOwnerRuntime(provider, 'positive', async ({ dir, open }) => {
      const repo = makeRepo('positive');
      const calls = [];
      const model = makeScriptedModel({
        calls, implement: { content: CORRECT, summary: 'Implemented double(). All tests pass.' },
        correction: { content: CORRECT },
      });
      const runtime = open(model, repo);
      const { app, db } = runtime;
      assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
      await linkIdentity(runtime, OWNER_USER.sub);
      const owner = await signIn(app);
      const headers = ownerHeadersFor(owner);
      const projectId = await createProject(runtime, 'W266 real evidence positive', headers, repo);
      // Two untracked secret-like files exist in the workspace: one excluded by
      // path, one by content. They are never artifact-hash input.
      writeFileSync(join(repo, '.env'), `W266_ENV_SECRET_MARKER=${SECRET_MARKER}\n`);
      writeFileSync(join(repo, 'memo.txt'), `password: ${SECRET_MARKER}\n`);

      const created = await request(app, 'POST', '/api/v1/v7/lifecycle/runs', makePlan(projectId, { correlationId: 'corr-w266-positive' }), headers);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const runId = created.body.runId;
      const started = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
        expectedRevision: created.body.revision, confirm: true, commandId: 'w266-positive-run',
      }, headers);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      assert.equal(started.body.status, 'executing');
      const promptRows = () => db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId);
      assert.equal(promptRows().length, 1);
      assert.equal(promptRows()[0].mode, 'execute');
      assert.match(promptRows()[0].prompt_text, /^# Vanthor lifecycle implement task/);

      await startAndIdle(runtime);
      let view = await getRun(runtime, headers, runId);
      assert.equal(view.tasks[0].status, 'evidence_recorded', JSON.stringify({ block: view.blockReason, events: view.events.slice(-12), prompts: promptRows().map((row) => ({ id: row.id, status: row.status, error: row.error, steps: row.steps_json })) }));
      assert.equal(view.tasks[0].outcome.criteriaSatisfied, true, JSON.stringify({ criteria: view.tasks[0].criterionResults, steps: promptRows().map((row) => row.steps_json) }));
      assert.deepEqual(view.tasks[0].criterionResults.map((c) => c.satisfied), [true, true]);
      const implEntries = view.evidence.filter((entry) => entry.source === 'implementation' && entry.attempt === 1);
      assert.equal(implEntries.length, 2);
      const artifactObserved = implEntries.find((entry) => entry.criterionId === 'crit-artifact').observed;
      assert.equal(artifactObserved.sha256, CORRECT_SHA, 'hash comes from the actual file bytes');
      assert.equal(artifactObserved.bytes, Buffer.byteLength(CORRECT));
      assert.equal(artifactObserved.name, 'feature.mjs');
      const testObserved = implEntries.find((entry) => entry.criterionId === 'crit-tests').observed;
      assert.equal(testObserved.exitCode, 0, 'exit code comes from the actual executed command receipt');
      assert.match(testObserved.outputSha256, /^[a-f0-9]{64}$/);
      assert.equal(readFileSync(join(repo, 'feature.mjs'), 'utf8'), CORRECT);
      // Secret-like files were never artifact evidence.
      assert.equal(JSON.stringify(view).includes('.env'), false);
      assert.equal(JSON.stringify(view).includes(SECRET_MARKER), false);
      assert.equal(promptRows().some((row) => String(row.metadata_json).includes(SECRET_MARKER)), false);
      assert.equal(promptRows().some((row) => String(row.prompt_text).includes(SECRET_MARKER)), false);

      // advance -> independent lifecycle review prompt (its own mode/role)
      const reviewAdvance = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
        expectedRevision: view.revision, commandId: 'w266-positive-advance-review',
      }, headers);
      assert.equal(reviewAdvance.status, 200, JSON.stringify(reviewAdvance.body));
      assert.equal(reviewAdvance.body.status, 'review');
      const reviewPromptId = reviewAdvance.body.reviewState.promptId;
      const reviewPromptRow = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(reviewPromptId);
      assert.equal(reviewPromptRow.mode, 'review');
      assert.match(reviewPromptRow.prompt_text, /^# Vanthor independent lifecycle review/);
      await startAndIdle(runtime);
      view = await getRun(runtime, headers, runId);
      assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason));
      assert.equal(view.reviewState.lastResult.verdict, 'pass');
      assert.equal(view.reviewState.lastResult.criteriaSatisfied, true);
      assert.equal(view.prDraft.status, 'draft_metadata_only');
      assert.equal(view.prDraft.integration, 'not_performed');
      assert.equal(view.prDraft.mergeRequested, false);
      const reviewEntries = view.evidence.filter((entry) => entry.source === 'review');
      assert.equal(reviewEntries.length, 2);
      assert.ok(reviewEntries.every((entry) => entry.satisfied === true));
      assert.equal(reviewEntries.find((entry) => entry.criterionId === 'crit-artifact').observed.sha256, CORRECT_SHA);
      assert.equal(reviewEntries.find((entry) => entry.criterionId === 'crit-tests').observed.exitCode, 0);
      const reviewReceipt = view.receipts.find((receipt) => receipt.kind === 'prompt_outcome' && receipt.promptId === reviewPromptId);
      assert.equal(reviewReceipt.provider, 'local-evidence-review');
      assert.equal(reviewReceipt.model, 'local-deterministic-acceptance-checker');
      assert.equal(calls.some((call) => call.chat === true), false, 'review does not trust a conversational model claim');
      assert.equal(calls.length >= 4, true, 'the deterministic local model drove the real LocalCodingAgent tool loop');
      assert.equal(promptRows().length, 2, 'no new scheduler/queue was created: one implementation + one review prompt');
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Seeded failing test -> finding -> correction -> fresh evidence -> ready
// ---------------------------------------------------------------------------
test('V7.1 P0-01 real evidence: seeded failing test -> review finding -> bounded correction -> fresh attempt-2 evidence -> ready; stale attempt delivery rejected', async () => {
  const provider = await startIdp();
  try {
    await withOwnerRuntime(provider, 'correction', async ({ open }) => {
      const repo = makeRepo('correction');
      const calls = [];
      const model = makeScriptedModel({
        calls, implement: { content: BUGGY, summary: 'Implemented double(), seeded defect.' },
        correction: { content: CORRECT, summary: 'Corrected double() and re-ran the test.' },
      });
      const runtime = open(model, repo);
      const { app, db } = runtime;
      await linkIdentity(runtime, OWNER_USER.sub);
      const owner = await signIn(app);
      const headers = ownerHeadersFor(owner);
      const projectId = await createProject(runtime, 'W266 real evidence correction', headers, repo);
      const created = await request(app, 'POST', '/api/v1/v7/lifecycle/runs', makePlan(projectId, { correlationId: 'corr-w266-correction' }), headers);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const runId = created.body.runId;
      const started = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
        expectedRevision: created.body.revision, confirm: true, commandId: 'w266-correction-run',
      }, headers);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      await startAndIdle(runtime);
      let view = await getRun(runtime, headers, runId);
      const implPromptId = view.tasks[0].promptId;
      assert.equal(view.tasks[0].status, 'evidence_recorded');
      assert.equal(view.tasks[0].outcome.criteriaSatisfied, false);
      const firstArtifact = view.evidence.find((entry) => entry.source === 'implementation' && entry.criterionId === 'crit-artifact');
      const firstTest = view.evidence.find((entry) => entry.source === 'implementation' && entry.criterionId === 'crit-tests');
      assert.equal(firstArtifact.observed.sha256, BUGGY_SHA);
      assert.equal(firstTest.observed.exitCode, 1, JSON.stringify({ firstTest, steps: db.prepare('SELECT id, steps_json, status, error FROM prompt_runs WHERE project_id = ? ORDER BY created_at, rowid').all(projectId).map((row) => ({ id: row.id, status: row.status, error: row.error, steps: row.steps_json })) }));
      assert.equal(firstTest.satisfied, false);

      // advance -> review. The deterministic local reviewer runs the real
      // acceptance test in a fresh workspace copy and reports the defect.
      let adv = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
        expectedRevision: view.revision, commandId: 'w266-correction-review-1',
      }, headers);
      assert.equal(adv.status, 200, JSON.stringify(adv.body));
      assert.equal(adv.body.status, 'review');
      await startAndIdle(runtime);
      view = await getRun(runtime, headers, runId);
      assert.equal(view.status, 'correction', JSON.stringify(view.blockReason));
      assert.equal(view.reviewState.lastResult.verdict, 'defect');
      assert.equal(view.reviewState.lastResult.criteriaSatisfied, false);
      assert.ok(view.findings.some((finding) => finding.criterionId === 'crit-tests' && finding.status === 'open'));
      assert.ok(view.findings.some((finding) => finding.criterionId === 'crit-artifact' && finding.status === 'open'));

      // advance -> bounded correction attempt 2
      adv = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
        expectedRevision: view.revision, commandId: 'w266-correction-attempt-2',
      }, headers);
      assert.equal(adv.status, 200, JSON.stringify(adv.body));
      assert.equal(adv.body.status, 'correction');
      assert.equal(adv.body.correctionsUsed, 1);
      await startAndIdle(runtime);
      view = await getRun(runtime, headers, runId);
      assert.equal(view.tasks[0].attempt, 2);
      assert.equal(view.tasks[0].status, 'evidence_recorded', JSON.stringify({ block: view.blockReason, criteria: view.tasks[0].criterionResults }));
      assert.equal(view.tasks[0].outcome.criteriaSatisfied, true, JSON.stringify(view.tasks[0].criterionResults));
      const correctionEntries = view.evidence.filter((entry) => entry.source === 'correction' && entry.attempt === 2);
      assert.equal(correctionEntries.length, 2);
      assert.ok(correctionEntries.every((entry) => entry.satisfied === true));
      assert.equal(correctionEntries.find((entry) => entry.criterionId === 'crit-artifact').observed.sha256, CORRECT_SHA);
      assert.equal(correctionEntries.find((entry) => entry.criterionId === 'crit-tests').observed.exitCode, 0);
      assert.notEqual(correctionEntries.find((entry) => entry.criterionId === 'crit-artifact').observed.sha256, firstArtifact.observed.sha256);
      assert.equal(view.evidence.filter((entry) => entry.source === 'correction').every((entry) => entry.attempt === 2), true);
      assert.equal(JSON.stringify(view).includes(BUGGY_SHA), true, 'the prior attempt evidence is retained for audit only');

      // advance -> re-review; fresh reviewer evidence (own pass) -> ready
      adv = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
        expectedRevision: view.revision, commandId: 'w266-correction-rereview',
      }, headers);
      assert.equal(adv.status, 200, JSON.stringify(adv.body));
      assert.equal(adv.body.status, 're_review');
      await startAndIdle(runtime);
      view = await getRun(runtime, headers, runId);
      assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason));
      assert.equal(view.reviewState.lastResult.verdict, 'pass');
      assert.equal(view.reviewState.attempt, 2);
      const rereviewEntries = view.evidence.filter((entry) => entry.source === 'review' && entry.attempt === 2);
      assert.equal(rereviewEntries.length, 2);
      assert.ok(rereviewEntries.every((entry) => entry.satisfied === true));
      assert.ok(view.findings.every((finding) => finding.status === 'resolved'));

      // A late delivery from the attempt-1 prompt/evidence is rejected after
      // the current attempt moved on (never mutates the current evidence).
      const implRow = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(implPromptId);
      const late = runtime.v7Lifecycle.recordPromptOutcome(implRow, { ownerId: 'late-worker' }, {
        status: 'completed',
        output: 'late attempt-1 evidence',
        lifecycleResult: {
          schema: LIFECYCLE_EVIDENCE_SCHEMA, runId, correlationId: `corr-w266-correction`,
          planRevision: view.planRevision, phase: 'implement', attempt: 1, taskId: 'task-impl',
          evidence: {
            artifacts: [{ name: 'feature.mjs', sha256: CORRECT_SHA, bytes: Buffer.byteLength(CORRECT) }],
            tests: [{ name: 'feature-tests', command: 'node --test test.mjs', exitCode: 0 }],
          },
        },
      });
      assert.equal(late.accepted, false);
      assert.equal(late.code, 'lifecycle/stale-attempt');
      assert.equal((await getRun(runtime, headers, runId)).status, 'ready_for_integration');
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 3. Negative: stale-attempt review evidence rejected; no receipt stays blocked
// ---------------------------------------------------------------------------
test('V7.1 P0-08 stale-attempt reviewer evidence is rejected and cannot make the lifecycle ready', async () => {
  const provider = await startIdp();
  try {
    await withOwnerRuntime(provider, 'stale-binding', async ({ open }) => {
      const repo = makeRepo('stale-binding');
      const calls = [];
      const model = makeScriptedModel({ calls, implement: { content: CORRECT }, correction: { content: CORRECT } });
      const runtime = open(model, repo);
      const { app } = runtime;
      await linkIdentity(runtime, OWNER_USER.sub);
      const owner = await signIn(app);
      const headers = ownerHeadersFor(owner);
      const projectId = await createProject(runtime, 'W266 stale review evidence', headers, repo);
      const created = await request(app, 'POST', '/api/v1/v7/lifecycle/runs', makePlan(projectId, {
        correlationId: 'corr-w266-stale-binding', maxCorrections: 0,
      }), headers);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const runId = created.body.runId;
      const started = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
        expectedRevision: created.body.revision, confirm: true, commandId: 'w266-stale-run',
      }, headers);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      await startAndIdle(runtime);
      let view = await getRun(runtime, headers, runId);
      assert.equal(view.tasks[0].outcome.criteriaSatisfied, true);

      // Simulate a stale-evidence delivery: the review lifecycleResult claims
      // attempt 0 while the authenticated link is review attempt 1.
      const original = runtime.v7Lifecycle.recordPromptOutcome;
      let tainted = 0;
      runtime.v7Lifecycle.recordPromptOutcome = (row, ctx, outcome) => {
        let meta = {};
        try { meta = JSON.parse(row.metadata_json ?? '{}'); } catch { /* ignore */ }
        if (meta?.lifecycle?.phase === 'review' && outcome?.lifecycleResult) {
          tainted += 1;
          const stale = { ...outcome.lifecycleResult, attempt: 0 };
          return original(row, ctx, { ...outcome, lifecycleResult: stale });
        }
        return original(row, ctx, outcome);
      };

      const adv = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
        expectedRevision: view.revision, commandId: 'w266-stale-review-advance',
      }, headers);
      assert.equal(adv.status, 200, JSON.stringify(adv.body));
      assert.equal(adv.body.status, 'review');
      await startAndIdle(runtime);
      view = await getRun(runtime, headers, runId);
      assert.equal(tainted, 1, 'the review lifecycle outcome carried the stale attempt binding');
      assert.equal(view.status, 'blocked');
      assert.equal(view.blockReason.code, 'lifecycle/corrections-exhausted');
      assert.equal(view.reviewState.lastResult.verdict, 'defect');
      assert.equal(view.reviewState.lastResult.criteriaSatisfied, false);
      assert.equal(view.prDraft, null);
      const rejected = view.events.filter((event) => event.type === 'evidence_rejected');
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].code, 'lifecycle/stale-evidence');
      assert.equal(rejected[0].field, 'attempt');
      assert.equal(rejected[0].expected, 1);
      assert.equal(rejected[0].declared, 0);
      assert.ok(view.findings.some((finding) => finding.code === 'acceptance-evidence-not-verified'));
      const reviewOutcomeReceipt = view.receipts.find((receipt) => receipt.kind === 'prompt_outcome' && receipt.phase === 'review');
      assert.equal(reviewOutcomeReceipt.evidenceRejected, 'lifecycle/stale-evidence');
    });
  } finally {
    await provider.close();
  }
});

test('V7.1 P0-08 a worker without a real test receipt cannot make the lifecycle ready (claimed completion only -> blocked; no fabricated test evidence)', async () => {
  const provider = await startIdp();
  try {
    await withOwnerRuntime(provider, 'no-receipt', async ({ open }) => {
      // No test script / no test file: LocalCodingAgent returns
      // implemented_unverified and no test command is executed.
      const repo = makeRepo('no-receipt', { packageJson: { name: 'w266-no-receipt', private: true, type: 'module' } });
      const calls = [];
      const model = makeScriptedModel({
        calls,
        implement: { content: CORRECT, writeTest: false, runTest: false, summary: 'All acceptance criteria PASSED. Tests: feature-tests exit 0.' },
        correction: { content: CORRECT, writeTest: false, runTest: false },
      });
      const runtime = open(model, repo);
      const { app } = runtime;
      await linkIdentity(runtime, OWNER_USER.sub);
      const owner = await signIn(app);
      const headers = ownerHeadersFor(owner);
      const projectId = await createProject(runtime, 'W266 no test receipt', headers, repo);
      const created = await request(app, 'POST', '/api/v1/v7/lifecycle/runs', makePlan(projectId, {
        correlationId: 'corr-w266-no-receipt', maxCorrections: 0,
      }), headers);
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const runId = created.body.runId;
      const started = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
        expectedRevision: created.body.revision, confirm: true, commandId: 'w266-no-receipt-run',
      }, headers);
      assert.equal(started.status, 200, JSON.stringify(started.body));
      await startAndIdle(runtime);
      let view = await getRun(runtime, headers, runId);
      assert.equal(view.tasks[0].status, 'evidence_recorded');
      assert.equal(view.tasks[0].outcome.criteriaSatisfied, false, 'asserted summary text is not evidence');
      const criteria = view.tasks[0].criterionResults;
      assert.equal(criteria.find((criterion) => criterion.criterionId === 'crit-artifact').satisfied, true);
      const missingTest = criteria.find((criterion) => criterion.criterionId === 'crit-tests');
      assert.equal(missingTest.satisfied, false);
      assert.equal(missingTest.reason, 'test-evidence-missing', 'no real executed command receipt was emitted');
      assert.equal(missingTest.observed, null);
      assert.equal(JSON.stringify(view).includes('All acceptance criteria PASSED'), false, 'model claims are not persisted as evidence');
      assert.equal(view.evidence.some((entry) => entry.criterionId === 'crit-tests' && entry.source === 'implementation' && entry.observed), false);

      const adv = await request(app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, {
        expectedRevision: view.revision, commandId: 'w266-no-receipt-review',
      }, headers);
      assert.equal(adv.status, 200, JSON.stringify(adv.body));
      assert.equal(adv.body.status, 'review');
      await startAndIdle(runtime);
      view = await getRun(runtime, headers, runId);
      assert.notEqual(view.status, 'ready_for_integration');
      assert.equal(view.status, 'blocked');
      assert.equal(view.reviewState.lastResult.verdict, 'defect');
      assert.equal(view.reviewState.lastResult.criteriaSatisfied, false);
      assert.equal(view.prDraft, null);
      // The reviewer's own receipt is real (node test.mjs exits non-zero
      // because no test file exists) but still cannot satisfy expectExitCode 0.
      const reviewerTest = view.evidence.find((entry) => entry.source === 'review' && entry.criterionId === 'crit-tests');
      assert.ok(reviewerTest);
      assert.equal(reviewerTest.satisfied, false);
      assert.notEqual(reviewerTest.observed.exitCode, 0);
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 4. Pure module: canonical containment, secret exclusion, review verdict &
//    binding checks (no app/DB).
// ---------------------------------------------------------------------------
test('V7.1 P0-08 evidence module: path escapes/symlinks/secret-like inputs are rejected, review verdict requires its own observed evidence, stale binding detected', () => {
  const base = mkdtempSync(join(tmpdir(), 'shall-w266-evidence-pure-'));
  try {
    const root = join(base, 'repo');
    mkdirSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'feature.mjs'), CORRECT);
    writeFileSync(join(root, 'sub', 'nested.txt'), 'nested\n');
    writeFileSync(join(root, '.env'), `W266_ENV_SECRET=${SECRET_MARKER}\n`);
    writeFileSync(join(root, 'credentials.json'), `{"token":"${SECRET_MARKER}"}\n`);
    writeFileSync(join(root, 'memo.txt'), `password: ${SECRET_MARKER}\n`);
    writeFileSync(join(base, 'outside.txt'), 'outside bytes that must never be hashed\n');
    symlinkSync(join(base, 'outside.txt'), join(root, 'escape-link.txt'));

    const collected = collectArtifactEvidence({
      root,
      names: [
        'feature.mjs', './feature.mjs', 'sub/nested.txt',
        '../outside.txt', join(base, 'outside.txt'), 'sub/../outside.txt',
        'escape-link.txt', '.env', 'credentials.json', 'memo.txt', 'missing.txt',
      ],
    });
    assert.deepEqual(collected.artifacts.map((artifact) => artifact.name), ['feature.mjs', 'sub/nested.txt']);
    assert.equal(collected.artifacts[0].sha256, CORRECT_SHA);
    assert.ok(collected.skipped.some((entry) => entry.reason === 'path-escape'));
    assert.ok(collected.skipped.some((entry) => entry.reason === 'not-regular-file'));
    assert.ok(collected.skipped.some((entry) => entry.reason === 'protected'));
    assert.ok(collected.skipped.some((entry) => entry.reason === 'secret-content'));
    assert.ok(collected.skipped.some((entry) => entry.reason === 'missing'));
    assert.equal(JSON.stringify(collected).includes('outside bytes'), false);
    assert.equal(JSON.stringify(collected.artifacts).includes(SECRET_MARKER), false);

    // A forged changedFiles entry with an escape never becomes evidence.
    const link = { runId: 'lr_w266pure', correlationId: 'corr-pure', planRevision: 2, phase: 'correction', attempt: 2, taskId: 'task-impl', identity: 'engineer-1' };
    const criteria = [
      { id: 'crit-artifact', statement: 'hash matches', taskId: 'task-impl', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: CORRECT_SHA } },
      { id: 'crit-tests', statement: 'tests exit 0', taskId: 'task-impl', verification: { type: 'test', name: 'feature-tests', command: 'node --test test.mjs', expectExitCode: 0 } },
    ];
    const receipt = { argv: ['node', '--test', 'test.mjs'], exitCode: 0, outputSha256: sha256('feature-tests ok\n') };
    const built = buildLifecycleResult({
      link, criteria, root,
      changedFiles: ['feature.mjs', '../outside.txt', join(base, 'outside.txt'), '.env', 'memo.txt'],
      commandReceipts: [receipt],
    });
    assert.equal(built.schema, LIFECYCLE_EVIDENCE_SCHEMA);
    assert.deepEqual(built.evidence.artifacts.map((artifact) => artifact.name), ['feature.mjs']);
    assert.deepEqual(built.evidence.tests, [{ name: 'feature-tests', command: 'node --test test.mjs', exitCode: 0, outputSha256: receipt.outputSha256 }]);
    assert.equal(JSON.stringify(built).includes(SECRET_MARKER), false);
    assert.equal(lifecycleEvidenceBindingMismatch(link, built), null);
    assert.deepEqual(lifecycleEvidenceBindingMismatch(link, { ...built, attempt: 1 }), { field: 'attempt', expected: 2, declared: 1 });
    assert.deepEqual(lifecycleEvidenceBindingMismatch(link, { ...built, planRevision: 1 }), { field: 'planRevision', expected: 2, declared: 1 });
    // Missing binding fields on schema-tagged evidence are rejected.
    const missing = { ...built };
    delete missing.taskId;
    assert.deepEqual(lifecycleEvidenceBindingMismatch(link, missing), { field: 'taskId', expected: 'task-impl', declared: null });

    // Review: verdict derives only from the reviewer's own evidence. Claimed
    // text/fields are not an input to this function at all.
    const reviewLink = { ...link, phase: 'review', attempt: 1, taskId: null, identity: 'reviewer-1' };
    const pass = buildLifecycleResult({ link: reviewLink, criteria, root, review: true, commandReceipts: [receipt] });
    assert.equal(pass.verdict, 'pass');
    assert.equal(pass.reviewedBy, 'reviewer-1');
    assert.deepEqual(pass.findings, []);
    assert.equal(pass.taskId, null);
    const defect = buildLifecycleResult({ link: reviewLink, criteria, root, review: true, commandReceipts: [] });
    assert.equal(defect.verdict, 'defect');
    assert.deepEqual(defect.evidence.tests, [], 'no receipt -> no fabricated test evidence');
    assert.ok(defect.findings.some((finding) => finding.criterionId === 'crit-tests'));
    const wrongExit = buildLifecycleResult({ link: reviewLink, criteria, root, review: true, commandReceipts: [{ ...receipt, exitCode: 1 }] });
    assert.equal(wrongExit.verdict, 'defect');
    assert.ok(wrongExit.findings.some((finding) => finding.criterionId === 'crit-tests'));

    // The reviewer's copy excludes secret-like files and keeps safe bytes.
    const copy = join(base, 'review-copy');
    const copied = copyWorkspaceForReview(root, copy);
    assert.ok(copied.files >= 2);
    assert.equal(readFileSync(join(copy, 'feature.mjs'), 'utf8'), CORRECT);
    let copiedSecret = false;
    try { readFileSync(join(copy, '.env')); copiedSecret = true; } catch { /* expected */ }
    assert.equal(copiedSecret, false);
    let copiedLink = false;
    try { readFileSync(join(copy, 'escape-link.txt')); copiedLink = true; } catch { /* expected */ }
    assert.equal(copiedLink, false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

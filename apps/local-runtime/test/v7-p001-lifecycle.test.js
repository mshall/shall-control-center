// V7.1 P0-01 — lifecycle coordinator through the existing scheduler (first
// vertical slice). Every runtime uses a temp SQLite file through all 67
// migrations and a temp dataDir. The main flow uses the loopback test identity
// provider for owner authentication. The coding/review worker is a
// DETERMINISTIC LOCAL FIXTURE (not a real provider): it writes small real files,
// hashes them and runs `node test.mjs` in a temp directory; its structured
// lifecycleResult is the actual prompt worker result the scheduler returns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BUGGY = 'export function double(x) { return x + 1; }\n';
const CORRECT = 'export function double(x) { return x * 2; }\n';
const TEST_JS = [
  "import assert from 'node:assert/strict';",
  "import { double } from './feature.mjs';",
  'assert.equal(double(2), 4, "double(2) must be 4");',
  'assert.equal(double(-3), -6);',
  "console.log('feature-tests ok');",
  '',
].join('\n');
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const CORRECT_SHA = sha256(CORRECT);
const SECRET_MARKER = 'SYNTHETIC_PRIVATE_IMPLEMENTER_NOTE_DO_NOT_REVIEW_7f3c';
const BASE = Date.parse('2026-06-01T00:00:00Z');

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

function hashFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function runAcceptanceTest(dir) {
  const r = spawnSync(process.execPath, ['test.mjs'], { cwd: dir, encoding: 'utf8', timeout: 20_000 });
  return {
    exitCode: typeof r.status === 'number' ? r.status : 1,
    outputSha256: sha256(`${r.stdout ?? ''}${r.stderr ?? ''}`),
  };
}

/** Deterministic local fake worker. Real file writes, real hash, real child test. */
function makeFakeWorker(state) {
  const { artifactDir, stateDir, behavior = 'normal' } = state;
  return async (run, ctx) => {
    let meta = {};
    try { meta = JSON.parse(run.metadata_json ?? '{}'); } catch { /* no metadata */ }
    const link = meta.lifecycle ?? null;
    state.calls.push({
      id: run.id, phase: link?.phase ?? null, attempt: link?.attempt ?? null,
      role: run.requested_role ?? null, mode: run.mode ?? null,
      conversationId: run.conversation_id ?? null, promptText: run.prompt_text ?? '',
      workerOwner: ctx?.ownerId ?? null,
    });
    if (!link) return { status: 'completed', output: 'not a lifecycle prompt' };
    mkdirSync(artifactDir, { recursive: true });
    const featurePath = join(artifactDir, 'feature.mjs');
    const testPath = join(artifactDir, 'test.mjs');

    if (link.phase === 'implement') {
      if (state.gate) {
        state.gate.markStarted();
        await state.gate.promise;
      }
      if (behavior === 'declared') {
        writeFileSync(featurePath, BUGGY);
        writeFileSync(testPath, TEST_JS);
        return {
          status: 'completed',
          output: 'Implemented the feature. All acceptance criteria PASSED (self-declared only).',
          lifecycleResult: { declared: { allCriteriaMet: true } },
        };
      }
      // Seeded defect: buggy feature + the real acceptance test fails.
      writeFileSync(featurePath, BUGGY);
      writeFileSync(testPath, TEST_JS);
      const test = runAcceptanceTest(artifactDir);
      return {
        status: 'completed',
        output: 'Implemented double(); the fixture shipped a seeded defect. Objective evidence attached.',
        lifecycleResult: {
          evidence: {
            tests: [{ name: 'feature-tests', command: 'node test.mjs', exitCode: test.exitCode, outputSha256: test.outputSha256 }],
            artifacts: [{ name: 'feature.mjs', sha256: hashFile(featurePath), bytes: readFileSync(featurePath).length }],
          },
        },
      };
    }

    if (link.phase === 'correction') {
      // Apply the bounded correction and recompute real hashes/exit codes.
      writeFileSync(featurePath, CORRECT);
      writeFileSync(testPath, TEST_JS);
      const test = runAcceptanceTest(artifactDir);
      return {
        status: 'completed',
        output: 'Corrected the seeded defect and re-ran the acceptance test with objective evidence.',
        lifecycleResult: {
          evidence: {
            tests: [{ name: 'feature-tests', command: 'node test.mjs', exitCode: test.exitCode, outputSha256: test.outputSha256 }],
            artifacts: [{ name: 'feature.mjs', sha256: hashFile(featurePath), bytes: readFileSync(featurePath).length }],
          },
        },
      };
    }

    if (link.phase === 'review') {
      if (behavior === 'declared') {
        return {
          status: 'completed',
          output: 'Independent review PASSED (self-declared only).',
          lifecycleResult: { verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], declared: { allCriteriaMet: true } },
        };
      }
      // Clean review workspace: copy only the artifacts/tests, never the
      // implementer conversation/instructions/output.
      const reviewDir = mkdtempSync(join(tmpdir(), 'shall-lc-review-'));
      try {
        let featureBytes = null;
        try { featureBytes = readFileSync(featurePath); } catch { featureBytes = null; }
        if (!featureBytes) {
          return { status: 'completed', output: 'Independent review could not find the artifact.', lifecycleResult: { verdict: 'defect', reviewedBy: 'reviewer-1', findings: [{ criterionId: 'crit-artifact', taskId: 'task-impl', statement: 'feature.mjs is missing.' }], evidence: { tests: [], artifacts: [] } } };
        }
        copyFileSync(featurePath, join(reviewDir, 'feature.mjs'));
        copyFileSync(testPath, join(reviewDir, 'test.mjs'));
        const test = runAcceptanceTest(reviewDir);
        const artifactSha = hashFile(join(reviewDir, 'feature.mjs'));
        if (behavior === 'selfReviewEcho') {
          return {
            status: 'completed',
            output: 'Self-approval attempt.',
            lifecycleResult: {
              verdict: 'pass', reviewedBy: 'engineer-1', findings: [],
              evidence: {
                tests: [{ name: 'feature-tests', command: 'node test.mjs', exitCode: test.exitCode, outputSha256: test.outputSha256 }],
                artifacts: [{ name: 'feature.mjs', sha256: artifactSha, bytes: featureBytes.length }],
              },
            },
          };
        }
        const findings = [];
        if (test.exitCode !== 0) findings.push({ criterionId: 'crit-tests', taskId: 'task-impl', statement: 'feature-tests exits non-zero: double() returns the wrong value for the accepted inputs.', severity: 'high' });
        if (artifactSha !== CORRECT_SHA) findings.push({ criterionId: 'crit-artifact', taskId: 'task-impl', statement: 'feature.mjs SHA-256 does not match the accepted artifact hash.', severity: 'high' });
        return {
          status: 'completed',
          output: findings.length ? 'Independent review found defects against the acceptance criteria.' : 'Independent review passed against objective evidence.',
          lifecycleResult: {
            verdict: findings.length ? 'defect' : 'pass',
            reviewedBy: 'reviewer-1',
            findings,
            evidence: {
              tests: [{ name: 'feature-tests', command: 'node test.mjs', exitCode: test.exitCode, outputSha256: test.outputSha256 }],
              artifacts: [{ name: 'feature.mjs', sha256: artifactSha, bytes: featureBytes.length }],
            },
          },
        };
      } finally {
        rmSync(reviewDir, { recursive: true, force: true });
      }
    }
    return { status: 'failed', error: `unknown lifecycle phase ${link.phase}` };
  };
}

function makeGate() {
  let release; let markStarted;
  const promise = new Promise((resolve) => { release = resolve; });
  const started = new Promise((resolve) => { markStarted = resolve; });
  return { promise, started, release: () => release(), markStarted: () => markStarted() };
}

function planBody(projectId, overrides = {}) {
  const base = {
    projectId,
    title: 'Add doubling helper',
    correlationId: 'corr-lifecycle-doubling',
    goal: { id: 'goal-double', revision: 'g1', statement: 'Add a double() helper that passes its test and matches the accepted artifact hash.' },
    tasks: [{
      id: 'task-impl',
      title: 'Implement double() in feature.mjs',
      instructions: `Create feature.mjs exporting double(x). Private implementer note that must not enter independent review context: ${SECRET_MARKER}`,
      role: 'engineer', identity: 'engineer-1',
      acceptanceCriteria: [
        { id: 'crit-artifact', statement: 'feature.mjs matches the accepted SHA-256 hash', verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: CORRECT_SHA } },
        { id: 'crit-tests', statement: 'the feature-tests check exits 0', verification: { type: 'test', name: 'feature-tests', command: 'node test.mjs', expectExitCode: 0 } },
      ],
    }],
    review: { role: 'reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
  return { ...base, ...overrides };
}

async function createProject(runtime, name = 'Lifecycle fixture project', headers = {}) {
  const r = await request(runtime.app, 'POST', '/api/v1/projects', { name, workspaceId: runtime.bootstrap.workspaceId }, headers);
  assert.equal(r.status, 201, `project create failed: ${JSON.stringify(r.body)}`);
  return r.body.project.id;
}

async function startAndIdle(runtime, timeoutMs = 8000) {
  runtime.scheduler.start();
  const idle = await runtime.scheduler.whenIdle({ timeoutMs });
  assert.equal(idle, true, 'the existing prompt scheduler did not become idle');
  await runtime.scheduler.stop({ timeoutMs: 2000 });
}

// ---------------------------------------------------------------------------
// Loopback test IdP helpers (same flow as v7-routing-team-wiring.test.js)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w265lc.apps.googleusercontent.com';
const CLIENT_SECRET = 'w265-lifecycle-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({ sub: 'google-sub-owner-2651', email: 'w265-owner@example.invalid', email_verified: true, name: 'W265 Owner' });
const SECOND_USER = Object.freeze({ sub: 'google-sub-second-2652', email: 'w265-second@example.invalid', email_verified: true, name: 'W265 Second' });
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
      verifiedAt: new Date().toISOString(), method: 'w265-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w265-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w265-test-verified-identity' } });
}
function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w265_second';
  const userId = 'u_w265_second_owner';
  const workspaceId = 'w_w265_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W265 Second Org');
  runtime.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(userId, owner.tenant_id, 'w265-second@example.invalid', 'W265 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W265 Second Workspace');
  return { orgId, userId, workspaceId };
}

// ---------------------------------------------------------------------------
// 1. Full owner-authenticated vertical slice + restart + bounded correction
// ---------------------------------------------------------------------------
test('V7.1 P0-01 lifecycle: owner-authenticated plan -> Run -> existing scheduler prompt -> independent defect review -> bounded correction -> re-review -> ready_for_integration (draft metadata only); restart, duplicate and stale guards', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-lc-auth-'));
      const artifactDir = join(dir, 'artifacts');
      const state = {
        artifactDir, stateDir: dir, calls: [], gate: makeGate(), behavior: 'normal',
        workerOwnerId: 'fixture-local-worker-1',
      };
      let runtime = null;
      const open = () => createApp({
        dbPath: join(dir, 'lifecycle-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => Date.now(), v7HostResourceFacts: () => ({}),
        v7LifecycleLeaseMs: 10 * 60 * 1000,
        scheduler: {
          worker: makeFakeWorker(state), concurrency: 2, perProjectConcurrency: 1,
          pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 20, ownerId: state.workerOwnerId,
        },
      });
      try {
        runtime = open();
        const { db } = runtime;
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 67);
        await linkIdentity(runtime, { subject: OWNER_USER.sub, ownerUserId: runtime.bootstrap.owner.id });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId, key: 'w265-link-second' });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });
        const ownerHeaders = { cookie: owner.cookie };
        const projectId = await createProject(runtime, 'Lifecycle doubling fixture', ownerHeaders);

        // --- auth gate: signed-out 401, non-owner 403, before any state exists
        assert.equal((await request(runtime.app, 'GET', '/api/v1/v7/lifecycle/status')).status, 401);
        assert.equal((await request(runtime.app, 'GET', '/api/v1/v7/lifecycle/runs')).status, 401);
        assert.equal((await request(runtime.app, 'GET', '/api/v1/v7/lifecycle/runs', undefined, { cookie: other.cookie })).status, 403);
        const signedOutCreate = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(projectId));
        assert.equal(signedOutCreate.status, 401);

        // --- create plan (editable), then edit plan revision (planning is side-effect free)
        let r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(projectId), ownerHeaders);
        assert.equal(r.status, 201, JSON.stringify(r.body));
        const runId = r.body.runId;
        assert.match(runId, /^lr_/);
        assert.equal(r.body.status, 'plan');
        assert.equal(r.body.planRevision, 1);
        assert.equal(r.body.correlationId, 'corr-lifecycle-doubling');
        assert.equal(r.body.goal.revision, 'g1');
        assert.match(r.body.goalDigest, /^[a-f0-9]{64}$/);
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, 0, 'planning created no prompt');
        // Non-owner mutation (spoofing fields) fails closed and persists nothing.
        r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', { ...planBody(projectId), ownerId: runtime.bootstrap.owner.id }, { cookie: other.cookie });
        assert.equal(r.status, 403);
        // Edit the plan: change the acceptance test name text and set maxCorrections from 0 to 1.
        const editedTasks = planBody(projectId).tasks;
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/plan`, {
          expectedRevision: 1,
          title: 'Add doubling helper (revised plan)',
          maxCorrections: 0,
        }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.planRevision, 2);
        assert.equal(r.body.maxCorrections, 0);
        let rev = r.body.revision;
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/plan`, {
          expectedRevision: rev, maxCorrections: 1, title: 'Add doubling helper (reviewed plan)',
        }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.planRevision, 3);
        assert.equal(r.body.maxCorrections, 1);
        assert.equal(r.body.status, 'plan');
        // Stale expectedRevision is rejected.
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/plan`, { expectedRevision: rev, title: 'stale' }, ownerHeaders);
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'lifecycle/revision-conflict');
        rev = (await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders)).body.revision;

        // --- Run requires explicit owner confirmation
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, { expectedRevision: rev }, ownerHeaders);
        assert.equal(r.status, 400);
        assert.equal(r.body.code, 'lifecycle/confirmation-required');
        assert.equal(db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, 0);

        // --- explicit authorized Run: persists auth/intent/lease/event BEFORE prompt creation
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
          expectedRevision: rev, confirm: true, commandId: 'owner-run-1',
        }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        let run = r.body;
        assert.equal(run.status, 'executing');
        assert.equal(run.tasks[0].status, 'queued');
        assert.equal(run.tasks[0].attempt, 1);
        assert.equal(run.tasks[0].lease.owner, `lifecycle:${runId}`);
        assert.ok(Date.parse(run.tasks[0].lease.expiresAt) > Date.now());
        const runAuth = run.authorization;
        assert.equal(runAuth.authorizedBy, runtime.bootstrap.owner.id);
        assert.equal(runAuth.planRevision, 3);
        assert.equal(runAuth.revokedAt, null);
        const promptRows = () => runtime.db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId);
        let prompts = promptRows();
        assert.equal(prompts.length, 1, 'one real prompt row created via the existing owner prompt route');
        const implPrompt = prompts[0];
        assert.equal(implPrompt.id, run.tasks[0].promptId);
        assert.equal(implPrompt.mode, 'execute');
        assert.equal(implPrompt.requested_role, 'engineer');
        assert.match(implPrompt.prompt_text, /Add a double\(\) helper/);
        assert.match(implPrompt.prompt_text, /crit-artifact/);
        assert.ok(implPrompt.prompt_text.includes(SECRET_MARKER), 'implementation prompt receives its own task instructions');
        const implMeta = JSON.parse(implPrompt.metadata_json);
        assert.equal(implMeta.commandId, `v7lc:${runId}:task-impl:1:3:implement`);
        assert.equal(implMeta.lifecycle.runId, runId);
        assert.equal(implMeta.lifecycle.correlationId, 'corr-lifecycle-doubling');
        assert.equal(implMeta.lifecycle.attempt, 1);
        // intent event sequence precedes prompt queue/claim events
        const intentEvent = run.events.find((e) => e.type === 'task_dispatch_intent');
        const queuedEvent = run.events.find((e) => e.type === 'prompt_queued');
        assert.ok(intentEvent && queuedEvent);
        assert.ok(intentEvent.seq < queuedEvent.seq);
        assert.equal(intentEvent.correlationId, 'corr-lifecycle-doubling');
        assert.equal(intentEvent.leaseOwner, `lifecycle:${runId}`);
        assert.ok([...run.events].sort((a, b) => a.seq - b.seq).every((e, i, all) => i === 0 || e.seq > all[i - 1].seq), 'event sequence is strictly increasing');
        assert.ok(run.events.every((e) => e.correlationId === 'corr-lifecycle-doubling'));

        // --- duplicate Run is idempotent (replay with same commandId after revision moved on; and fresh commandId)
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
          expectedRevision: rev, confirm: true, commandId: 'owner-run-1',
        }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.idempotent, true);
        assert.equal(promptRows().length, 1);
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, {
          expectedRevision: rev, confirm: true, commandId: 'owner-run-2',
        }, ownerHeaders);
        assert.equal(r.status, 200);
        assert.equal(r.body.idempotent, true);
        assert.equal(promptRows().length, 1, 'duplicate Run created no second prompt');
        // advance while the implementation prompt is queued: no duplicate delivery
        rev = r.body.revision;
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-queued-1' }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.waiting, true);
        assert.equal(promptRows().length, 1);
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-queued-1' }, ownerHeaders);
        assert.equal(r.status, 200);
        assert.equal(r.body.idempotent, true);
        assert.equal(promptRows().length, 1, 'duplicate advance created no second prompt');

        // --- scheduler claim: real worker runs, stale delivery is rejected mid-flight
        runtime.scheduler.start();
        await state.gate.started;
        const claimedRow = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(implPrompt.id);
        assert.equal(claimedRow.status, 'running');
        assert.equal(claimedRow.lease_owner, state.workerOwnerId);
        assert.equal(claimedRow.attempts, 1);
        const midRun = runtime.v7Lifecycle.getRun(runId);
        assert.equal(midRun.tasks[0].claim.owner, state.workerOwnerId);
        assert.equal(midRun.tasks[0].claim.attempt, 1);
        assert.equal(midRun.tasks[0].claim.schedulerAttempt, 1);
        const staleLease = runtime.v7Lifecycle.recordPromptOutcome(claimedRow, { ownerId: 'stale-worker-other' }, { status: 'completed', lifecycleResult: { evidence: {} } });
        assert.equal(staleLease.accepted, false);
        assert.equal(staleLease.code, 'lifecycle/stale-lease');
        const duplicateClaim = runtime.v7Lifecycle.admitPromptClaim(claimedRow, { ownerId: 'stale-worker-other' });
        assert.equal(duplicateClaim.allowed, false);
        assert.ok(['lifecycle/duplicate-claim', 'lifecycle/stale-lease'].includes(duplicateClaim.code));
        state.gate.release();
        assert.equal(await runtime.scheduler.whenIdle({ timeoutMs: 8000 }), true);
        await runtime.scheduler.stop({ timeoutMs: 2000 });

        // --- outcome recorded from the actual prompt worker result
        r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders);
        assert.equal(r.status, 200);
        run = r.body;
        assert.equal(run.status, 'executing');
        assert.equal(run.tasks[0].status, 'evidence_recorded');
        assert.equal(run.tasks[0].outcome.status, 'completed');
        assert.equal(run.tasks[0].outcome.criteriaSatisfied, false, 'seeded defect is recorded truthfully');
        assert.ok(run.tasks[0].criterionResults.some((c) => c.criterionId === 'crit-artifact' && c.satisfied === false));
        assert.ok(run.tasks[0].criterionResults.some((c) => c.criterionId === 'crit-tests' && c.satisfied === false));
        assert.ok(run.events.some((e) => e.type === 'attempt_claimed' && e.promptId === implPrompt.id && e.workerOwner === state.workerOwnerId));
        const outcomeReceipt = run.receipts.find((rc) => rc.kind === 'prompt_outcome' && rc.promptId === implPrompt.id);
        assert.ok(outcomeReceipt);
        assert.equal(outcomeReceipt.attempt, 1);
        assert.equal(outcomeReceipt.workerOwner, state.workerOwnerId);
        assert.match(outcomeReceipt.outputDigest, /^[a-f0-9]{64}$/);
        assert.equal(state.calls.filter((c) => c.phase === 'implement').length, 1);

        // --- RESTART: close the DB and boot a fresh runtime over the same temp
        // SQLite path + dataDir. Persisted state and the queued/completed prompt
        // survive; duplicate Run/advance after restart create no new prompt.
        const before = db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c;
        runtime.db.close();
        runtime = open();
        const db2 = runtime.db;
        r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.runId, runId);
        assert.equal(r.body.tasks[0].status, 'evidence_recorded');
        assert.equal(r.body.tasks[0].promptId, implPrompt.id);
        assert.equal(r.body.revision, run.revision);
        rev = r.body.revision;
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, { expectedRevision: rev, confirm: true, commandId: 'run-after-restart' }, ownerHeaders);
        assert.equal(r.status, 200);
        assert.equal(r.body.idempotent, true);
        assert.equal(db2.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, before, 'restart duplicate Run created no prompt');
        r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders);
        rev = r.body.revision;

        // --- advance dispatches the independent review prompt (distinct role + clean context)
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-review-1' }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.status, 'review');
        assert.equal(r.body.reviewState.attempt, 1);
        assert.equal(r.body.reviewState.status, 'queued');
        prompts = promptRows();
        assert.equal(prompts.length, 2);
        const reviewPrompt = prompts[1];
        assert.equal(reviewPrompt.id, r.body.reviewState.promptId);
        assert.equal(reviewPrompt.mode, 'review');
        assert.equal(reviewPrompt.requested_role, 'reviewer');
        assert.notEqual(reviewPrompt.conversation_id, implPrompt.conversation_id, 'review uses a fresh conversation');
        assert.equal(reviewPrompt.parent_prompt_id, null);
        assert.equal(reviewPrompt.metadata_json.includes(SECRET_MARKER), false, 'review metadata carries no implementer secret');
        assert.equal(reviewPrompt.prompt_text.includes(SECRET_MARKER), false, 'clean review context excludes task instructions/private notes');
        assert.equal(reviewPrompt.prompt_text.includes('seeded defect'), false, 'review prompt excludes implementer output');
        assert.match(reviewPrompt.prompt_text, /crit-artifact/);
        assert.ok(reviewPrompt.prompt_text.includes(CORRECT_SHA));
        const reviewMeta = JSON.parse(reviewPrompt.metadata_json);
        assert.equal(reviewMeta.lifecycle.phase, 'review');
        assert.equal(reviewMeta.lifecycle.identity, 'reviewer-1');
        assert.equal(reviewMeta.lifecycle.attempt, 1);
        assert.equal(reviewMeta.lifecycle.planRevision, 3);
        // duplicate advance replay does not create another review prompt
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-review-1' }, ownerHeaders);
        assert.equal(r.status, 200);
        assert.equal(r.body.idempotent, true);
        assert.equal(promptRows().length, 2);

        // reviewer runs in the existing scheduler; it finds the seeded defect
        await startAndIdle(runtime);
        r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders);
        run = r.body;
        assert.equal(run.status, 'correction', 'defect keeps the run in bounded correction');
        assert.equal(run.correctionsUsed, 0, 'no correction dispatched yet');
        assert.equal(run.tasks[0].status, 'correction_pending');
        assert.equal(run.reviewState.lastResult.verdict, 'defect');
        assert.ok(run.findings.length >= 1);
        assert.ok(run.findings.some((f) => f.criterionId === 'crit-artifact' && f.status === 'open'));
        assert.ok(run.findings.some((f) => f.criterionId === 'crit-tests' && f.status === 'open'));
        const reviewEvidence = run.evidence.filter((e) => e.source === 'review' && e.attempt === 1);
        assert.ok(reviewEvidence.some((e) => e.criterionId === 'crit-artifact' && e.satisfied === false));
        const reviewCall = state.calls.find((c) => c.phase === 'review' && c.attempt === 1);
        assert.ok(reviewCall);
        assert.equal(reviewCall.role, 'reviewer');
        assert.equal(reviewCall.mode, 'review');
        // The review evidence was produced in a fresh directory/process by the
        // fixture, from observed file bytes — not copied from implementer claims.
        rev = run.revision;

        // --- advance -> bounded correction attempt (attempt 2), finding retained
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-correction-1' }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.status, 'correction');
        assert.equal(r.body.correctionsUsed, 1);
        assert.equal(r.body.tasks[0].attempt, 2);
        assert.equal(r.body.tasks[0].status, 'queued');
        assert.ok(r.body.findings.some((f) => f.criterionId === 'crit-artifact' && f.status === 'open'), 'finding retained through correction');
        prompts = promptRows();
        assert.equal(prompts.length, 3);
        const correctionPrompt = prompts[2];
        assert.equal(correctionPrompt.mode, 'execute');
        assert.equal(correctionPrompt.requested_role, 'engineer');
        assert.match(correctionPrompt.prompt_text, /crit-artifact/);
        assert.match(correctionPrompt.prompt_text, /SHA-256 does not match/);
        assert.equal(JSON.parse(correctionPrompt.metadata_json).lifecycle.phase, 'correction');
        assert.equal(JSON.parse(correctionPrompt.metadata_json).lifecycle.attempt, 2);
        rev = r.body.revision;
        // advance again while correction is in flight: no new prompt
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev }, ownerHeaders);
        assert.equal(r.status, 200);
        assert.equal(r.body.waiting, true);
        assert.equal(promptRows().length, 3);
        rev = r.body.revision;

        await startAndIdle(runtime);
        r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders);
        run = r.body;
        assert.equal(run.status, 'correction');
        assert.equal(run.tasks[0].status, 'evidence_recorded');
        assert.equal(run.tasks[0].outcome.criteriaSatisfied, true, 'corrected artifact and tests now satisfy the declared criteria');
        assert.equal(run.reviewState.needsRereview, true);
        assert.ok(run.findings.some((f) => f.status === 'open'), 'finding is not resolved by implementer evidence alone');
        rev = run.revision;

        // --- advance -> re-review (attempt 2) by the distinct reviewer, fresh context again
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-rereview-1' }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.status, 're_review');
        assert.equal(r.body.reviewState.attempt, 2);
        prompts = promptRows();
        assert.equal(prompts.length, 4);
        const rereviewPrompt = prompts[3];
        assert.equal(rereviewPrompt.mode, 'review');
        assert.equal(rereviewPrompt.requested_role, 'reviewer');
        assert.equal(rereviewPrompt.conversation_id !== implPrompt.conversation_id && rereviewPrompt.conversation_id !== reviewPrompt.conversation_id, true);
        assert.equal(rereviewPrompt.prompt_text.includes(SECRET_MARKER), false);
        assert.equal(JSON.parse(rereviewPrompt.metadata_json).lifecycle.attempt, 2);
        rev = r.body.revision;

        await startAndIdle(runtime);
        r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders);
        run = r.body;
        assert.equal(run.status, 'ready_for_integration', JSON.stringify(run.blockReason ?? {}));
        assert.equal(run.prDraft.status, 'draft_metadata_only');
        assert.equal(run.prDraft.integration, 'not_performed');
        assert.equal(run.prDraft.mergeRequested, false);
        assert.equal(run.prDraft.runId, runId);
        assert.equal(run.prDraft.correlationId, 'corr-lifecycle-doubling');
        assert.ok(run.findings.every((f) => f.stale || f.status === 'resolved'), 'open finding resolved only after independent re-review passed');
        assert.ok(run.evidence.filter((e) => e.source === 'review' && e.attempt === 2 && !e.stale).every((e) => e.satisfied === true));
        assert.equal(run.reviewState.lastResult.verdict, 'pass');
        assert.equal(run.reviewState.lastResult.criteriaSatisfied, true);
        assert.ok(run.events.some((e) => e.type === 'review_passed'));
        assert.ok(run.events.some((e) => e.type === 'ready_for_integration'));
        assert.ok(run.events.some((e) => e.type === 'task_evidence_incomplete' && e.attempt === 1));
        assert.ok(run.receipts.length >= 4);
        assert.ok(run.events.every((e) => e.correlationId === 'corr-lifecycle-doubling'));
        assert.ok([...run.events].every((e, i, all) => i === 0 || e.seq > all[i - 1].seq));
        assert.equal(JSON.stringify(run.events).includes(SECRET_MARKER), false, 'lifecycle events never store task-private instructions');
        assert.equal(JSON.stringify(run.receipts).includes(SECRET_MARKER), false, 'lifecycle receipts never store task-private instructions');
        assert.equal(JSON.stringify(run.evidence).includes(SECRET_MARKER), false, 'evidence records never store task-private instructions');
        assert.equal(state.calls.filter((c) => c.phase === 'implement').length, 1);
        assert.equal(state.calls.filter((c) => c.phase === 'correction').length, 1);
        assert.equal(state.calls.filter((c) => c.phase === 'review').length, 2);
        // Exactly 4 prompts total; all are real prompt_runs rows created through
        // the owner route and claimed by the existing scheduler at most once.
        prompts = promptRows();
        assert.equal(prompts.length, 4);
        for (const p of prompts) {
          const m = JSON.parse(p.metadata_json);
          assert.equal(m.lifecycle.runId, runId);
          assert.equal(m.lifecycle.correlationId, 'corr-lifecycle-doubling');
          assert.equal(p.status, 'completed', `prompt ${p.id} completed`);
          assert.equal(p.attempts, 1, 'each lifecycle prompt was claimed exactly once');
        }
        rev = run.revision;

        // --- duplicate advance after ready: no-op, no new prompt
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/advance`, { expectedRevision: rev, commandId: 'adv-after-ready' }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.idempotent, true);
        assert.equal(promptRows().length, 4);

        // --- late/stale outcome delivery is rejected: duplicate delivery, stale lease, stale attempt
        const reviewRow = db2.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(rereviewPrompt.id);
        const dup = runtime.v7Lifecycle.recordPromptOutcome(reviewRow, { ownerId: state.workerOwnerId }, { status: 'completed' });
        assert.equal(dup.accepted, false);
        assert.equal(dup.code, 'lifecycle/duplicate-delivery');
        const implRow = db2.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(implPrompt.id);
        const lateImpl = runtime.v7Lifecycle.recordPromptOutcome(implRow, { ownerId: 'stale-worker-other' }, { status: 'completed' });
        assert.equal(lateImpl.accepted, false);
        assert.equal(lateImpl.code, 'lifecycle/stale-attempt');
        const staleClaim = runtime.v7Lifecycle.admitPromptClaim(implRow, { ownerId: state.workerOwnerId });
        assert.equal(staleClaim.allowed, false);
        assert.equal(staleClaim.code, 'lifecycle/stale-attempt');
        // Prompt rows/metadata are unchanged by rejected late deliveries.
        assert.equal(db2.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(rereviewPrompt.id).status, 'completed');
        // Rejected-delivery audit events are durable, so re-read the current revision.
        rev = (await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${runId}`, undefined, ownerHeaders)).body.revision;

        // --- plan edit after ready invalidates stale evidence + prDraft and returns to plan
        const tasksBefore = run.tasks.map((t) => ({ id: t.id, title: t.title, instructions: t.instructions, role: t.role, identity: t.identity, acceptanceCriteria: t.acceptanceCriteria }));
        tasksBefore[0].title = 'Implement double() (revised after review)';
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/plan`, {
          expectedRevision: rev, tasks: tasksBefore, title: 'Add doubling helper (rev 4)',
        }, ownerHeaders);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.status, 'plan');
        assert.equal(r.body.planRevision, 4);
        assert.equal(r.body.prDraft, null);
        assert.equal(r.body.authorization, null);
        assert.ok(r.body.evidence.every((e) => e.stale === true), 'edit marks prior evidence stale');
        assert.ok(r.body.evidence.every((e) => e.staleReason === 'plan-edited'));
        assert.ok(r.body.tasks.every((t) => t.status === 'pending' && t.attempt === 0 && t.promptId === null));
        assert.ok(r.body.events.some((e) => e.type === 'plan_edited' && e.staleEvidenceCount > 0 && e.invalidatedAuthorization === true));
        // A late claim from a prompt of the old plan revision is refused (stale attempt).
        const oldReviewLink = runtime.v7Lifecycle.admitPromptClaim(reviewRow, { ownerId: state.workerOwnerId });
        assert.equal(oldReviewLink.allowed, false);
        assert.equal(oldReviewLink.code, 'lifecycle/stale-attempt');
        assert.equal(promptRows().length, 4, 'plan edit created no prompt');
      } finally {
        if (runtime) { try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* stopped */ } try { runtime.db.close(); } catch { /* closed */ } }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 2. Declared-only evidence, self-review refusal, scope/account revalidation,
//    lease deadline — legacy (auth unconfigured) runtime, deterministic fixture
// ---------------------------------------------------------------------------
function makeLegacyRuntime(dir, workerState, extra = {}) {
  return createApp({
    dbPath: join(dir, 'lifecycle-legacy.db'), dataDir: dir, autoStartScheduler: false,
    v7Now: extra.v7Now ?? (() => Date.now()), v7HostResourceFacts: () => ({}),
    v7LifecycleLeaseMs: extra.leaseMs ?? 10 * 60 * 1000,
    scheduler: {
      worker: makeFakeWorker(workerState), concurrency: 2, perProjectConcurrency: 1,
      pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 20, ownerId: extra.workerOwnerId ?? 'fixture-local-worker-2',
    },
  });
}
async function closeLegacy(runtime, dir) {
  try { await runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* stopped */ }
  try { runtime?.db?.close(); } catch { /* closed */ }
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

test('V7.1 P0-01 lifecycle: declared-only output is not evidence; self-review is refused; foreign workspace/account invalidation fails closed; lease deadline blocks stale queued attempts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-lc-policy-'));
  const state = { artifactDir: join(dir, 'artifacts'), stateDir: dir, calls: [], behavior: 'normal' };
  let runtime = null;
  try {
    runtime = makeLegacyRuntime(dir, state);
    const { db } = runtime;
    const projectId = await createProject(runtime);

    // Ask is distinct from Plan: an ask draft has no tasks, creates nothing and
    // an explicit Run is refused until the plan is completed.
    let askR = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(projectId, { intent: 'ask', tasks: [], correlationId: 'corr-ask' }));
    assert.equal(askR.status, 201, JSON.stringify(askR.body));
    assert.equal(askR.body.status, 'ask');
    assert.equal(askR.body.tasks.length, 0);
    const askRunId = askR.body.runId;
    let askRev = askR.body.revision;
    askR = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${askRunId}/run`, { expectedRevision: askRev, confirm: true, commandId: 'ask-run' });
    assert.equal(askR.status, 409);
    assert.equal(askR.body.code, 'lifecycle/not-planned');
    askR = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${askRunId}/plan`, { expectedRevision: askRev, tasks: planBody(projectId).tasks, title: 'Ask converted to plan' });
    assert.equal(askR.status, 200, JSON.stringify(askR.body));
    assert.equal(askR.body.status, 'plan');
    assert.equal(askR.body.planRevision, 2);
    askRev = askR.body.revision;
    askR = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${askRunId}`);
    assert.equal(askR.body.events.some((e) => e.type === 'run_planned'), true);

    // Self-review identity/role is refused at plan time, before any Run.
    let r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(projectId, { review: { role: 'reviewer', identity: 'engineer-1' } }));
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'lifecycle/self-review-refused');
    assert.equal((await request(runtime.app, 'GET', '/api/v1/v7/lifecycle/runs')).body.runs.some((x) => x.correlationId === 'corr-lifecycle-doubling'), false, 'refused self-review create persisted no run');
    r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(projectId, { review: { role: 'engineer', identity: 'reviewer-1' } }));
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'lifecycle/self-review-refused');

    // Foreign-tenant project is denied at create (owner tenant mismatch).
    const owner = db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
    db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run('t_w265_foreign_tenant', 'w265-foreign-tenant', 'Foreign Tenant');
    db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run('o_w265_foreign', 't_w265_foreign_tenant', 'Foreign Tenant Org');
    db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run('w_w265_foreign', 'o_w265_foreign', 'Foreign Workspace');
    db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?,?,?,?,?)').run('p_w265_foreign', 'w_w265_foreign', 'Foreign project', 'greenfield', null);
    r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody('p_w265_foreign'));
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'lifecycle/project-outside-owner-tenant');

    // --- declared-only: implementer output + reviewer pass claims without
    // objective evidence must never reach ready_for_integration.
    const declaredDir = mkdtempSync(join(tmpdir(), 'shall-lc-declared-'));
    const declaredState = { artifactDir: join(declaredDir, 'artifacts'), stateDir: declaredDir, calls: [], behavior: 'declared' };
    const declaredRuntime = makeLegacyRuntime(declaredDir, declaredState, { workerOwnerId: 'fixture-declared' });
    try {
      const declaredProject = await createProject(declaredRuntime, 'Declared-only fixture');
      r = await request(declaredRuntime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(declaredProject, { maxCorrections: 0, correlationId: 'corr-declared' }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const declaredRunId = r.body.runId;
      let rev = r.body.revision;
      r = await request(declaredRuntime.app, 'POST', `/api/v1/v7/lifecycle/runs/${declaredRunId}/run`, { expectedRevision: rev, confirm: true, commandId: 'declared-run' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      rev = r.body.revision;
      await startAndIdle(declaredRuntime);
      r = await request(declaredRuntime.app, 'GET', `/api/v1/v7/lifecycle/runs/${declaredRunId}`);
      assert.equal(r.body.tasks[0].outcome.evidencePresent, false);
      assert.equal(r.body.tasks[0].outcome.criteriaSatisfied, false);
      assert.ok(r.body.tasks[0].criterionResults.every((c) => c.satisfied === false), 'no declared shortcut satisfies a criterion');
      rev = r.body.revision;
      r = await request(declaredRuntime.app, 'POST', `/api/v1/v7/lifecycle/runs/${declaredRunId}/advance`, { expectedRevision: rev, commandId: 'declared-review' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.status, 'review');
      rev = r.body.revision;
      await startAndIdle(declaredRuntime);
      r = await request(declaredRuntime.app, 'GET', `/api/v1/v7/lifecycle/runs/${declaredRunId}`);
      const declaredRun = r.body;
      assert.equal(declaredRun.reviewState.lastResult.verdict, 'defect', 'a pass verdict without matching evidence is not a pass');
      assert.equal(declaredRun.reviewState.lastResult.criteriaSatisfied, false);
      assert.equal(declaredRun.status, 'blocked');
      assert.equal(declaredRun.blockReason.code, 'lifecycle/corrections-exhausted');
      assert.equal(declaredRun.prDraft, null);
      assert.ok(declaredRun.findings.length >= 2);
      assert.ok(declaredRun.findings.every((f) => f.code === 'acceptance-evidence-not-verified'));
      assert.ok(declaredRun.evidence.filter((e) => e.source === 'review').every((e) => e.satisfied === false));
      assert.equal(declaredRun.events.some((e) => e.type === 'ready_for_integration'), false);
    } finally {
      await closeLegacy(declaredRuntime, declaredDir);
    }

    // --- reviewer outcome claiming the implementer's identity is refused
    const echoDir = mkdtempSync(join(tmpdir(), 'shall-lc-selfecho-'));
    const echoState = { artifactDir: join(echoDir, 'artifacts'), stateDir: echoDir, calls: [], behavior: 'selfReviewEcho' };
    const echoRuntime = makeLegacyRuntime(echoDir, echoState, { workerOwnerId: 'fixture-selfecho' });
    try {
      const echoProject = await createProject(echoRuntime, 'Self-review echo fixture');
      r = await request(echoRuntime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(echoProject));
      const echoRunId = r.body.runId;
      let rev = r.body.revision;
      r = await request(echoRuntime.app, 'POST', `/api/v1/v7/lifecycle/runs/${echoRunId}/run`, { expectedRevision: rev, confirm: true, commandId: 'echo-run' });
      assert.equal(r.status, 200);
      rev = r.body.revision;
      await startAndIdle(echoRuntime);
      r = await request(echoRuntime.app, 'GET', `/api/v1/v7/lifecycle/runs/${echoRunId}`);
      rev = r.body.revision;
      r = await request(echoRuntime.app, 'POST', `/api/v1/v7/lifecycle/runs/${echoRunId}/advance`, { expectedRevision: rev, commandId: 'echo-review' });
      assert.equal(r.status, 200);
      await startAndIdle(echoRuntime);
      r = await request(echoRuntime.app, 'GET', `/api/v1/v7/lifecycle/runs/${echoRunId}`);
      assert.equal(r.body.status, 'blocked');
      assert.equal(r.body.blockReason.code, 'lifecycle/self-review-refused');
      assert.ok(r.body.events.some((e) => e.type === 'self_review_refused'));
      assert.equal(r.body.prDraft, null, 'self-approval never reaches ready_for_integration');
    } finally {
      await closeLegacy(echoRuntime, echoDir);
    }

    // --- workspace/account revalidation at the scheduler admission boundary:
    // move the project out of the owner workspace before the queued prompt is claimed.
    {
      const foreignProject = await createProject(runtime, 'Will be moved to foreign workspace');
      r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(foreignProject, { correlationId: 'corr-scope' }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      const scopeRunId = r.body.runId;
      let rev = r.body.revision;
      r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${scopeRunId}/run`, { expectedRevision: rev, confirm: true, commandId: 'scope-run' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const callsBefore = state.calls.length;
      db.prepare('UPDATE projects SET workspace_id = ? WHERE id = ?').run('w_w265_foreign', foreignProject);
      await startAndIdle(runtime);
      r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${scopeRunId}`);
      assert.equal(r.body.status, 'blocked');
      assert.equal(r.body.blockReason.code, 'lifecycle/project-outside-owner-tenant');
      assert.ok(r.body.events.some((e) => e.type === 'claim_rejected' && e.code === 'lifecycle/project-outside-owner-tenant'));
      assert.equal(state.calls.length, callsBefore, 'the worker never executed a prompt whose scope became foreign');
      const scopePrompt = db.prepare('SELECT * FROM prompt_runs WHERE project_id = ?').get(foreignProject);
      assert.equal(scopePrompt.status, 'blocked');
    }

    // --- inactive owner account blocks advance before any new dispatch
    {
      const acctProject = await createProject(runtime, 'Account invalidation');
      r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(acctProject, { correlationId: 'corr-account' }));
      const acctRunId = r.body.runId;
      let rev = r.body.revision;
      r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${acctRunId}/run`, { expectedRevision: rev, confirm: true, commandId: 'acct-run' });
      assert.equal(r.status, 200);
      rev = r.body.revision;
      db.prepare('UPDATE users SET status = ? WHERE id = ?').run('suspended', owner.id);
      try {
        r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${acctRunId}/advance`, { expectedRevision: rev, commandId: 'acct-advance' });
        assert.equal(r.status, 403);
        assert.equal(r.body.code, 'lifecycle/owner-account-inactive');
      } finally {
        db.prepare('UPDATE users SET status = ? WHERE id = ?').run('active', owner.id);
      }
      // Owner account restored -> admission still guards the queued work correctly.
      await startAndIdle(runtime);
      r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${acctRunId}`);
      assert.equal(r.body.tasks[0].status, 'evidence_recorded');
    }

    // --- lease deadline: an attempt that waited past its persisted deadline
    // is rejected at claim (fail closed) and never reaches the worker.
    {
      const dir2 = mkdtempSync(join(tmpdir(), 'shall-lc-lease-'));
      const fakeClock = { now: BASE };
      const leaseState = { artifactDir: join(dir2, 'artifacts'), stateDir: dir2, calls: [], behavior: 'normal' };
      const leaseRuntime = makeLegacyRuntime(dir2, leaseState, { v7Now: () => fakeClock.now, leaseMs: 60000, workerOwnerId: 'fixture-lease' });
      try {
        const leaseProject = await createProject(leaseRuntime, 'Lease deadline fixture');
        r = await request(leaseRuntime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(leaseProject, { correlationId: 'corr-lease' }));
        const leaseRunId = r.body.runId;
        let leaseRev = r.body.revision;
        r = await request(leaseRuntime.app, 'POST', `/api/v1/v7/lifecycle/runs/${leaseRunId}/run`, { expectedRevision: leaseRev, confirm: true, commandId: 'lease-run' });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.tasks[0].lease.expiresAt, new Date(BASE + 60000).toISOString());
        fakeClock.now = BASE + 61_000;
        await startAndIdle(leaseRuntime);
        r = await request(leaseRuntime.app, 'GET', `/api/v1/v7/lifecycle/runs/${leaseRunId}`);
        assert.equal(r.body.status, 'blocked');
        assert.equal(r.body.blockReason.code, 'lifecycle/lease-expired');
        assert.ok(r.body.events.some((e) => e.type === 'claim_rejected' && e.code === 'lifecycle/lease-expired'));
        assert.equal(leaseState.calls.length, 0, 'expired lease never invoked the worker');
        assert.equal(leaseRuntime.db.prepare('SELECT status FROM prompt_runs WHERE project_id = ?').get(leaseProject).status, 'blocked');
      } finally {
        await closeLegacy(leaseRuntime, dir2);
      }
    }
  } finally {
    await closeLegacy(runtime, dir);
  }
});

// ---------------------------------------------------------------------------
// 3. Stop / revoke barriers (queued + in-flight), resume preview and re-plan
// ---------------------------------------------------------------------------
test('V7.1 P0-01 lifecycle: stop/revoke persist a barrier before cancellation, block queued work, show stopping until effects resolve, and resume requires a fresh explicit Run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-lc-stop-'));
  const state = { artifactDir: join(dir, 'artifacts'), stateDir: dir, calls: [], behavior: 'normal' };
  let runtime = null;
  try {
    runtime = makeLegacyRuntime(dir, state, { workerOwnerId: 'fixture-stop' });
    const { db } = runtime;
    const projectId = await createProject(runtime);
    const newRun = async (title, extra = {}) => {
      const r = await request(runtime.app, 'POST', '/api/v1/v7/lifecycle/runs', planBody(projectId, { correlationId: `corr-${title.replace(/[^A-Za-z0-9_.:-]/g, '-')}`, title, ...extra }));
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return r.body;
    };
    const runAndQueue = async (runId, rev, commandId) => {
      const r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${runId}/run`, { expectedRevision: rev, confirm: true, commandId });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    };

    // --- stop a queued prompt before the scheduler claims it
    let run = await newRun('Stop queued');
    let r = await runAndQueue(run.runId, run.revision, 'stop-q-run');
    assert.equal(r.status, 'executing');
    const queuedPromptId = r.tasks[0].promptId;
    const callsBeforeStop = state.calls.length;
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/stop`, { reason: 'owner changed mind' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'cancelled');
    const stopRev = r.body.revision;
    assert.ok(r.body.stop?.requestedAt);
    assert.ok(r.body.events.some((e) => e.type === 'stop_requested'));
    assert.ok(r.body.events.some((e) => e.type === 'prompt_cancelled'));
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(queuedPromptId).status, 'cancelled');
    await startAndIdle(runtime);
    assert.equal(state.calls.length, callsBeforeStop, 'stopped queued prompt never reached the worker');
    // all future transitions are blocked
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/advance`, { expectedRevision: stopRev });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'lifecycle/stopped');
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/run`, { expectedRevision: stopRev, confirm: true, commandId: 'stop-q-run-again' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'lifecycle/stopped');
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/plan`, { expectedRevision: stopRev, title: 'cannot edit stopped' });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'lifecycle/stopped');
    // repeated stop is idempotent
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/stop`, {});
    assert.equal(r.status, 200);
    assert.equal(r.body.idempotent, true);

    // --- revoke a queued authorization grant: invalidates queued prompt + future transitions
    run = await newRun('Revoke queued');
    r = await runAndQueue(run.runId, run.revision, 'revoke-q-run');
    const revokePromptId = r.tasks[0].promptId;
    const callsBeforeRevoke = state.calls.length;
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/revoke`, { reason: 'owner revoked authorization' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.authorization.revokedAt);
    assert.equal(r.body.authorization.revokedBy, runtime.bootstrap.owner.id);
    assert.equal(r.body.status, 'cancelled');
    assert.ok(r.body.events.some((e) => e.type === 'authorization_revoked'));
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(revokePromptId).status, 'cancelled');
    await startAndIdle(runtime);
    assert.equal(state.calls.length, callsBeforeRevoke, 'revoked queued prompt never reached the worker');
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/advance`, { expectedRevision: r.body.revision });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'lifecycle/stopped');

    // --- stop an in-flight prompt: 'stopping' until the worker acknowledges,
    // then 'cancelled' — never 'cancelled' while effects are unresolved.
    const gate = makeGate();
    state.gate = gate;
    run = await newRun('Stop in flight');
    r = await runAndQueue(run.runId, run.revision, 'stop-flight-run');
    const flightPromptId = r.tasks[0].promptId;
    runtime.scheduler.start();
    await gate.started;
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/stop`, { reason: 'emergency stop' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'stopping', 'stop is pending while the in-flight prompt is unresolved');
    assert.equal(r.body.stop.acks[flightPromptId].cancelling, true);
    assert.equal(r.body.stop.acks[flightPromptId].resolved, false);
    assert.equal(db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(flightPromptId).cancel_requested, 1);
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/advance`, { expectedRevision: r.body.revision });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'lifecycle/stopped');
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/resume`, { expectedRevision: run.revision, confirm: true });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'lifecycle/still-running');
    gate.release();
    await startAndIdle(runtime);
    state.gate = null;
    r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${run.runId}`);
    assert.equal(r.body.status, 'cancelled', 'stopping resolves to cancelled only after the worker outcome is recorded');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(flightPromptId).status, 'cancelled');
    assert.ok(r.body.events.some((e) => e.type === 'outcome_recorded_after_stop'));
    run = r.body;

    // --- resume preview does not mutate; confirm resets to plan with stale evidence + new plan revision
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/resume`, { preview: true, expectedRevision: run.revision });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.preview, true);
    assert.equal(r.body.wouldResetTo, 'plan');
    assert.equal(r.body.invalidatesEvidence, true);
    assert.equal(r.body.requiresNewAuthorization, true);
    r = await request(runtime.app, 'GET', `/api/v1/v7/lifecycle/runs/${run.runId}`);
    assert.equal(r.body.status, 'cancelled', 'resume preview did not mutate the run');
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/resume`, { preview: true, confirm: true, expectedRevision: run.revision });
    assert.equal(r.status, 200);
    assert.equal(r.body.preview, true);
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/resume`, { expectedRevision: run.revision });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'lifecycle/confirmation-required');
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/resume`, { expectedRevision: run.revision, confirm: true });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'plan');
    assert.equal(r.body.stop, null);
    assert.equal(r.body.authorization, null);
    assert.equal(r.body.planRevision, run.planRevision + 1);
    assert.ok(r.body.tasks.every((t) => t.status === 'pending' && t.promptId === null && t.attempt === 0));
    // A new explicit Run is required before more prompts exist.
    const beforeRun = db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c;
    r = await request(runtime.app, 'POST', `/api/v1/v7/lifecycle/runs/${run.runId}/run`, { expectedRevision: r.body.revision, confirm: true, commandId: 'after-resume-run' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const afterResumePrompts = db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ? AND json_extract(metadata_json, '$.lifecycle.runId') = ? AND status IN ('queued','running')").get(projectId, run.runId).c;
    assert.equal(afterResumePrompts, 1);
    void beforeRun;
  } finally {
    await closeLegacy(runtime, dir);
  }
});
